import assert from "node:assert/strict";
import test from "node:test";
import { applyEntryThinkingMap, findModelEntry, modelsForRuntime } from "../src/agent-config.ts";
import type { AssistantMsgLike, StageStreamEvent } from "../src/stage/engine.ts";
import { createSideTextOnce } from "../server/side-text.ts";

const model = { id: "side-model", provider: "test" };
const complete: AssistantMsgLike = {
	role: "assistant",
	content: [{ type: "text", text: '{"ok":true}' }],
	stopReason: "stop",
};

function fakeStream(events: StageStreamEvent[], final = complete) {
	return {
		async *[Symbol.asyncIterator]() {
			for (const event of events) yield event;
		},
		result: async () => final,
	};
}

test("server side text uses the selected entry budget for duplicate model IDs", async () => {
	const entries = [
		{ id: model.id, label: "large", maxTokens: 32768 },
		{ id: model.id, label: "small", maxTokens: 12288 },
	];
	const base = { ...model, ...modelsForRuntime(entries)[0]! };
	assert.equal(base.maxTokens, 32768);
	for (const entry of entries) {
		const selected = applyEntryThinkingMap(base, findModelEntry(entries, entry.label));
		const run = createSideTextOnce((requestModel, _context, options) => {
			assert.equal(requestModel, selected);
			assert.equal(options?.maxTokens, entry.maxTokens);
			return fakeStream([{ type: "done", message: complete }]);
		});
		assert.equal(await run(selected, "system", "user"), '{"ok":true}');
	}
	assert.equal(base.maxTokens, 32768, "selecting another entry must preserve the runtime model budget");
});

test("server side text preserves explicit, model and fallback output budgets", async () => {
	for (const { configured, override, expected } of [
		{ configured: 12000, override: 16384, expected: 16384 },
		{ configured: 12000.9, override: undefined, expected: 12000 },
		{ configured: undefined, override: undefined, expected: 8192 },
		{ configured: 0, override: undefined, expected: 8192 },
		{ configured: -1, override: undefined, expected: 8192 },
	]) {
		const run = createSideTextOnce((_model, _context, options) => {
			assert.equal(options?.maxTokens, expected);
			return fakeStream([{ type: "done", message: complete }]);
		});
		assert.equal(await run({ ...model, maxTokens: configured }, "system", "user", { maxTokens: override }), '{"ok":true}');
	}
});

test("server side text rejects length truncation even when the final text is valid JSON", async () => {
	for (const text of ['{"ok":true}', "[]", ""]) {
		const final: AssistantMsgLike = { ...complete, content: [{ type: "text", text }], stopReason: "length" };
		const run = createSideTextOnce(() => fakeStream([{ type: "done", message: final }], final));
		assert.deepEqual(await run(model, "system", "user", { maxTokens: 2222 }), {
			error: "旁路回复被截断（stopReason=length；配置上限 2222 token）",
		});
	}
});

test("server side text forwards prompts, reasoning and cancellation and returns final text only", async () => {
	const signal = new AbortController().signal;
	const final: AssistantMsgLike = {
		...complete,
		content: [
			{ type: "thinking", thinking: "private reasoning" },
			{ type: "text", text: "  {\"ok\":" },
			{ type: "text", text: "true}  " },
		],
	};
	const run = createSideTextOnce((_model, context, options) => {
		assert.equal(context.systemPrompt, "system");
		const [message] = context.messages as Array<{ role: string; content: unknown; timestamp: number }>;
		assert.equal(message!.role, "user");
		assert.deepEqual(message!.content, [{ type: "text", text: "user" }]);
		assert.equal(options?.reasoning, "high");
		assert.equal(options?.signal, signal);
		return fakeStream([
			{ type: "text_delta", delta: "partial draft" },
			{ type: "done", message: final },
		], final);
	});
	assert.equal(await run(model, "system", "user", { reasoning: "high", signal }), '{"ok":true}');
});

test("server side text preserves model, stream and empty-response failures", async () => {
	const error: AssistantMsgLike = { ...complete, stopReason: "error", errorMessage: "provider rejected request" };
	const runError = createSideTextOnce(() => fakeStream([{ type: "error", error }], error));
	assert.deepEqual(await runError(model, "system", "user"), { error: "provider rejected request" });
	const runMissing = createSideTextOnce(() => fakeStream([]));
	assert.deepEqual(await runMissing(undefined, "system", "user"), { error: "无可用模型" });
	assert.deepEqual(await runMissing(model, "system", "user"), { error: "流未产出最终消息" });
	const empty: AssistantMsgLike = { ...complete, content: [] };
	const runEmpty = createSideTextOnce(() => fakeStream([{ type: "done", message: empty }], empty));
	assert.deepEqual(await runEmpty(model, "system", "user"), { error: "最终消息无文本" });
	const runThrown = createSideTextOnce(() => { throw new Error("connection closed"); });
	assert.deepEqual(await runThrown(model, "system", "user"), { error: "connection closed" });
});
