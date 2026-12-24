import assert from "node:assert/strict";
import { test } from "node:test";
import { scanEntries } from "../src/lorebook.ts";
import { formatEntry, renderForModel } from "../src/prompt-entries.ts";
import { formatLoreIndex } from "../src/stage/assemble.ts";
import {
	diagnoseLoreEntries,
	formatLoreIndexDetails,
	type LoreDiagnosticsInput,
	type LoreEntryDiagnostic,
} from "../src/stage/lore-diagnostics.ts";
import type { LorebookEntry } from "../src/types.ts";

const macro = { charName: "冷鹰", userName: "怀瑾" };

function entry(uid: number, patch: Partial<LorebookEntry> = {}): LorebookEntry {
	return {
		uid, keys: ["dragon"], secondaryKeys: [], comment: `设定 ${uid}`, content: `正文 ${uid}`,
		constant: false, enabled: true, selective: false, order: uid, ...patch,
	};
}

function diagnose(entries: LorebookEntry[], options: Partial<Omit<LoreDiagnosticsInput, "effectiveEntries">> = {}, limit = 10) {
	const windowText = options.windowText ?? "dragon moon";
	const rawActivated = options.rawActivated ?? scanEntries(entries, windowText, limit);
	return diagnoseLoreEntries({
		effectiveEntries: entries, rawActivated, activated: rawActivated, cardAgents: "", passiveLore: true,
		windowText, loreIndex: formatLoreIndexDetails(entries, "zh"), macro, ...options,
	});
}

function byUid(rows: LoreEntryDiagnostic[], uid: number) {
	return rows.find((row) => row.uid === uid)!;
}

test("逐拍诊断将 26 条常驻与上限 10 条关键词激活分开计数，上限零仍保留常驻", () => {
	const constants = Array.from({ length: 26 }, (_, i) => entry(i, { constant: true }));
	const keywords = Array.from({ length: 12 }, (_, i) => entry(i + 100));
	const entries = [...constants, ...keywords];
	const rows = diagnose(entries);
	assert.equal(rows.filter((row) => row.sources.some((source) => source.channel === "constant-system")).length, 26);
	assert.equal(rows.filter((row) => row.sources.some((source) => source.channel === "relevant-full")).length, 10);
	assert.equal(rows.filter((row) => row.mode === "full").length, 36);
	assert.deepEqual(byUid(rows, 110).reasons, ["activation-limit", "index"]);
	assert.equal(byUid(rows, 110).mode, "title");

	const zero = diagnose(entries, {}, 0);
	assert.equal(zero.filter((row) => row.mode === "full").length, 26);
	assert.ok(zero.filter((row) => !row.constant).every((row) => row.reasons.includes("activation-limit")));
	assert.ok(zero.filter((row) => !row.constant).every((row) => row.sources.every((source) => source.channel === "index-title")));
	const cardAgents = constants.map((constant) => formatEntry(`${constant.comment}（世界书·甲书）`, constant.content)).join("\n");
	const mirrored = diagnose(entries, { cardAgents, passiveLore: false });
	assert.equal(mirrored.filter((row) => row.sources.some((source) => source.channel === "card-agents")).length, 26);
	assert.equal(mirrored.filter((row) => row.mode === "full").length, 26);
	assert.equal(mirrored.filter((row) => row.sources.some((source) => source.channel === "relevant-title")).length, 10);
});

test("thinking off 激活全文，thinking on 只列相关标题，索引标题单独记录", () => {
	const entries = [entry(1, { content: "{{char}}看着{{USER}}。" })];
	const off = diagnose(entries)[0]!;
	assert.equal(off.mode, "full");
	assert.deepEqual(off.sources, [
		{ channel: "relevant-full", mode: "full", chars: "冷鹰看着怀瑾。".length },
		{ channel: "index-title", mode: "title", chars: "设定 1".length },
	]);
	assert.equal(off.chars, "冷鹰看着怀瑾。".length + "设定 1".length);

	const on = diagnose(entries, { passiveLore: false })[0]!;
	assert.equal(on.mode, "title");
	assert.deepEqual(on.sources, [
		{ channel: "relevant-title", mode: "title", chars: "设定 1".length },
		{ channel: "index-title", mode: "title", chars: "设定 1".length },
	]);
	assert.equal(on.chars, "设定 1".length * 2);
	assert.equal(on.contentChars, "冷鹰看着怀瑾。".length);
});

test("诊断与扫描共用 keys/secondary 语义，并区分停用、无主词与两种未命中", () => {
	const entries = [
		entry(1, { enabled: false }),
		entry(2, { keys: [] }),
		entry(3, { keys: ["forest"] }),
		entry(4, { selective: true, secondaryKeys: ["forest"] }),
		entry(5, { selective: true, secondaryKeys: ["forest", "MOON"] }),
		entry(6, { selective: false, secondaryKeys: ["forest"] }),
		entry(7, { selective: true, secondaryKeys: [] }),
		entry(8, { keys: ["on"] }),
		entry(9, { keys: ["  DRAGON "] }),
	];
	const rawActivated = scanEntries(entries, "dragon moon", 20);
	assert.deepEqual(rawActivated.map((selected) => selected.uid), [5, 6, 7, 9]);
	const rows = diagnose(entries);
	assert.deepEqual(byUid(rows, 1).reasons, ["disabled"]);
	assert.equal(byUid(rows, 1).mode, "none");
	assert.equal(byUid(rows, 1).chars, 0);
	assert.ok(byUid(rows, 2).reasons.includes("no-keys"));
	assert.ok(byUid(rows, 3).reasons.includes("primary-miss"));
	assert.ok(byUid(rows, 4).reasons.includes("secondary-miss"));
	assert.ok(byUid(rows, 8).reasons.includes("primary-miss"), "短关键词沿用词边界，不匹配 dragon 的 on");
	assert.ok(byUid(rows, 9).reasons.includes("keyword-match"));
});

test("扫描与诊断按 order 稳定排序，不改原数组，相同 uid 的模板激活仍对应原条目", () => {
	const entries = [
		entry(7, { comment: "同名", content: "<%= first %>", order: 2 }),
		entry(7, { comment: "同名", content: "<%= second %>", order: 2 }),
		entry(3, { constant: true, order: 1 }),
		entry(4, { order: 2 }),
	];
	const original = entries.slice();
	const rawActivated = scanEntries(entries, "dragon", 2);
	assert.deepEqual(rawActivated, entries.slice(0, 2));
	const activated = [{ ...rawActivated[0]!, content: "已求值甲" }, { ...rawActivated[1]!, content: "已求值乙乙" }];
	const rows = diagnose(entries, { rawActivated, activated });
	assert.deepEqual(rows.map((row) => row.entryIndex), [2, 0, 1, 3]);
	assert.equal(rows[1]!.contentChars, "已求值甲".length);
	assert.equal(rows[2]!.contentChars, "已求值乙乙".length);
	assert.equal(rows[1]!.sources[0]!.chars, "已求值甲".length);
	assert.equal(rows[2]!.sources[0]!.chars, "已求值乙乙".length);
	assert.deepEqual(entries, original);
	assert.equal(entries[0]!.content, "<%= first %>");
	assert.ok(rows.every((row) => !("content" in row)), "wire 结果不复制正文");
});

test("索引严格复用 2000 字边界，超预算后不再塞后面的短标题，中英文共用选择", () => {
	const entries = [
		entry(1, { constant: true }),
		entry(2, { enabled: false }),
		entry(3, { comment: "甲".repeat(999) }),
		entry(4, { comment: "乙".repeat(999) }),
		entry(5, { comment: "丙" }),
		entry(6, { comment: "丁" }),
		entry(7, { comment: " ", keys: ["仍不列出"] }),
	];
	const zh = formatLoreIndexDetails(entries, "zh");
	const en = formatLoreIndexDetails(entries, "en");
	assert.deepEqual(zh.entryIndexes, [2, 3]);
	assert.deepEqual(en.entryIndexes, zh.entryIndexes);
	assert.equal(zh.total, 4);
	assert.match(zh.text!, /另 2 条未列出/);
	assert.match(en.text!, /2 more not listed/);
	assert.equal(zh.text, formatLoreIndex(entries));
	const rows = diagnose(entries, { loreIndex: zh, windowText: "" });
	assert.equal(byUid(rows, 3).mode, "title");
	assert.equal(byUid(rows, 5).mode, "none");
	assert.deepEqual(byUid(rows, 5).reasons, ["primary-miss", "index-budget"]);
	assert.equal(byUid(rows, 5).chars, 0);
	assert.ok(byUid(rows, 7).reasons.includes("untitled"));

	const firstTooLong = formatLoreIndexDetails([entry(8, { comment: "长".repeat(2000) }), entry(9)], "zh");
	assert.deepEqual(firstTooLong.entryIndexes, []);
	assert.equal(firstTooLong.total, 2);
	assert.match(firstTooLong.text!, /另 2 条未列出/);
	assert.deepEqual(formatLoreIndexDetails([], "zh"), { text: undefined, total: 0, entryIndexes: [] });
});

test("无标题的 off 激活仍送全文，thinking on 的无标题激活没有可列出的标题", () => {
	const entries = [entry(1, { comment: " ", keys: ["dragon"] })];
	assert.equal(diagnose(entries)[0]!.mode, "full");
	const on = diagnose(entries, { passiveLore: false })[0]!;
	assert.equal(on.mode, "none");
	assert.deepEqual(on.reasons, ["keyword-match", "untitled"]);
	assert.equal(on.chars, 0);
	const fallback = diagnose([entry(2, { comment: "", keys: ["dragon"] })])[0]!;
	assert.equal(fallback.title, "dragon");
});

test("卡档案只统计实际镜像，未镜像常驻让位、停用镜像不进模型、宏和转义标题计数正确", () => {
	const entries = [
		entry(1, { constant: true, comment: "门派", content: "# {{char}}的门派\n{{user}}来访。" }),
		entry(2, { constant: true, comment: "朝堂", content: "未镜像内容" }),
		entry(3, { constant: true, comment: "停用", content: "不送入模型", enabled: false }),
		entry(4),
	];
	const cardAgents = renderForModel([
		"# 卡档案\n用户自己的内容",
		formatEntry("门派（世界书·甲书）", entries[0]!.content),
		formatEntry("停用（世界书·甲书）", entries[2]!.content, false),
	].join("\n\n"));
	const rows = diagnose(entries, { cardAgents, passiveLore: false });
	assert.deepEqual(byUid(rows, 1).sources, [
		{ channel: "card-agents", mode: "full", chars: "＃ 冷鹰的门派\n怀瑾来访。".length },
	]);
	assert.equal(byUid(rows, 2).mode, "none");
	assert.deepEqual(byUid(rows, 2).reasons, ["constant-replaced-by-card-agents"]);
	assert.equal(byUid(rows, 3).mode, "none");
	assert.deepEqual(byUid(rows, 3).reasons, ["disabled"]);
	assert.equal(byUid(rows, 4).mode, "title", "有镜像不改变 thinking on 的绿灯标题策略");
});

test("镜像同名条目按实际正文关联，已编译镜像使用实际正文字符数，旧档案全文兼容", () => {
	const entries = [
		entry(1, { constant: true, comment: "同名", content: "甲正文" }),
		entry(1, { constant: true, comment: "同名", content: "乙正文更长" }),
	];
	const cardAgents = [
		formatEntry("同名（世界书·乙书）", "乙正文更长"),
		formatEntry("同名（世界书·甲书）", "甲正文"),
	].join("\n");
	const rows = diagnose(entries, { cardAgents });
	assert.deepEqual(rows.map((row) => row.chars), ["甲正文".length, "乙正文更长".length]);
	assert.ok(rows.every((row) => row.sources[0]!.channel === "card-agents"));

	const compiled = diagnose([entry(3, { constant: true, comment: "编译", content: "条目编译结果" })], {
		cardAgents: formatEntry("编译（世界书·甲书）", "镜像实际编译结果不同"),
	})[0]!;
	assert.equal(compiled.mode, "full");
	assert.equal(compiled.chars, "镜像实际编译结果不同".length);
	const legacy = diagnose([entries[0]!], { cardAgents: "# 世界设定\n## 同名\n甲正文" })[0]!;
	assert.equal(legacy.sources[0]!.channel, "card-agents");
	assert.equal(legacy.chars, "甲正文".length);
});

test("同名的停用常驻不会误认另一个已启用条目的镜像", () => {
	const entries = [
		entry(1, { constant: true, comment: "同名", content: "停用的不同正文", enabled: false }),
		entry(2, { constant: true, comment: "同名", content: "已启用正文" }),
	];
	const rows = diagnose(entries, { cardAgents: formatEntry("同名（世界书·甲书）", "已启用正文") });
	assert.equal(byUid(rows, 1).mode, "none");
	assert.deepEqual(byUid(rows, 1).reasons, ["disabled"]);
	assert.equal(byUid(rows, 2).mode, "full");
	assert.equal(byUid(rows, 2).chars, "已启用正文".length);
});
