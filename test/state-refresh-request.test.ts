import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { handleApiRequest, type RestHost } from "../server/rest.ts";

test("state refresh REST forwards the request id and accepts legacy requests", async () => {
	const cwd = mkdtempSync(join(tmpdir(), "liyuan-state-refresh-"));
	const received: Array<string | undefined> = [];
	const host = {
		cwd,
		isStreaming: () => false,
		refreshState: async (requestId?: string) => {
			received.push(requestId);
			return { kind: "skipped" };
		},
	} as unknown as RestHost;
	const server = createServer((req, res) => {
		void handleApiRequest(req, res, host);
	});
	try {
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const address = server.address();
		assert.ok(address && typeof address !== "string");
		const url = `http://127.0.0.1:${address.port}/api/state/refresh`;
		const response = await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ requestId: "refresh-123" }),
		});
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { kind: "skipped" });
		const legacyResponse = await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		});
		assert.equal(legacyResponse.status, 200);
		assert.deepEqual(await legacyResponse.json(), { kind: "skipped" });
		assert.deepEqual(received, ["refresh-123", undefined]);
	} finally {
		await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
		rmSync(cwd, { recursive: true, force: true });
	}
});
