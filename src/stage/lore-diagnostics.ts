import { applyMacros } from "../card-macros.ts";
import { loreKeywordMatch, type LoreKeywordMatch } from "../lorebook.ts";
import { escapeEntryText, parseEntrySource } from "../prompt-entries.ts";
import type { LorebookEntry, MacroContext } from "../types.ts";

const LORE_INDEX_MAX_CHARS = 2000;
type LoreIndexEntry = Pick<LorebookEntry, "comment" | "keys" | "enabled" | "constant">;

export interface LoreIndexDetails {
	text: string | undefined;
	/** effectiveEntries 中实际列出标题的下标，保留原始输入顺序。 */
	entryIndexes: number[];
	total: number;
}

/** 索引渲染和逐拍诊断共用一次结果；locale 显式传入，计算不读取全局状态。 */
export function formatLoreIndexDetails(entries: readonly LoreIndexEntry[], locale: "zh" | "en"): LoreIndexDetails {
	const titles: string[] = [];
	const entryIndexes: number[] = [];
	let total = 0;
	let used = 0;
	let exhausted = false;
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i]!;
		if (entry.enabled === false || entry.constant) continue;
		const title = (entry.comment || entry.keys?.[0] || "").trim();
		if (!title) continue;
		total++;
		if (exhausted) continue;
		if (used + title.length + 1 > LORE_INDEX_MAX_CHARS) {
			exhausted = true;
			continue;
		}
		titles.push(title);
		entryIndexes.push(i);
		used += title.length + 1;
	}
	if (total === 0) return { text: undefined, entryIndexes, total };
	const rest = total - titles.length;
	const text = locale === "en"
		? `${total} entries: ${titles.join(", ")}${rest > 0 ? `… (${rest} more not listed)` : ""}`
		: `共 ${total} 条：${titles.join("、")}${rest > 0 ? `……等（另 ${rest} 条未列出）` : ""}`;
	return { text, entryIndexes, total };
}

export type LoreDiagnosticMode = "full" | "title" | "none";
export type LoreDiagnosticChannel = "constant-system" | "card-agents" | "relevant-full" | "relevant-title" | "index-title";
export type LoreDiagnosticReason =
	| "disabled"
	| "constant"
	| "card-agents"
	| "constant-replaced-by-card-agents"
	| "keyword-match"
	| "activation-limit"
	| Exclude<LoreKeywordMatch, "matched">
	| "index"
	| "index-budget"
	| "untitled";

export interface LoreDiagnosticSource {
	channel: LoreDiagnosticChannel;
	mode: Exclude<LoreDiagnosticMode, "none">;
	/** 实际正文或标题的 UTF-16 长度，不计容器标签、列表符号和分隔符。 */
	chars: number;
}

export interface LoreEntryDiagnostic {
	/** 原始输入下标用于区分跨书重复 uid；结果按 order 稳定排序。 */
	entryIndex: number;
	uid: number;
	title: string;
	enabled: boolean;
	constant: boolean;
	order: number;
	mode: LoreDiagnosticMode;
	reasons: LoreDiagnosticReason[];
	/** sources 字符数之和，同一标题在相关设定和全库索引出现两次时分别计数。 */
	chars: number;
	/** 已提供的正文经 {{char}}/{{user}} 展开后的长度；不执行 EJS。 */
	contentChars: number;
	sources: LoreDiagnosticSource[];
}

export interface LoreDiagnosticsInput {
	effectiveEntries: readonly LorebookEntry[];
	/** scanEntries 的原始结果，元素引用仍指向 effectiveEntries。 */
	rawActivated: readonly LorebookEntry[];
	/** 与 rawActivated 同序的实际注入条目，EJS 已由调用方求值。 */
	activated: readonly LorebookEntry[];
	/** 模板编译、条目开关过滤后的实际卡档案。 */
	cardAgents: string;
	/** 与 buildStageInjection.passiveLore 使用同一个布尔值。 */
	passiveLore: boolean;
	windowText: string;
	/** 与 buildStageInjection.loreIndex 使用同一个渲染结果。 */
	loreIndex: LoreIndexDetails;
	macro: MacroContext;
}

interface MirrorSection {
	title: string;
	start: number;
	end: number;
}

/** 仅保存档案正文区间，避免再次解析、拼接或返回整份档案正文。 */
function mirrorSections(text: string): MirrorSection[] {
	const sections: MirrorSection[] = [];
	let current: MirrorSection | undefined;
	for (const match of text.matchAll(/^(#{1,6})[ \t]+([^\r\n]*)\r?$/gm)) {
		if (current) current.end = match.index;
		const source = parseEntrySource(match[2]!.trim());
		current = source.source?.kind === "lorebook"
			? { title: source.title, start: match.index + match[0].length, end: text.length }
			: undefined;
		if (current) sections.push(current);
	}
	for (const section of sections) {
		while (section.start < section.end && /\s/.test(text[section.start]!)) section.start++;
		while (section.end > section.start && /\s/.test(text[section.end - 1]!)) section.end--;
	}
	return sections;
}

function macroChars(text: string, macro: MacroContext, start = 0, end = text.length): number {
	let chars = end - start;
	const pattern = /\{\{\s*(char|user)\s*\}\}/gi;
	pattern.lastIndex = start;
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(text)) && match.index + match[0].length <= end) {
		chars += (match[1]!.toLowerCase() === "char" ? macro.charName.length : macro.userName.length) - match[0].length;
	}
	return chars;
}

function mirrorOf(
	entry: LorebookEntry,
	cardAgents: string,
	sections: readonly MirrorSection[],
	used: Set<MirrorSection>,
	macro: MacroContext,
	allowTitleMatch: boolean,
): { chars: number } | undefined {
	const title = (entry.comment || entry.keys[0] || `条目 ${entry.uid}`).trim();
	let candidate: MirrorSection | undefined;
	let candidateCount = 0;
	for (const current of sections) {
		if (used.has(current)) continue;
		if (current.title !== title &&
			!(current.title.startsWith(`${title}·`) && /^\d+$/.test(current.title.slice(title.length + 1)))) continue;
		candidate = current;
		candidateCount++;
	}
	// 通常的唯一标题直接引用实际档案区间，无需复制或展开条目正文。
	if (allowTitleMatch && candidateCount === 1 && candidate) {
		used.add(candidate);
		return { chars: macroChars(cardAgents, macro, candidate.start, candidate.end) };
	}
	const body = escapeEntryText(entry.content.trim());
	const renderedBody = applyMacros(body, macro);
	const section = sections.find((current) => {
		if (used.has(current)) return false;
		if (current.title !== title &&
			!(current.title.startsWith(`${title}·`) && /^\d+$/.test(current.title.slice(title.length + 1)))) return false;
		const length = current.end - current.start;
		return (length === body.length && cardAgents.startsWith(body, current.start)) ||
			(length === renderedBody.length && cardAgents.startsWith(renderedBody, current.start));
	});
	if (section) {
		used.add(section);
		return { chars: macroChars(cardAgents, macro, section.start, section.end) };
	}
	// 旧档案的投影没有来源后缀；全文确实仍在实际档案时也应计入。
	if (body && (cardAgents.includes(body) || cardAgents.includes(renderedBody))) {
		return { chars: macroChars(body, macro) };
	}
	return undefined;
}

/**
 * 逐拍装配诊断。只使用已编译素材及实际激活结果，不执行模板、不修改输入、不携带正文。
 * mode 表示本拍送模的最完整形态，sources 区分常驻、档案镜像、相关设定和全库标题索引。
 */
export function diagnoseLoreEntries(input: LoreDiagnosticsInput): LoreEntryDiagnostic[] {
	const { effectiveEntries, rawActivated, activated, cardAgents, passiveLore, loreIndex, macro } = input;
	const active = new Map<LorebookEntry, LorebookEntry>();
	for (let i = 0; i < rawActivated.length; i++) active.set(rawActivated[i]!, activated[i]!);
	const indexed = new Set(loreIndex.text ? loreIndex.entryIndexes : []);
	const agentsActive = cardAgents.trim().length > 0;
	const mirrors = agentsActive ? mirrorSections(cardAgents) : [];
	const mirrorTitleCounts = new Map<string, number>();
	if (agentsActive) {
		for (const entry of effectiveEntries) {
			if (!entry.constant) continue;
			const title = (entry.comment || entry.keys[0] || `条目 ${entry.uid}`).trim();
			mirrorTitleCounts.set(title, (mirrorTitleCounts.get(title) ?? 0) + 1);
		}
	}
	const usedMirrors = new Set<MirrorSection>();
	const textLower = input.windowText.toLowerCase();
	const rows = effectiveEntries.map((entry, entryIndex): LoreEntryDiagnostic => {
		const selected = active.get(entry);
		const title = (entry.comment || entry.keys[0] || "").trim();
		const contentChars = macroChars((selected ?? entry).content, macro);
		const reasons: LoreDiagnosticReason[] = [];
		const sources: LoreDiagnosticSource[] = [];
		if (!entry.enabled) reasons.push("disabled");
		if (entry.constant) {
			const mirrorTitle = (entry.comment || entry.keys[0] || `条目 ${entry.uid}`).trim();
			const mirror = agentsActive
				? mirrorOf(entry, cardAgents, mirrors, usedMirrors, macro, entry.enabled && mirrorTitleCounts.get(mirrorTitle) === 1)
				: undefined;
			if (mirror) {
				reasons.push("card-agents");
				sources.push({ channel: "card-agents", mode: "full", chars: mirror.chars });
			} else if (entry.enabled) {
				if (agentsActive) reasons.push("constant-replaced-by-card-agents");
				else {
					reasons.push("constant");
					sources.push({ channel: "constant-system", mode: "full", chars: contentChars });
				}
			}
		} else if (entry.enabled) {
			if (selected) {
				reasons.push("keyword-match");
				if (passiveLore) sources.push({ channel: "relevant-full", mode: "full", chars: contentChars });
				else if (title) sources.push({ channel: "relevant-title", mode: "title", chars: title.length });
			} else {
				const match = loreKeywordMatch(entry, textLower);
				reasons.push(match === "matched" ? "activation-limit" : match);
			}
			if (indexed.has(entryIndex)) {
				reasons.push("index");
				sources.push({ channel: "index-title", mode: "title", chars: title.length });
			} else if (title) reasons.push("index-budget");
			if (!title) reasons.push("untitled");
		}
		const mode = sources.some((source) => source.mode === "full") ? "full" : sources.length > 0 ? "title" : "none";
		return {
			entryIndex, uid: entry.uid, title, enabled: entry.enabled, constant: entry.constant, order: entry.order,
			mode, reasons, chars: sources.reduce((sum, source) => sum + source.chars, 0), contentChars, sources,
		};
	});
	return rows.sort((a, b) => a.order - b.order || a.entryIndex - b.entryIndex);
}
