/**
 * 结构化世界状态：读写、补丁合并、注入格式化。
 * 这是对 ST「模型忘状态」痛点的架构级解法（PLAN.md §3）。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { getUiLocale } from "./i18n/index.ts";
import { readJsonFile } from "./jsonio.ts";
import { applyMvuPatch } from "./mvu.ts";
import { samePlace } from "./state-utils.ts";
import type { CharacterState, StateRoster, WorldState } from "./types.ts";

const TOP_KEYS = [
	"time",
	"location",
	"characters",
	"inventory",
	"flags",
	"plot_threads",
	"roster",
	"mvu_patch",
	"mvu_delete",
	"mvu",
	"panel_vars",
] as const;

/** 按点路径从 MVU 状态树删除指定键（缺段安全跳过） */
function deleteMvuPaths(
	tree: Record<string, unknown>,
	paths: string[],
	en: boolean,
): { tree: Record<string, unknown>; applied: string[]; warnings: string[] } {
	const next = structuredClone(tree);
	const applied: string[] = [];
	const warnings: string[] = [];
	for (const rawPath of paths) {
		const segs = rawPath.split(".").map((s) => s.trim()).filter(Boolean);
		if (segs.length === 0) continue;
		let cursor: Record<string, unknown> = next;
		let found = true;
		for (let i = 0; i < segs.length - 1; i++) {
			const cur = cursor[segs[i]!];
			if (!cur || typeof cur !== "object" || Array.isArray(cur)) {
				found = false;
				break;
			}
			cursor = cur as Record<string, unknown>;
		}
		const leaf = segs[segs.length - 1]!;
		if (found && Object.prototype.hasOwnProperty.call(cursor, leaf)) {
			delete cursor[leaf];
			applied.push(en ? `mvu.${segs.join(".")} removed` : `mvu.${segs.join(".")} 已移除`);
		} else {
			warnings.push(en ? `mvu.${segs.join(".")} not found; skipped` : `mvu.${segs.join(".")} 不存在，已跳过`);
		}
	}
	return { tree: next, applied, warnings };
}

export function defaultState(): WorldState {
	return {
		time: "",
		location: "",
		characters: {},
		inventory: [],
		flags: {},
		plot_threads: [],
	};
}

export function loadState(file: string): WorldState {
	try {
		const raw = readJsonFile(file) as Partial<WorldState>;
		return { ...defaultState(), ...raw };
	} catch {
		return defaultState();
	}
}

export function saveState(file: string, state: WorldState): void {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, JSON.stringify(state, null, 2), "utf8");
}

export interface PatchResult {
	state: WorldState;
	/** 人类可读的变更摘要（用于工具返回，让模型确认写入了什么） */
	applied: string[];
	warnings: string[];
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

const normName = (s: string) => s.trim().toLowerCase();

/**
 * 把补丁中的角色键归一到已知的规范名（大小写/首尾空白不敏感），
 * 防止同一角色被记成多份（实测 flash 会写出 "Alice"/"alice " 变体）。
 * 中文译名与原名的等同（爱丽丝=Alice）无法机械判定，交给 Phase 2 scribe。
 */
export function canonicalizeCharacterKeys(
	patch: Record<string, unknown>,
	knownNames: string[],
): Record<string, unknown> {
	const chars = patch.characters;
	if (!chars || typeof chars !== "object" || Array.isArray(chars)) return patch;

	const canon = new Map<string, string>();
	for (const n of knownNames) {
		const k = normName(n);
		if (k && !canon.has(k)) canon.set(k, n.trim());
	}
	const out: Record<string, unknown> = {};
	for (const [name, value] of Object.entries(chars as Record<string, unknown>)) {
		const key = canon.get(normName(name)) ?? name.trim();
		if (!canon.has(normName(name))) canon.set(normName(name), key);
		// 补丁内部撞到同一规范名：浅合并（后写的字段覆盖）
		if (out[key] && value && typeof value === "object" && typeof out[key] === "object") {
			out[key] = { ...(out[key] as object), ...(value as object) };
		} else {
			out[key] = value;
		}
	}
	return { ...patch, characters: out };
}

/**
 * 合并补丁。语义（工具描述中向模型说明）：
 * - time / location：字符串整体替换
 * - characters：按角色名合并字段；传 null 删除该角色
 * - flags：按键合并；传 null 删除该键
 * - inventory / plot_threads：数组整体替换（须传完整数组）
 * - 未知顶层键拒绝并告警（保持 schema 诚实）
 */
export function applyPatch(state: WorldState, patch: Record<string, unknown>): PatchResult {
	const next: WorldState = structuredClone(state);
	const prevLocation = state.location;
	const explicitAtChars = new Set<string>();
	const rosterUpdates = {
		characters: new Set<string>(),
		items: new Set<string>(),
		events: new Set<string>(),
		places: new Set<string>(),
	};
	const rosterRemovals = {
		characters: new Set<string>(),
		items: new Set<string>(),
		events: new Set<string>(),
		places: new Set<string>(),
	};
	// 在修改旧账本前迁移，保留被本次补丁移除的实体及其原首次时间。
	if (!state.roster || !state.roster.places) registerRoster(next, rosterUpdates);
	const applied: string[] = [];
	const warnings: string[] = [];

	const en = getUiLocale() === "en";
	for (const [key, value] of Object.entries(patch)) {
		switch (key) {
			case "time":
			case "location": {
				if (typeof value === "string") {
					next[key] = value;
					applied.push(`${key} → ${value}`);
				} else warnings.push(en ? `${key} must be a string; ignored` : `${key} 需要字符串，已忽略`);
				break;
			}
			case "characters": {
				if (value && typeof value === "object" && !Array.isArray(value)) {
					for (const [name, cs] of Object.entries(value as Record<string, unknown>)) {
						if (cs === null) {
							delete next.characters[name];
							applied.push(en ? `characters.${name} removed` : `characters.${name} 已移除`);
							continue;
						}
						if (!cs || typeof cs !== "object") {
							warnings.push(en ? `characters.${name} must be an object or null; ignored` : `characters.${name} 需要对象或 null，已忽略`);
							continue;
						}
						const cur: CharacterState = Object.hasOwn(next.characters, name) ? next.characters[name]! : { affinity: 0, status: "", notes: "" };
						const p = cs as Partial<Record<keyof CharacterState, unknown>>;
						if (typeof p.affinity === "number") cur.affinity = clamp(Math.round(p.affinity), -100, 100);
						if (typeof p.status === "string") cur.status = p.status;
						if (typeof p.notes === "string") cur.notes = p.notes;
						if (typeof p.at === "string") {
							cur.at = p.at.trim();
							explicitAtChars.add(name);
						}
						next.characters[name] = cur;
						rosterUpdates.characters.add(name);
						if (typeof p.at === "string" && p.at.trim()) rosterUpdates.places.add(p.at.trim());
						applied.push(en ? `characters.${name} updated` : `characters.${name} 已更新`);
					}
				} else warnings.push(en ? "characters must be an object; ignored" : "characters 需要对象，已忽略");
				break;
			}
			case "flags": {
				if (value && typeof value === "object" && !Array.isArray(value)) {
					for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
						if (v === null) {
							delete next.flags[k];
							applied.push(en ? `flags.${k} removed` : `flags.${k} 已移除`);
						} else if (typeof v === "string") {
							next.flags[k] = v;
							applied.push(`flags.${k} → ${v}`);
						} else {
							next.flags[k] = JSON.stringify(v);
							applied.push(en ? `flags.${k} updated` : `flags.${k} 已更新`);
						}
					}
				} else warnings.push(en ? "flags must be an object; ignored" : "flags 需要对象，已忽略");
				break;
			}
			case "inventory":
			case "plot_threads": {
				if (Array.isArray(value)) {
					const kept = value.filter((x): x is string => typeof x === "string");
					const dropped = value.filter((x) => typeof x !== "string");
					if (dropped.length > 0) {
						warnings.push(
							en
								? `${key} had ${dropped.length} non-string item(s) dropped (${dropped.slice(0, 2).map((d) => JSON.stringify(d)).join(", ")}${dropped.length > 2 ? "…" : ""}) — this field is a string array, e.g. ["Healing potion (consumed)"].`
								: `${key} 有 ${dropped.length} 项不是字符串已丢弃（${dropped
										.slice(0, 2)
										.map((d) => JSON.stringify(d))
										.join("、")}${dropped.length > 2 ? "…" : ""}）——` +
										`本字段是字符串数组，请写成 ["补气丹（已服用）"] 这样的一句话条目。`,
						);
					}
					next[key] = kept;
					for (const item of kept) rosterUpdates[key === "inventory" ? "items" : "events"].add(item);
					applied.push(`${key} → [${kept.join(en ? ", " : "、")}]`);
				} else {
					warnings.push(
						en
							? `${key} must be a complete array (full replacement semantics); ignored`
							: `${key} 需要完整数组（整体替换语义），已忽略`,
					);
				}
				break;
			}
			case "roster": {
				if (value && typeof value === "object" && !Array.isArray(value)) {
					const roster: StateRoster = next.roster ?? { characters: {}, items: {}, events: {} };
					if (!roster.places) roster.places = {};
					const rawMerge = (value as Record<string, unknown>).merge;
					if (rawMerge !== undefined) {
						if (!Array.isArray(rawMerge)) {
							warnings.push(en ? "roster.merge must be an array; ignored" : "roster.merge 需要数组，已忽略");
						} else {
							const validTables = new Set(["characters", "places", "items", "events"]);
							for (const item of rawMerge) {
								if (!item || typeof item !== "object" || Array.isArray(item)) continue;
								const rec = item as Record<string, unknown>;
								const table = typeof rec.table === "string" && validTables.has(rec.table)
									? (rec.table as "characters" | "places" | "items" | "events")
									: null;
								const from = typeof rec.from === "string" ? rec.from.trim() : "";
								const to = typeof rec.to === "string" ? rec.to.trim() : "";
								if (!table || !from || !to || from === to) {
									warnings.push(
										en
											? "roster.merge entry requires valid, distinct table/from/to; ignored"
											: "roster.merge 条目需要有效的 table、from、to（且不同），已忽略",
									);
									continue;
								}
								const dest = table === "places" ? roster.places : roster[table];
								const fromBlurb = dest[from];
								if (from in dest) {
									if (!(to in dest) || (!dest[to] && fromBlurb)) dest[to] = fromBlurb ?? "";
									delete dest[from];
								}
								if (table === "characters" && from in next.characters) {
									const srcChar = next.characters[from]!;
									if (!(to in next.characters)) {
										next.characters[to] = srcChar;
									} else {
										const dstChar = next.characters[to]!;
										if (!dstChar.status && srcChar.status) dstChar.status = srcChar.status;
										if (!dstChar.notes && srcChar.notes) dstChar.notes = srcChar.notes;
										if (!dstChar.at && srcChar.at) dstChar.at = srcChar.at;
									}
									delete next.characters[from];
								} else if (table === "places") {
									if (next.location === from) next.location = to;
									for (const c of Object.values(next.characters)) {
										if (c.at === from) c.at = to === next.location ? "" : to;
									}
								} else if (table === "items") {
									const mapped = next.inventory.map((x) => (x === from ? to : x));
									next.inventory = [...new Set(mapped)];
								} else if (table === "events") {
									const mapped = next.plot_threads.map((x) => (x === from ? to : x));
									next.plot_threads = [...new Set(mapped)];
								}
								applied.push(en ? `roster.${table}.${from} merged into ${to}` : `roster.${table}.${from} 已合并到 ${to}`);
							}
						}
					}
					for (const table of ["characters", "places", "items", "events"] as const) {
						const patchTable = (value as Record<string, unknown>)[table];
						if (patchTable === undefined) continue;
						if (!patchTable || typeof patchTable !== "object" || Array.isArray(patchTable)) {
							warnings.push(en ? `roster.${table} must be an object; ignored` : `roster.${table} 需要对象，已忽略`);
							continue;
						}
						const dest = table === "places" ? roster.places : roster[table];
						for (const [name, v] of Object.entries(patchTable as Record<string, unknown>)) {
							if (v === null) {
								delete dest[name];
								rosterRemovals[table].add(name);
								applied.push(en ? `roster.${table}.${name} removed` : `roster.${table}.${name} 已移除`);
							} else if (typeof v === "string") {
								dest[name] = v.slice(0, 60);
								applied.push(en ? `roster.${table}.${name} updated` : `roster.${table}.${name} 已更新`);
							} else {
								warnings.push(
									en
										? `roster.${table}.${name} must be a string or null; ignored`
										: `roster.${table}.${name} 需要字符串或 null，已忽略`,
								);
							}
						}
					}
					next.roster = roster;
				} else warnings.push(en ? "roster must be an object; ignored" : "roster 需要对象，已忽略");
				break;
			}
			case "mvu_patch": {
				if (value && typeof value === "object" && !Array.isArray(value)) {
					const base = next.mvu && typeof next.mvu === "object" && !Array.isArray(next.mvu) ? next.mvu : {};
					const mv = applyMvuPatch(base, value as Record<string, unknown>);
					next.mvu = mv.tree;
					for (const a of mv.applied) applied.push(`mvu.${a}`);
					for (const w of mv.warnings) warnings.push(w);
				} else {
					warnings.push(en ? "mvu_patch must be an object; ignored" : "mvu_patch 需要对象，已忽略");
				}
				break;
			}
			case "mvu_delete": {
				if (Array.isArray(value)) {
					const paths = value.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
					const base = next.mvu && typeof next.mvu === "object" && !Array.isArray(next.mvu) ? next.mvu : {};
					const del = deleteMvuPaths(base, paths, en);
					next.mvu = del.tree;
					applied.push(...del.applied);
					warnings.push(...del.warnings);
				} else {
					warnings.push(en ? "mvu_delete must be a string array; ignored" : "mvu_delete 需要路径字符串数组，已忽略");
				}
				break;
			}
			case "mvu": {
				if (value && typeof value === "object" && !Array.isArray(value)) {
					next.mvu = structuredClone(value as Record<string, unknown>);
					applied.push(en ? "mvu updated" : "mvu 已更新");
				} else {
					warnings.push(en ? "mvu must be an object; ignored" : "mvu 需要对象，已忽略");
				}
				break;
			}
			case "panel_vars": {
				if (value && typeof value === "object" && !Array.isArray(value)) {
					const panelData: Record<string, Record<string, unknown>> = next.panelData
						? structuredClone(next.panelData)
						: {};
					for (const [panelName, flat] of Object.entries(value as Record<string, unknown>)) {
						if (!flat || typeof flat !== "object" || Array.isArray(flat)) {
							warnings.push(
								en
									? `panel_vars.${panelName} must be an object; ignored`
									: `panel_vars.${panelName} 需要对象，已忽略`,
							);
							continue;
						}
						const before = panelData[panelName] ?? {};
						const pv = applyMvuPatch(before, flat as Record<string, unknown>);
						panelData[panelName] = pv.tree;
						for (const a of pv.applied) applied.push(`panel.${panelName}.${a}`);
						for (const w of pv.warnings) warnings.push(w);
					}
					next.panelData = panelData;
				} else {
					warnings.push(en ? "panel_vars must be an object; ignored" : "panel_vars 需要对象，已忽略");
				}
				break;
			}
			default:
				warnings.push(
					en
						? `Unknown field ${key}; allowed top-level fields: ${TOP_KEYS.join(", ")}`
						: `未知字段 ${key}，允许的顶层字段：${TOP_KEYS.join(", ")}`,
				);
		}
	}
	// 在场位置归一：
	// 1) 若本轮场景 location 变化，原本在场（at === "" 或 at === prevLocation）且本轮未显式指定离场的角色，
	//    自动归空 at（跟随当前场景），防止旧存档或地名措辞微调导致同行角色全员掉成「已离场」。
	// 2) 若角色 at 与当前 location 归一后相同，统一归空 "" 表示在场。
	const locationChanged = typeof patch.location === "string" && !samePlace(next.location, prevLocation);
	for (const [name, c] of Object.entries(next.characters)) {
		if (c.at && next.location && samePlace(c.at, next.location)) {
			c.at = "";
		} else if (locationChanged && !explicitAtChars.has(name) && c.at && prevLocation && samePlace(c.at, prevLocation)) {
			c.at = "";
		}
	}
	for (const table of ["characters", "places", "items", "events"] as const) {
		for (const name of rosterRemovals[table]) rosterUpdates[table].delete(name);
	}
	registerRoster(next, rosterUpdates);
	return { state: next, applied, warnings };
}

/** 注入用的紧凑可读格式 */
export function formatState(state: WorldState): string {
	const en = getUiLocale() === "en";
	const lines: string[] = [];
	if (state.time) lines.push(en ? `Time: ${state.time}` : `时间：${state.time}`);
	if (state.location) lines.push(en ? `Location: ${state.location}` : `地点：${state.location}`);
	for (const [name, c] of Object.entries(state.characters)) {
		const parts = [en ? `affinity ${c.affinity}` : `好感 ${c.affinity}`];
		if (c.status) parts.push(en ? `status: ${c.status}` : `状态：${c.status}`);
		// 位置：空串或与 location 相同＝在场，其余＝人在别处。
		if (c.at && !samePlace(c.at, state.location)) parts.push(en ? `at: ${c.at}` : `在：${c.at}`);
		else if (state.location || c.at === "") parts.push(en ? "present" : "在场");
		if (c.notes) parts.push(en ? `notes: ${c.notes}` : `备注：${c.notes}`);
		lines.push(en ? `${name}: ${parts.join("; ")}` : `${name}：${parts.join("；")}`);
	}
	if (state.inventory.length) lines.push(en ? `Inventory: ${state.inventory.join(", ")}` : `物品：${state.inventory.join("、")}`);
	for (const [k, v] of Object.entries(state.flags)) lines.push(en ? `${k}: ${v}` : `${k}：${v}`);
	if (state.plot_threads.length) {
		lines.push(
			en
				? `Plot threads: ${state.plot_threads.map((t) => `"${t}"`).join(" ")}`
				: `剧情线：${state.plot_threads.map((t) => `「${t}」`).join(" ")}`,
		);
	}
	return lines.length ? lines.join("\n") : en ? "(No records yet)" : "（尚无记录）";
}

// ---------- 登场名录（agent 索引表） ----------

export type RosterTableKey = "characters" | "places" | "items" | "events";

/** 名录各表容量上限（超出丢最旧——Record 保持插入序）。防地点/剧情线改写措辞导致的近重复无限累积。 */
const ROSTER_CAPS = { characters: 100, items: 100, events: 60, places: 30 } as const;

/** 计算当前各名录表的活跃条目集合（与前端 RosterPanel 同口径） */
export function activeRosterSets(state: WorldState): Record<RosterTableKey, Set<string>> {
	return {
		characters: new Set(
			Object.entries(state.characters ?? {})
				.filter(([, c]) => !c.at || samePlace(c.at, state.location ?? ""))
				.map(([name]) => name),
		),
		places: new Set(state.location ? [state.location] : []),
		items: new Set(state.inventory ?? []),
		events: new Set(state.plot_threads ?? []),
	};
}

/** 名录登记时给条目的标记预算（存首次登场的剧情时间，自由文本如「第二天清晨」） */
const ROSTER_BLURB_MAX = 30;

function capRoster(reg: Record<string, string>, cap: number): Record<string, string> {
	const keys = Object.keys(reg);
	if (keys.length <= cap) return reg;
	const out: Record<string, string> = {};
	for (const k of keys.slice(keys.length - cap)) out[k] = reg[k]!;
	return out;
}

/**
 * 名录登记（applyPatch 咽喉点调用）：把当前活跃的人物/物品/剧情线并入名录，
 * 附上**首次登场时的剧情时间**（`state.time`，自由文本；为空则只留名字）。
 *
 * ## 为什么存时间而不是状态简述（8/23 改判）
 *
 * 原先人物存的是 `c.status`（如「奴隶」）——那是**当前状态**，而当前状态在
 * 【世界状态】里已有全量新鲜版；名录存它必然过期（只增不改），改成跟着覆盖又会把
 * 用户经 applyPatch 手改的简述当场冲掉。物品与剧情线更是一直存空串，白占结构。
 *
 * 换成登场时间后三件事一次性成立：
 * 1. **时间是固定事实**——事件发生在哪一刻不会变，所以「只增不改」从缺陷变成正确设计；
 * 2. 有时间就有先后——此前几十条剧情线平铺无序，模型无从判断进展到哪了；
 * 3. 职责彻底分开：【世界状态】＝当前（覆盖式），【登场名录】＝出现过什么+何时（追加式）。
 *
 * 借鉴 st-memory-enhancement（木悠记忆表格）的表切分：它把「时空表格」（保持一行的
 * 当前状态）与「重要事件历史表格」（带`日期`列的追加历史）分成两张表，日期只是普通一列。
 */
function registerRoster(next: WorldState, updates: {
	characters: Set<string>;
	items: Set<string>;
	events: Set<string>;
	places: Set<string>;
}): void {
	const migratingAll = !next.roster;
	const migratingPlaces = migratingAll || !next.roster?.places;
	const r: StateRoster = next.roster ?? { characters: {}, items: {}, events: {} };
	const places = r.places ?? {};
	const at = (next.time || "").slice(0, ROSTER_BLURB_MAX);
	const activeCharacters = Object.entries(next.characters).filter(([, character]) => !character.at || samePlace(character.at, next.location));
	const characters = migratingAll
		? Object.keys(next.characters)
		: [...activeCharacters.map(([name]) => name), ...updates.characters];
	for (const name of characters) {
		if (!(name in r.characters)) r.characters[name] = at;
	}
	const items = migratingAll ? next.inventory : [...next.inventory, ...updates.items];
	for (const item of items) {
		if (item && !(item in r.items)) r.items[item] = at;
	}
	const events = migratingAll ? next.plot_threads : [...next.plot_threads, ...updates.events];
	for (const event of events) {
		if (event && !(event in r.events)) r.events[event] = at;
	}
	const knownPlaces = migratingPlaces
		? Object.values(next.characters).map((character) => character.at ?? "")
		: activeCharacters.map(([, character]) => character.at ?? "");
	for (const place of [next.location, ...knownPlaces, ...updates.places]) {
		if (place && !(place in places)) places[place] = at;
	}
	next.roster = {
		characters: capRoster(r.characters, ROSTER_CAPS.characters),
		items: capRoster(r.items, ROSTER_CAPS.items),
		events: capRoster(r.events, ROSTER_CAPS.events),
		places: capRoster(places, ROSTER_CAPS.places),
	};
}

/** 单类近期名录送模预算，包含标题、分隔符与省略提示。 */
const ROSTER_SECTION_MAX_CHARS = 750;

function rosterSection(label: string, entries: Array<[string, string]>, en: boolean): string | undefined {
	if (entries.length === 0) return undefined;
	const prefix = en ? `${label}: ` : `${label}：`;
	const separator = en ? ", " : "、";
	const recent: string[] = [];
	let omitted = 0;
	let length = prefix.length;
	const omission = () => (en ? `${omitted} older entries omitted` : `另有 ${omitted} 条历史记录未列`);
	for (let i = entries.length - 1; i >= 0; i--) {
		const [name, blurb] = entries[i]!;
		const value = blurb ? (en ? `${name} (${blurb})` : `${name}（${blurb}）`) : name;
		const added = value.length + (recent.length ? separator.length : 0);
		if (length + added + (omitted ? separator.length + omission().length : 0) > ROSTER_SECTION_MAX_CHARS) {
			omitted++;
			continue;
		}
		recent.push(value);
		length += added;
	}
	while (recent.length && omitted && length + separator.length + omission().length > ROSTER_SECTION_MAX_CHARS) {
		length -= recent.pop()!.length + (recent.length ? separator.length : 0);
		omitted++;
	}
	const note = omitted ? `${recent.length ? separator : ""}${omission()}` : "";
	return `${prefix}${recent.reverse().join(separator)}${note}`;
}

/**
 * 名录索引按预算列出近期登记条目。未列出的旧记录不代表首次登场，
 * 当前详情由【世界状态】给出，历史细节可用 memory_search 召回。
 *
 * **全空也出块**（「（尚无登记）」），与 formatState 的「（尚无记录）」同一口径：开场那拍
 * 名录必然是空的，而那恰恰是最需要让模型看见「这里有可查的东西、现在是空的」的一拍——
 * 空着不出块，模型根本不知道有这回事。给的是通道状态这条事实，不是「你去查」这条指令。
 */
export function formatRosterIndex(state: WorldState): string {
	const en = getUiLocale() === "en";
	const r = state.roster;
	const sections = r
		? [
				rosterSection(en ? "Characters" : "人物", Object.entries(r.characters), en),
				rosterSection(en ? "Places" : "地点", Object.entries(r.places ?? {}), en),
				rosterSection(en ? "Items" : "物品", Object.entries(r.items), en),
				rosterSection(en ? "Plot threads" : "剧情线", Object.entries(r.events), en),
			].filter((s): s is string => Boolean(s))
		: [];
	return sections.length ? sections.join(en ? "; " : "；") : en ? "(None registered yet)" : "（尚无登记）";
}
