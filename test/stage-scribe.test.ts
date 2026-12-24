import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { formatEntry } from "../src/prompt-entries.ts";
import { runScribeTurn, type ScribeRunDeps } from "../src/stage/scribe-run.ts";
import { defaultState } from "../src/state.ts";
import type { WorldState } from "../src/types.ts";

const baseInput = {
	state: defaultState(),
	userText: "我把怀表递给她。",
	assistantText: "云澜接过怀表，指尖顿了顿。",
	charName: "云澜",
	userName: "沈舟",
};

/** 记录落树与落盘的假依赖 */
const makeDeps = (
	respond: string | { error: string },
	over: Partial<ScribeRunDeps> = {},
): ScribeRunDeps & { entries: WorldState[]; activities: string[]; prompts: string[]; systemPrompts: string[] } => {
	const entries: WorldState[] = [];
	const activities: string[] = [];
	const prompts: string[] = [];
	const systemPrompts: string[] = [];
	return {
		entries,
		activities,
		prompts,
		systemPrompts,
		sideText: async (sp, ut) => {
			systemPrompts.push(sp);
			prompts.push(ut);
			return respond;
		},
		appendStateEntry: (s) => entries.push(s),
		getLeafId: () => "leaf-1",
		onActivity: (d) => activities.push(d),
		...over,
	};
};

test("场记：patch 落账 + rp-state 快照落树 + 过程条", async () => {
	const deps = makeDeps(
		JSON.stringify({
			patch: {
				time: "戌时",
				location: "溪桥",
				characters: { 云澜: { affinity: 6, status: "手持怀表" } },
				inventory: ["黄铜怀表（云澜持有）"],
			},
		}),
	);
	const r = await runScribeTurn(deps, baseInput);

	assert.equal(r.kind, "applied");
	assert.equal(deps.entries.length, 1, "一条 rp-state 快照");
	const snap = deps.entries[0];
	assert.equal(snap.time, "戌时");
	assert.equal(snap.location, "溪桥");
	assert.equal(snap.characters["云澜"]?.affinity, 6);
	assert.deepEqual(snap.inventory, ["黄铜怀表（云澜持有）"]);
	assert.ok(deps.activities.some((a) => a.startsWith("记账")), "有记账过程条");
	// 场记看到的是账本 + 本拍对白
	assert.ok(deps.prompts[0].includes("云澜接过怀表"));
});

test("场记：每次运行重读提示词文件，空文件与关闭条目都不送入模型", async () => {
	const dir = mkdtempSync(join(tmpdir(), "liyuan-scribe-rules-"));
	const originalAgentDir = process.env.LIYUAN_CODING_AGENT_DIR;
	const path = join(dir, "SCRIBE_APPEND_SYSTEM.md");
	try {
		process.env.LIYUAN_CODING_AGENT_DIR = dir;
		const deps = makeDeps('{"patch":{}}');
		writeFileSync(path, `${formatEntry("Live", "SCRIBE_RULE_FIRST")}\n${formatEntry("Disabled", "SCRIBE_DISABLED_SENTINEL", false)}`, "utf8");
		await runScribeTurn(deps, baseInput);
		assert.ok(deps.systemPrompts[0]?.includes("SCRIBE_RULE_FIRST"));
		assert.ok(!deps.systemPrompts[0]?.includes("SCRIBE_DISABLED_SENTINEL"));

		writeFileSync(path, formatEntry("Live", "SCRIBE_RULE_UPDATED"), "utf8");
		await runScribeTurn(deps, baseInput);
		assert.ok(deps.systemPrompts[1]?.includes("SCRIBE_RULE_UPDATED"));
		assert.ok(!deps.systemPrompts[1]?.includes("SCRIBE_RULE_FIRST"));

		writeFileSync(path, "", "utf8");
		await runScribeTurn(deps, baseInput);
		assert.ok(!deps.systemPrompts[2]?.includes("[User-maintained scribe rules]"));
	} finally {
		if (originalAgentDir === undefined) delete process.env.LIYUAN_CODING_AGENT_DIR;
		else process.env.LIYUAN_CODING_AGENT_DIR = originalAgentDir;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("场记：快照持久化失败时返回失败且不报告已应用", async () => {
	const deps = makeDeps(JSON.stringify({
		patch: { location: "溪桥" },
		mvu_patch: {},
		panel_patch: {},
	}));
	deps.appendStateEntry = () => { throw new Error("disk full"); };

	const r = await runScribeTurn(deps, baseInput);

	assert.deepEqual(r, { kind: "failed", error: "disk full" });
	assert.equal(deps.entries.length, 0);
	assert.ok(!deps.activities.some((a) => a.startsWith("记账")));
});

test("场记：叶守卫——调用期间分支变了则整体丢弃（R9）", async () => {
	let leaf = "leaf-1";
	const deps = makeDeps(JSON.stringify({ patch: { time: "亥时" } }), {
		sideText: async () => {
			leaf = "leaf-2"; // 模拟调用期间用户 swipe
			return JSON.stringify({ patch: { time: "亥时" } });
		},
		getLeafId: () => leaf,
	});
	const r = await runScribeTurn(deps, baseInput);

	assert.equal(r.kind, "stale");
	assert.equal(deps.entries.length, 0, "废弃分支的账本绝不落树");
});

test("场记：空 patch / 不可解析 / 调用失败都不落树", async () => {
	const empty = makeDeps(JSON.stringify({ patch: {} }));
	assert.deepEqual(await runScribeTurn(empty, baseInput), { kind: "skipped", reason: "empty-patch" });
	assert.equal(empty.entries.length, 0);

	const garbage = makeDeps("模型今天想聊天，不想输出 JSON。");
	const gr = await runScribeTurn(garbage, baseInput);
	assert.equal(gr.kind, "failed");
	assert.ok(gr.kind === "failed" && gr.error.includes("不可解析"), "失败信息带原文，便于诊断格式跑偏");
	assert.equal(garbage.entries.length, 0);

	const failed = makeDeps({ error: "429 rate limited" });
	assert.deepEqual(await runScribeTurn(failed, baseInput), { kind: "failed", error: "429 rate limited" });
	assert.equal(failed.entries.length, 0);

	const noText = makeDeps(JSON.stringify({ patch: { time: "子时" } }));
	assert.deepEqual(await runScribeTurn(noText, { ...baseInput, assistantText: "  " }), {
		kind: "skipped",
		reason: "no-text",
	});
	assert.equal(noText.entries.length, 0, "空正文不该发起调用");
});

test("场记：flags 稳定键更新与 null 删除，plot_threads 完整替换且历史进 events", async () => {
	const state: WorldState = {
		...defaultState(),
		flags: { promise: "待履约", secret: "旧秘密" },
		plot_threads: ["旧剧情线", "已过期线"],
		roster: {
			characters: {},
			places: {},
			items: {},
			events: { "旧剧情线": "此前" },
		},
	};
	const deps = makeDeps(JSON.stringify({
		patch: {
			flags: { promise: "已履约", secret: null, free_note: "含任意标点：仍是自由文本" },
			plot_threads: ["新承诺"],
		},
	}));
	const result = await runScribeTurn(deps, { ...baseInput, state });
	assert.equal(result.kind, "applied");
	assert.deepEqual(deps.entries[0]?.flags, { promise: "已履约", free_note: "含任意标点：仍是自由文本" });
	assert.deepEqual(deps.entries[0]?.plot_threads, ["新承诺"]);
	assert.ok(deps.entries[0]?.roster?.events["旧剧情线"], "历史线程由既有 events 名录保留");
	assert.ok(Object.hasOwn(deps.entries[0]!.roster!.events, "新承诺"), "活动线程自动登记到 events，时间未知时允许空字符串");
});

test("场记：未改变的值不写入重复快照", async () => {
	const state: WorldState = {
		...defaultState(),
		flags: { stable: "same" },
		roster: { characters: {}, places: {}, items: {}, events: {} },
	};
	const deps = makeDeps('{"patch":{"flags":{"stable":"same"}}}');
	assert.deepEqual(await runScribeTurn(deps, { ...baseInput, state }), { kind: "skipped", reason: "unchanged" });
	assert.equal(deps.entries.length, 0);
});

test("场记：角色名归一（大小写/空白变体不开新条目）", async () => {
	const state: WorldState = { ...defaultState(), characters: { 云澜: { affinity: 3, status: "", notes: "" } } };
	const deps = makeDeps(JSON.stringify({ patch: { characters: { " 云澜 ": { affinity: 8 } } } }));
	const r = await runScribeTurn(deps, { ...baseInput, state });

	assert.equal(r.kind, "applied");
	assert.deepEqual(Object.keys(deps.entries[0].characters), ["云澜"], "不得记成两份");
	assert.equal(deps.entries[0].characters["云澜"]?.affinity, 8);
});

test("场记：快照带登场名录（applyPatch 咽喉点自动登记）", async () => {
	const deps = makeDeps(
		JSON.stringify({ patch: { characters: { 老松道人: { affinity: 0, status: "山门守卫" } }, plot_threads: ["寻回师门信物"] } }),
	);
	await runScribeTurn(deps, baseInput);
	const roster = deps.entries[0].roster;
	assert.ok(roster?.characters["老松道人"] !== undefined, "人物进名录");
	assert.ok(roster?.events["寻回师门信物"] !== undefined, "剧情线进名录");
});
