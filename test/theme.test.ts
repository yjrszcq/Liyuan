import assert from "node:assert/strict";
import test from "node:test";
import { getActiveThemeId, applyThemeById } from "../web/src/themes.ts";
import { getTheme, initTheme, setTheme } from "../web/src/theme.ts";

test("themes follow system until a manual selection is persisted", () => {
	const values = new Map<string, string>();
	const storage = {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => values.set(key, value),
		removeItem: (key: string) => values.delete(key),
	};
	let prefersDark = false;
	const mediaListeners = new Set<(event: { matches: boolean }) => void>();
	const media = {
		get matches() { return prefersDark; },
		addEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => mediaListeners.add(listener),
	};
	const events: Event[] = [];
	const rootAttributes = new Map<string, string>();
	const root = {
		style: { removeProperty: () => undefined, setProperty: () => undefined },
		setAttribute: (key: string, value: string) => rootAttributes.set(key, value),
		getAttribute: (key: string) => rootAttributes.get(key) ?? null,
		removeAttribute: (key: string) => rootAttributes.delete(key),
	};
	const original = {
		localStorage: globalThis.localStorage,
		window: globalThis.window,
		document: globalThis.document,
	};
	Object.assign(globalThis, {
		localStorage: storage,
		window: {
			matchMedia: () => media,
			dispatchEvent: (event: Event) => { events.push(event); return true; },
		},
		document: {
			documentElement: root,
			querySelector: () => null,
			getElementById: () => null,
			createElement: () => ({ textContent: "", id: "", remove: () => undefined }),
			head: { appendChild: () => undefined },
		},
	});
	try {
		assert.equal(getActiveThemeId(), "zhusha");
		prefersDark = true;
		assert.equal(getActiveThemeId(), "xuanhei");
		prefersDark = false;
		assert.equal(initTheme(), "light");
		assert.equal(values.has("liyuan.themeId"), false);
		assert.equal(values.has("liyuan.theme"), false);
		assert.equal(mediaListeners.size, 1);

		prefersDark = true;
		for (const listener of mediaListeners) listener({ matches: true });
		assert.equal(getTheme(), "dark");
		assert.equal(values.has("liyuan.themeId"), false);
		assert.equal(values.has("liyuan.theme"), false);
		initTheme();
		assert.equal(mediaListeners.size, 1);

		setTheme("light");
		assert.equal(values.get("liyuan.theme"), "light");
		assert.equal(values.get("liyuan.themeId"), "zhusha");
		prefersDark = false;
		for (const listener of mediaListeners) listener({ matches: false });
		assert.equal(getTheme(), "light");

		values.clear();
		values.set("liyuan.theme", "dark");
		assert.equal(getActiveThemeId(), "xuanhei");
		values.set("liyuan.theme", "light");
		assert.equal(getActiveThemeId(), "zhusha");
		values.set("liyuan.themeId", "qinghua");
		assert.equal(getActiveThemeId(), "qinghua");
		values.set("liyuan.themeId", "invalid");
		values.delete("liyuan.theme");
		prefersDark = true;
		assert.equal(getActiveThemeId(), "xuanhei");
		applyThemeById("canglang", false);
		assert.equal(values.get("liyuan.themeId"), "invalid");
		assert.equal(values.has("liyuan.theme"), false);
	} finally {
		Object.assign(globalThis, original);
	}
});
