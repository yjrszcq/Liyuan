import type { LoreEntryDiagnostic } from "./lore-diagnostics.ts";

/** Display-only metadata persisted with the final reply, never included in model history. */
export interface TurnDiagnostics {
	model: string;
	provider?: string;
	thinking: string;
	elapsedMs: number;
	firstTextMs?: number;
	calls: number;
	/** Received assistant payload lengths in UTF-16 code units, including tool rounds and retries. */
	thinkingChars: number;
	textChars: number;
	/** Sum of nonzero reported usage, excluding scribe and compaction. All-zero adapter defaults remain unavailable. */
	usage?: { input: number; output: number; cacheRead: number; cacheWrite: number };
	lore: LoreEntryDiagnostic[];
}
