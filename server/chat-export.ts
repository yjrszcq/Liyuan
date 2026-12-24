import type { WireMsg, WireNames } from "./wire.ts";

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
