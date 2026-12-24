/** 比较地点名称，兼容 Unicode、大小写和空白写法差异。 */
export function samePlace(a: string, b: string): boolean {
	return normalizePlace(a) === normalizePlace(b);
}

function normalizePlace(value: string): string {
	return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}
