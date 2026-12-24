import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
	appendLorebookFileEntry,
	applyDisabledLore,
	constantEntries,
	deleteLorebookFileEntry,
	loadLorebookFile,
	loreFingerprint,
	mergeEntries,
	normalizeEntries,
	patchLorebookFileEntry,
	scanEntries,
	searchEntries,
} from "../src/lorebook.ts";
import { deleteLoreEntryAnywhere, handleApiRequest, patchLoreEntryAnywhere } from "../server/rest.ts";

const bookPath = fileURLToPath(new URL("../assets/lorebooks/Mistvale.json", import.meta.url));

 test("旧停用指纹下编辑重复正文条目：目标状态不因正文变化而复活", () => {
	const cwd = mkdtempSync(join(tmpdir(), "liyuan-lore-migrate-"));
	try {
		const rel = "assets/lorebooks/duplicate.json";
		const abs = join(cwd, rel);
		mkdirSync(join(cwd, "assets/lorebooks"), { recursive: true });
		writeFileSync(abs, JSON.stringify({ entries: {
			"a": { uid: 4, comment: "甲", key: ["same"], content: "相同正文" },
			"b": { uid: 4, comment: "乙", key: ["same"], content: "相同正文" },
		} }), "utf8");
		const config = { card: "cards/test.json", lorebooks: [rel], disabledLore: [loreFingerprint("相同正文")] } as Parameters<typeof patchLoreEntryAnywhere>[1];
		const target = loadLorebookFile(abs)[1]!;
		const updated = patchLoreEntryAnywhere(cwd, config, target.entryId!, { content: "乙的新正文" }, rel);
		assert.ok(updated);
		const savedConfig = JSON.parse(readFileSync(join(cwd, "liyuan.config.json"), "utf8")) as { disabledLore: string[] };
		assert.ok(savedConfig.disabledLore.includes(`lore:off:${target.entryId}`));
		assert.deepEqual(applyDisabledLore(loadLorebookFile(abs), savedConfig.disabledLore).map((entry) => entry.enabled), [false, false]);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

 test("删除唯一条目清理旧停用指纹，跨世界书重复时保留它", () => {
	const cwd = mkdtempSync(join(tmpdir(), "liyuan-lore-delete-"));
	try {
		const firstRel = "assets/lorebooks/first.json";
		const secondRel = "assets/lorebooks/second.json";
		mkdirSync(join(cwd, "assets/lorebooks"), { recursive: true });
		const raw = (uid: number) => JSON.stringify({ entries: {
			entry: { uid, comment: "同正文", key: ["same"], content: "相同正文" },
		} });
		writeFileSync(join(cwd, firstRel), raw(1), "utf8");
		writeFileSync(join(cwd, secondRel), raw(2), "utf8");
		const fingerprint = loreFingerprint("相同正文");
		const config = { card: "cards/test.json", lorebooks: [firstRel, secondRel], disabledLore: [fingerprint] } as Parameters<typeof deleteLoreEntryAnywhere>[1];
		const first = loadLorebookFile(join(cwd, firstRel))[0]!;
		assert.ok(deleteLoreEntryAnywhere(cwd, config, first.entryId!, firstRel));
		const afterFirstDelete = JSON.parse(readFileSync(join(cwd, "liyuan.config.json"), "utf8")) as { disabledLore: string[] };
		assert.ok(afterFirstDelete.disabledLore.includes(fingerprint), "另一世界书的同正文条目仍由旧指纹保持停用");

		const second = loadLorebookFile(join(cwd, secondRel))[0]!;
		assert.ok(deleteLoreEntryAnywhere(cwd, { ...config, disabledLore: [fingerprint] }, second.entryId!, secondRel));
		const afterLastDelete = JSON.parse(readFileSync(join(cwd, "liyuan.config.json"), "utf8")) as { disabledLore?: string[] };
		assert.ok(!afterLastDelete.disabledLore?.includes(fingerprint), "删除最后一个匹配条目后应移除旧停用记录");
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test("世界书条目身份：重复正文按来源键区分，修改正文后身份保持稳定", () => {
	const dir = mkdtempSync(join(tmpdir(), "liyuan-lore-id-"));
	try {
		const objectPath = join(dir, "object.json");
		writeFileSync(objectPath, JSON.stringify({ entries: {
			"a": { uid: 7, comment: "甲", key: ["same"], content: "相同正文", disable: false },
			"b": { uid: 7, comment: "乙", key: ["same"], content: "相同正文", disable: false },
		} }), "utf8");
		const objectEntries = loadLorebookFile(objectPath);
		assert.equal(new Set(objectEntries.map((entry) => entry.entryId)).size, 2, "重复 uid 也不能合并对象键不同的条目");
		assert.equal(mergeEntries(objectEntries, objectEntries).length, 2);
		const objectTarget = objectEntries[1]!;
		const objectUpdated = patchLorebookFileEntry(objectPath, objectTarget.entryId!, { content: "乙的新正文" });
		assert.ok(objectUpdated);
		assert.equal(objectUpdated.entry.entryId, objectTarget.entryId);
		assert.deepEqual(loadLorebookFile(objectPath).map((entry) => entry.content), ["相同正文", "乙的新正文"]);
		assert.ok(deleteLorebookFileEntry(objectPath, objectTarget.entryId!));
		assert.deepEqual(loadLorebookFile(objectPath).map((entry) => entry.content), ["相同正文"]);

		const arrayPath = join(dir, "array.json");
		writeFileSync(arrayPath, JSON.stringify({ entries: [
			{ comment: "甲", content: "相同正文" },
			{ comment: "乙", content: "相同正文" },
		] }), "utf8");
		const before = loadLorebookFile(arrayPath);
		assert.equal(new Set(before.map((entry) => entry.entryId)).size, 2);
		const target = before[1]!;
		const updated = patchLorebookFileEntry(arrayPath, target.entryId!, { content: "乙的新正文" });
		assert.ok(updated);
		assert.notEqual(updated.entry.entryId, target.entryId, "首次写入时为数组条目持久化 UUID");
		assert.deepEqual(loadLorebookFile(arrayPath).map((entry) => entry.content), ["相同正文", "乙的新正文"]);
		const afterPatch = loadLorebookFile(arrayPath);
		assert.equal(afterPatch[1]!.entryId, updated.entry.entryId);
		assert.ok(deleteLorebookFileEntry(arrayPath, afterPatch[0]!.entryId!));
		assert.equal(loadLorebookFile(arrayPath)[0]!.entryId, updated.entry.entryId, "删除前项后目标身份不可随数组下标漂移");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("数组世界书身份跨重排稳定，并迁移旧停用覆盖", () => {
	const cwd = mkdtempSync(join(tmpdir(), "liyuan-lore-reorder-"));
	try {
		const rel = "assets/lorebooks/array.json";
		const path = join(cwd, rel);
		mkdirSync(join(cwd, "assets/lorebooks"), { recursive: true });
		const first = { comment: "甲", keys: ["相同"], content: "同一正文" };
		const second = { comment: "乙", keys: ["相同"], content: "同一正文" };
		writeFileSync(path, JSON.stringify({ entries: [first, second] }), "utf8");
		const before = loadLorebookFile(path);
		const target = before[0]!;
		const oldIndexId = JSON.stringify([path.replace(/\\/g, "/"), "index:0"]);
		assert.equal(applyDisabledLore(before, [`lore:off:${oldIndexId}`])[0]!.enabled, false, "已有 index 停用状态仍能读取");
		const config = { card: "cards/test.json", lorebooks: [rel], disabledLore: [`lore:off:${target.entryId}`] } as Parameters<typeof patchLoreEntryAnywhere>[1];
		writeFileSync(path, JSON.stringify({ entries: [second, first] }), "utf8");
		const updated = patchLoreEntryAnywhere(cwd, config, target.entryId!, { comment: "甲已修改" }, rel);
		assert.ok(updated);
		assert.equal(updated.entry.comment, "甲已修改", "旧身份在数组重排后仍定位到原条目");
		const stored = JSON.parse(readFileSync(path, "utf8")) as { entries: Array<Record<string, unknown>> };
		assert.ok(stored.entries.every((entry) => typeof entry.liyuan_id === "string" && !String(entry.liyuan_id).startsWith("index:")));
		const savedConfig = JSON.parse(readFileSync(join(cwd, "liyuan.config.json"), "utf8")) as { disabledLore: string[] };
		assert.ok(savedConfig.disabledLore.includes(`lore:off:${updated.entry.entryId}`), "旧 index/内容身份覆盖迁移到持久 UUID");
		assert.ok(!savedConfig.disabledLore.includes(`lore:off:${target.entryId}`));
		const after = loadLorebookFile(path);
		assert.equal(applyDisabledLore(after, savedConfig.disabledLore).find((entry) => entry.entryId === updated.entry.entryId)?.enabled, false);
		const reversed = { entries: [...stored.entries].reverse() };
		writeFileSync(path, JSON.stringify(reversed), "utf8");
		assert.equal(loadLorebookFile(path).find((entry) => entry.entryId === updated.entry.entryId)?.comment, "甲已修改");
		const persisted = readFileSync(path, "utf8");
		const staleIndexId = JSON.stringify([path.replace(/\\/g, "/"), "index:0"]);
		assert.equal(patchLorebookFileEntry(path, staleIndexId, { comment: "不能按旧位置改写" }), null);
		assert.equal(deleteLorebookFileEntry(path, staleIndexId), null);
		assert.equal(readFileSync(path, "utf8"), persisted, "持久化后不再按旧数组位置接受写操作");
		const deletePath = join(cwd, "assets/lorebooks/delete-array.json");
		writeFileSync(deletePath, JSON.stringify({ entries: [first, second] }), "utf8");
		const deleteTarget = loadLorebookFile(deletePath)[1]!;
		writeFileSync(deletePath, JSON.stringify({ entries: [second, first] }), "utf8");
		assert.equal(deleteLorebookFileEntry(deletePath, deleteTarget.entryId!)?.comment, "乙");
		assert.deepEqual(loadLorebookFile(deletePath).map((entry) => entry.comment), ["甲"]);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test("旧数组 index 停用记录在首次写入时迁移为持久 ID", () => {
	const cwd = mkdtempSync(join(tmpdir(), "liyuan-lore-index-migrate-"));
	try {
		const rel = "assets/lorebooks/array.json";
		const path = join(cwd, rel);
		mkdirSync(join(cwd, "assets/lorebooks"), { recursive: true });
		writeFileSync(path, JSON.stringify({ entries: [
			{ comment: "甲", content: "同正文" },
			{ comment: "乙", content: "同正文" },
		] }), "utf8");
		const legacyId = JSON.stringify([path.replace(/\\/g, "/"), "index:0"]);
		const config = { card: "cards/test.json", lorebooks: [rel], disabledLore: [`lore:off:${legacyId}`] } as Parameters<typeof patchLoreEntryAnywhere>[1];
		const target = loadLorebookFile(path)[0]!;
		const updated = patchLoreEntryAnywhere(cwd, config, target.entryId!, { comment: "甲改名" }, rel);
		assert.ok(updated);
		const saved = JSON.parse(readFileSync(join(cwd, "liyuan.config.json"), "utf8")) as { disabledLore: string[] };
		assert.ok(saved.disabledLore.includes(`lore:off:${updated.entry.entryId}`));
		assert.ok(!saved.disabledLore.includes(`lore:off:${legacyId}`));
		assert.equal(applyDisabledLore(loadLorebookFile(path), saved.disabledLore).find((entry) => entry.entryId === updated.entry.entryId)?.enabled, false);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test("数组世界书启停会持久化 ID，并在重排后保持目标状态", async () => {
	const cwd = mkdtempSync(join(tmpdir(), "liyuan-lore-toggle-array-"));
	const rel = "assets/lorebooks/array.json";
	const path = join(cwd, rel);
	let server: ReturnType<typeof createServer> | undefined;
	try {
		mkdirSync(join(cwd, "assets/lorebooks"), { recursive: true });
		writeFileSync(join(cwd, "liyuan.config.json"), JSON.stringify({ card: "cards/test.json", lorebooks: [rel] }), "utf8");
		writeFileSync(path, JSON.stringify({ entries: [
			{ comment: "甲", content: "同正文" },
			{ comment: "乙", content: "同正文" },
		] }), "utf8");
		const host = { cwd, isStreaming: () => false, softRefreshConfig: async () => undefined, notify: () => undefined } as never;
		server = createServer((req, res) => { void handleApiRequest(req, res, host); });
		await new Promise<void>((resolve, reject) => {
			server!.once("error", reject);
			server!.listen(0, "127.0.0.1", resolve);
		});
		const address = server.address();
		assert.ok(address && typeof address !== "string");
		const base = `http://127.0.0.1:${address.port}`;
		const listed = await fetch(`${base}/api/lorebook?path=${encodeURIComponent(rel)}`);
		const listing = await listed.json() as { entries: Array<{ entryId: string; comment: string }> };
		const target = listing.entries.find((entry) => entry.comment === "乙")!;
		const response = await fetch(`${base}/api/lorebook/toggle`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ entryId: target.entryId, enabled: false }),
		});
		const toggled = await response.json() as { entryIds: string[] };
		assert.equal(response.status, 200, JSON.stringify(toggled));
		const savedEntries = loadLorebookFile(path);
		const savedTarget = savedEntries.find((entry) => entry.comment === "乙")!;
		const config = JSON.parse(readFileSync(join(cwd, "liyuan.config.json"), "utf8")) as { disabledLore: string[] };
		assert.ok(savedTarget.entryId && savedTarget.entryId !== target.entryId);
		assert.deepEqual(toggled.entryIds, [savedTarget.entryId], "启停回传首次写入后的持久身份");
		assert.ok(config.disabledLore.includes(`lore:off:${savedTarget.entryId}`));
		assert.equal(applyDisabledLore(savedEntries, config.disabledLore).find((entry) => entry.comment === "乙")?.enabled, false);
		const raw = JSON.parse(readFileSync(path, "utf8")) as { entries: unknown[] };
		writeFileSync(path, JSON.stringify({ entries: [...raw.entries].reverse() }), "utf8");
		assert.equal(applyDisabledLore(loadLorebookFile(path), config.disabledLore).find((entry) => entry.comment === "乙")?.enabled, false);
		const enableResponse = await fetch(`${base}/api/lorebook/toggle`, {
			method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ entryId: toggled.entryIds[0], enabled: true }),
		});
		assert.equal(enableResponse.status, 200, await enableResponse.text());
		const enabledConfig = JSON.parse(readFileSync(join(cwd, "liyuan.config.json"), "utf8")) as { disabledLore: string[] };
		assert.ok(applyDisabledLore(loadLorebookFile(path), enabledConfig.disabledLore).every((entry) => entry.enabled), "重排后用回传身份重新启用，不能只更新页面状态");
		const beforeStale = readFileSync(path, "utf8");
		const stale = await fetch(`${base}/api/lorebook/toggle`, {
			method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ entryId: target.entryId, enabled: false }),
		});
		assert.equal(stale.status, 400, await stale.text());
		assert.equal(readFileSync(path, "utf8"), beforeStale);
		writeFileSync(path, JSON.stringify({ entries: [{ content: "没有标题和关键词" }] }), "utf8");
		const unnamed = loadLorebookFile(path)[0]!;
		const deleted = await fetch(`${base}/api/lorebook/entry?id=${encodeURIComponent(unnamed.entryId!)}&path=${encodeURIComponent(rel)}`, { method: "DELETE" });
		assert.equal(deleted.status, 200, await deleted.text());
		assert.deepEqual(loadLorebookFile(path), []);
		const duplicate = { content: "完全相同且不可区分" };
		writeFileSync(path, JSON.stringify({ entries: [duplicate, duplicate] }), "utf8");
		const ambiguousBefore = readFileSync(path, "utf8");
		const ambiguous = await fetch(`${base}/api/lorebook/toggle`, {
			method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ entryId: loadLorebookFile(path)[0]!.entryId, enabled: false }),
		});
		assert.equal(ambiguous.status, 400, await ambiguous.text());
		assert.equal(readFileSync(path, "utf8"), ambiguousBefore);
	} finally {
		if (server?.listening) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
		rmSync(cwd, { recursive: true, force: true });
	}
});

test("完全相同且没有稳定 ID 的数组条目拒绝修改与删除", () => {
	const dir = mkdtempSync(join(tmpdir(), "liyuan-lore-ambiguous-"));
	try {
		const path = join(dir, "array.json");
		const row = { comment: "重叠", keys: ["同"], content: "完全相同" };
		writeFileSync(path, JSON.stringify({ entries: [row, { ...row }] }), "utf8");
		const before = readFileSync(path, "utf8");
		const [first] = loadLorebookFile(path);
		assert.equal(patchLorebookFileEntry(path, first!.entryId!, { comment: "不能猜" }), null);
		assert.equal(deleteLorebookFileEntry(path, first!.entryId!), null);
		assert.equal(readFileSync(path, "utf8"), before);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("ST 世界书格式加载（key/disable/order）", () => {
	const entries = loadLorebookFile(bookPath);
	assert.equal(entries.length, 4);
	assert.ok(entries.every((e) => e.enabled));
	assert.equal(constantEntries(entries).length, 0);
});

test("卡内嵌格式归一化（keys/enabled/insertion_order）", () => {
	const entries = normalizeEntries([
		{ id: 7, keys: ["a", "b"], secondary_keys: ["c"], enabled: false, insertion_order: 42, content: "x", name: "t" },
	]);
	assert.equal(entries[0].uid, 7);
	assert.deepEqual(entries[0].keys, ["a", "b"]);
	assert.deepEqual(entries[0].secondaryKeys, ["c"]);
	assert.equal(entries[0].enabled, false);
	assert.equal(entries[0].order, 42);
	assert.equal(entries[0].comment, "t");
});

test("ST 世界书与卡内嵌格式保留 position/depth/role/outletName", () => {
	const entries = normalizeEntries([
		{ uid: 1, key: ["k1"], content: "before", position: 0 },
		{ uid: 2, key: ["k2"], content: "after", position: 1 },
		{ uid: 3, key: ["k3"], content: "atDepth", position: 4, depth: 2, role: 2 },
		{ uid: 4, key: ["k4"], content: "outlet", position: 7, outletName: "custom_slot" },
		{
			id: 5,
			keys: ["k5"],
			content: "cardExtDepth",
			position: "before_char",
			extensions: { position: 4, depth: 3, role: 1, outlet_name: "from_ext" },
		},
		{ id: 6, keys: ["k6"], content: "cardAfterChar", position: "after_char" },
	]);
	assert.equal(entries[0].position, 0);
	assert.equal(entries[1].position, 1);
	assert.equal(entries[2].position, 4);
	assert.equal(entries[2].depth, 2);
	assert.equal(entries[2].role, "assistant");
	assert.equal(entries[3].position, 7);
	assert.equal(entries[3].outletName, "custom_slot");
	assert.equal(entries[4].position, 4);
	assert.equal(entries[4].depth, 3);
	assert.equal(entries[4].role, "user");
	assert.equal(entries[4].outletName, "from_ext");
	assert.equal(entries[5].position, 1);
});

test("合并去重（独立世界书与卡内嵌书内容相同）", () => {
	const entries = loadLorebookFile(bookPath);
	const merged = mergeEntries(entries, entries);
	assert.equal(merged.length, 4);
});

test("关键词被动激活：英文命中", () => {
	const entries = loadLorebookFile(bookPath);
	const activated = scanEntries(entries, "Last night I was chased by a Gloomhound through the woods.", 5);
	const comments = activated.map((e) => e.comment);
	assert.ok(comments.includes("gloomhound"));
	assert.ok(comments.includes("mistvale"), "woods 应触发 mistvale 条目（key: wood）");
});

test("关键词被动激活：中文文本不误触发（验证 S2 探针场景成立）", () => {
	const entries = loadLorebookFile(bookPath);
	const activated = scanEntries(entries, "我昨晚在树林里被黑色的怪兽追赶，太可怕了。", 5);
	assert.equal(activated.length, 0);
});

test("激活上限", () => {
	const entries = loadLorebookFile(bookPath);
	const activated = scanEntries(entries, "gloomhound beast in mistvale forest glade with magic power", 2);
	assert.equal(activated.length, 2);
});

test("主动检索：Gloomhound 排第一", () => {
	const entries = loadLorebookFile(bookPath);
	const hits = searchEntries(entries, "Gloomhound curse darkness", 3);
	assert.ok(hits.length >= 1);
	assert.equal(hits[0].entry.comment, "gloomhound");
});

test("主动检索：空查询与无命中", () => {
	const entries = loadLorebookFile(bookPath);
	assert.deepEqual(searchEntries(entries, "", 3), []);
	assert.deepEqual(searchEntries(entries, "量子力学", 3), []);
});

test("appendLorebookFileEntry：ST 对象 entries——保持对象形态与顶层字段，uid 不撞车", () => {
	const dir = mkdtempSync(join(tmpdir(), "liyuan-lore-add-"));
	try {
		const dest = join(dir, "Mistvale.json");
		copyFileSync(bookPath, dest);
		const before = loadLorebookFile(dest);
		const beforeJson = JSON.parse(readFileSync(dest, "utf8")) as Record<string, unknown>;
		const added = appendLorebookFileEntry(dest, {
			comment: "南阳宵禁",
			keys: ["南阳", "宵禁"],
			content: "南阳城亥时起宵禁，巡夜的是黑甲卫。",
		});
		assert.ok(added);
		assert.equal(added.comment, "南阳宵禁");
		assert.deepEqual(added.keys, ["南阳", "宵禁"]);
		assert.equal(added.constant, false, "默认蓝灯");
		assert.equal(added.enabled, true);
		assert.equal(added.order, 100);

		const json = JSON.parse(readFileSync(dest, "utf8")) as Record<string, unknown>;
		assert.ok(!Array.isArray(json.entries), "对象 entries 必须仍是对象");
		assert.equal(json.name, beforeJson.name, "顶层 name 等字段不得丢失");
		const after = loadLorebookFile(dest);
		assert.equal(after.length, before.length + 1);
		// uid 唯一——别名缓存按 uid 键控，撞车会串条目
		const uids = after.map((e) => e.uid);
		assert.equal(new Set(uids).size, uids.length, "uid 必须唯一");

		// 内容重复：返回 null 且不写文件
		const snapshot = readFileSync(dest, "utf8");
		const dup = appendLorebookFileEntry(dest, {
			comment: "另起标题",
			keys: ["x"],
			content: "南阳城亥时起宵禁，巡夜的是黑甲卫。",
		});
		assert.equal(dup, null);
		assert.equal(readFileSync(dest, "utf8"), snapshot, "重复内容不得写文件");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("appendLorebookFileEntry：文件不存在则新建数组格式；绿灯/次要词/order 落位", () => {
	const dir = mkdtempSync(join(tmpdir(), "liyuan-lore-add2-"));
	try {
		const dest = join(dir, "nested", "overlay.json");
		const a = appendLorebookFileEntry(dest, {
			comment: "王都",
			keys: ["王都"],
			content: "王都居中原之心。",
			constant: true,
			order: 5,
		});
		assert.ok(a, "父目录不存在也应能新建");
		assert.equal(a.constant, true);
		assert.equal(a.order, 5);

		// 次要词取三字：两字中文走 keyMatches 的词边界路径，本就不命中（见「中文不误触发」用例）
		const b = appendLorebookFileEntry(dest, {
			comment: "黑甲卫",
			keys: ["黑甲卫"],
			secondaryKeys: ["王都城"],
			selective: true,
			content: "黑甲卫只听王命。",
		});
		assert.ok(b);
		assert.equal(b.selective, true);
		assert.deepEqual(b.secondaryKeys, ["王都城"]);

		const json = JSON.parse(readFileSync(dest, "utf8")) as { entries: Array<Record<string, unknown>> };
		assert.ok(Array.isArray(json.entries));
		assert.equal(json.entries.length, 2);
		assert.notEqual(json.entries[0].uid, json.entries[1].uid);
		// 两套字段名同写：导回酒馆与再读都认
		assert.deepEqual(json.entries[0].key, ["王都"]);
		assert.deepEqual(json.entries[0].keys, ["王都"]);
		assert.equal(json.entries[0].insertion_order, 5);
		assert.equal(json.entries[0].order, 5);
		assert.equal(json.entries[0].disable, false);
		assert.equal(json.entries[0].enabled, true);

		// selective 无次要词时不得留脏状态
		const c = appendLorebookFileEntry(dest, {
			comment: "无次要词",
			keys: ["k"],
			content: "内容 C。",
			selective: true,
		});
		assert.ok(c);
		assert.equal(c.selective, false);

		// 追加后仍可被检索与关键词扫描命中
		const entries = loadLorebookFile(dest);
		assert.equal(entries.length, 3);
		assert.equal(constantEntries(entries).length, 1);
		assert.ok(scanEntries(entries, "黑甲卫昨夜巡过王都城长街", 5).some((e) => e.comment === "黑甲卫"));
		assert.equal(
			scanEntries(entries, "黑甲卫昨夜巡街", 5).length,
			0,
			"selective 条目次要词未命中时不应激活",
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("deleteLorebookFileEntry：ST 对象 entries——删中间一条，其余原样（含未知字段）", () => {
	const dir = mkdtempSync(join(tmpdir(), "liyuan-lore-del-"));
	try {
		const dest = join(dir, "Mistvale.json");
		copyFileSync(bookPath, dest);
		const before = loadLorebookFile(dest);
		const target = before[1];
		const fp = loreFingerprint(target.content);
		const removed = deleteLorebookFileEntry(dest, fp);
		assert.ok(removed);
		assert.equal(loreFingerprint(removed.content), fp);
		const after = loadLorebookFile(dest);
		assert.equal(after.length, before.length - 1);
		assert.ok(!after.some((e) => loreFingerprint(e.content) === fp), "目标条目应消失");
		for (const e of before) {
			if (loreFingerprint(e.content) === fp) continue;
			assert.ok(after.some((a) => a.content === e.content), "其余条目原样保留");
		}
		assert.ok(JSON.parse(readFileSync(dest, "utf8")).entries, "文件仍是合法 JSON");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("deleteLorebookFileEntry：数组 entries（补充设定格式）+ 未命中不写文件", () => {
	const dir = mkdtempSync(join(tmpdir(), "liyuan-lore-del2-"));
	try {
		const dest = join(dir, "overlay.json");
		const raw = {
			entries: [
				{ uid: 9000, keys: ["甲"], comment: "条目甲", content: "甲的内容", enabled: true, custom_field: "keep" },
				{ uid: 9001, keys: ["乙"], comment: "条目乙", content: "乙的内容", enabled: true },
			],
		};
		writeFileSync(dest, JSON.stringify(raw, null, "\t"), "utf8");
		// 未命中：返回 null 且文件不变
		const before = readFileSync(dest, "utf8");
		assert.equal(deleteLorebookFileEntry(dest, "ffffffffffff"), null);
		assert.equal(readFileSync(dest, "utf8"), before, "未命中不得写文件");
		// 命中：删乙留甲，甲的未知字段保留
		const removed = deleteLorebookFileEntry(dest, loreFingerprint("乙的内容"));
		assert.ok(removed);
		assert.equal(removed.comment, "条目乙");
		const json = JSON.parse(readFileSync(dest, "utf8")) as { entries: Array<Record<string, unknown>> };
		assert.equal(json.entries.length, 1);
		assert.equal(json.entries[0].comment, "条目甲");
		assert.equal(json.entries[0].custom_field, "keep", "未知 ST 字段不得丢失");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("patchLorebookFileEntry：改 constant/order 写回并保留其它条目", () => {
	const dir = mkdtempSync(join(tmpdir(), "liyuan-lore-"));
	try {
		const dest = join(dir, "Mistvale.json");
		copyFileSync(bookPath, dest);
		const before = loadLorebookFile(dest);
		const target = before[0];
		const fp = loreFingerprint(target.content);
		const r = patchLorebookFileEntry(dest, fp, { constant: true, order: 7 });
		assert.ok(r);
		assert.equal(r.entry.constant, true);
		assert.equal(r.entry.order, 7);
		const after = loadLorebookFile(dest);
		assert.equal(after.length, before.length);
		const updated = after.find((e) => loreFingerprint(e.content) === fp);
		assert.ok(updated);
		assert.equal(updated.constant, true);
		assert.equal(updated.order, 7);
		// 文件仍是合法 JSON
		assert.ok(JSON.parse(readFileSync(dest, "utf8")).entries);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("patchLorebookFileEntry：enabled 写回源文件（导入即关闭的条目可启用）", () => {
	const dir = mkdtempSync(join(tmpdir(), "liyuan-lore-"));
	try {
		const dest = join(dir, "book.json");
		// ST 对象 entries 格式，条目带 disable:true——导入即关闭的典型来源
		writeFileSync(
			dest,
			JSON.stringify({
				name: "book",
				entries: {
					"0": { uid: 0, key: ["x"], content: "c", disable: true, order: 100 },
				},
			}),
			"utf8",
		);
		const before = loadLorebookFile(dest);
		assert.equal(before[0].enabled, false, "源文件 disable:true 应归一化为停用");
		const fp = loreFingerprint(before[0].content);
		const r = patchLorebookFileEntry(dest, fp, { enabled: true });
		assert.ok(r);
		assert.equal(r.entry.enabled, true);
		const after = loadLorebookFile(dest);
		assert.equal(after[0].enabled, true, "写回后应可启用");
		const raw = JSON.parse(readFileSync(dest, "utf8")) as {
			entries: Record<string, { disable?: boolean; enabled?: boolean }>;
		};
		assert.equal(raw.entries["0"].disable, false, "ST 字段 disable 应翻为 false");
		assert.equal(raw.entries["0"].enabled, true, "V2 字段 enabled 应翻为 true");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
