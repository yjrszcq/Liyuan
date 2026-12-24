import { toWireHistory, type WireMsg, type WireNames } from "./wire.ts";

function statusRootKeys(mvu?: Record<string, unknown>): Set<string> {
	if (!mvu) return new Set();
	const statData = mvu.stat_data;
	const root = statData && typeof statData === "object" && !Array.isArray(statData) ? statData as Record<string, unknown> : mvu;
	return new Set(Object.keys(root));
}

function stripStatusAppendix(text: string, roots: Set<string>): string {
	if (roots.size === 0) return text.trim();
	let offset = 0;
	for (const line of text.split(/(?<=\n)/)) {
		const content = line.replace(/\r?\n$/, "");
		const heading = /^([^:\r\n]+):\s*$/.exec(content);
		const key = heading?.[1] ?? "";
		if (key && roots.has(key)) {
			const rest = text.slice(offset + line.length);
			if (/^\s{2,}[^\r\n]+:\s*/m.test(rest)) return text.slice(0, offset).trimEnd();
		}
		offset += line.length;
	}
	return text.trim();
}

/** 生成仅供离线导出的消息副本，保留剧情数据原文。 */
export function stripMvuStatusFromMessages(messages: unknown[], mvu?: Record<string, unknown>): unknown[] {
	const roots = statusRootKeys(mvu);
	return messages.map((value) => {
		if (!value || typeof value !== "object") return value;
		const message = value as { role?: unknown; customType?: unknown; content?: unknown };
		const isExportedAssistant = message.role === "assistant" ||
			(message.role === "custom" && (message.customType === "rp-greeting" || message.customType === "rp-edited-reply"));
		if (!isExportedAssistant) return value;
		if (typeof message.content === "string") {
			return { ...message, content: stripStatusAppendix(message.content, roots) };
		}
		if (!Array.isArray(message.content)) return value;
		return {
			...message,
			content: message.content.map((part) => {
				if (!part || typeof part !== "object" || (part as { type?: unknown }).type !== "text") return part;
				const text = (part as { text?: unknown }).text;
				return typeof text === "string" ? { ...part, text: stripStatusAppendix(text, roots) } : part;
			}),
		};
	});
}

/** 构建仅供离线导出的 wire 历史，先移除 MVU 状态树尾附页。 */
export function chatExportTurnsFromMessages(
	messages: unknown[],
	names: WireNames,
	userFallback: string,
	mvu?: Record<string, unknown>,
): Array<{ floor: number; role: "user" | "assistant"; speaker: string; text: string }> {
	return chatExportTurnsFromWire(toWireHistory(stripMvuStatusFromMessages(messages, mvu), names, { skin: null }), names, userFallback);
}

/** 将展示 wire 消息映射为阅读版楼层，忽略独立思考、时间线和非叙事通道。 */
export function chatExportTurnsFromWire(
	messages: WireMsg[],
	names: WireNames,
	userFallback: string,
): Array<{ floor: number; role: "user" | "assistant"; speaker: string; text: string }> {
	const turns: Array<{ floor: number; role: "user" | "assistant"; speaker: string; text: string }> = [];
	for (const message of messages) {
		if (message.channel !== "user" && message.channel !== "narrative" && message.channel !== "greeting") continue;
		if (message.backstage) continue;
		if (message.placeholder) continue;
		const text = message.text.trim();
		if (!text) continue;
		const role = message.channel === "user" ? "user" : "assistant";
		turns.push({
			floor: turns.length + 1,
			role,
			speaker: message.name?.trim() || (role === "user" ? names.userName || userFallback : names.charName || "AI"),
			text,
		});
	}
	return turns;
}
