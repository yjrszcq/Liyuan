import { t } from "../src/i18n/index.ts";
import type { AssistantMsgLike, StageModelLike, StageStreamFn } from "../src/stage/engine.ts";

/** 一次性旁路文本调用，沿用调用方选定的模型与流包装。 */
export function createSideTextOnce(stream: StageStreamFn) {
	return async (
		model: StageModelLike | undefined,
		systemPrompt: string,
		userText: string,
		opts?: { maxTokens?: number; reasoning?: string; signal?: AbortSignal },
	): Promise<string | { error: string }> => {
		if (!model) return { error: t("无可用模型") };
		const modelMax = typeof model.maxTokens === "number" && model.maxTokens > 0 ? Math.floor(model.maxTokens) : undefined;
		const resolvedMaxTokens = opts?.maxTokens ?? modelMax ?? 8192;
		try {
			const s = stream(
				model,
				{ systemPrompt, messages: [{ role: "user", content: [{ type: "text", text: userText }], timestamp: Date.now() }] },
				{ maxTokens: resolvedMaxTokens, reasoning: (opts?.reasoning ?? "off") as never, signal: opts?.signal },
			);
			let final: AssistantMsgLike | null = null;
			for await (const e of s) {
				if (e.type === "done") final = e.message ?? null;
				else if (e.type === "error") return { error: e.error?.errorMessage || `stopReason=${e.error?.stopReason ?? "?"}` };
			}
			if (!final) return { error: t("流未产出最终消息") };
			if (final.stopReason === "length") return { error: t("旁路回复被截断（stopReason=length；配置上限 {n} token）", { n: resolvedMaxTokens }) };
			const text = final.content
				.filter((c) => c.type === "text")
				.map((c) => c.text ?? "")
				.join("")
				.trim();
			return text || { error: t("最终消息无文本") };
		} catch (err) {
			return { error: err instanceof Error ? err.message : String(err) };
		}
	};
}
