import { expect, test } from "bun:test";
import { CLUSTER_TEXTS } from "../bench/workloads.ts";
import { compareGlyphs, summarize } from "../bench/report.ts";

test("a speed comparison requires complete, identical, non-missing glyphs", () => {
	const glyph = { g: 1, cl: 2, ax: 3, ay: 4, dx: 5, dy: 6 };
	expect(compareGlyphs([glyph], [glyph])).toBe("match");
	expect(compareGlyphs([glyph], [glyph, glyph])).toBe("count differs");
	for (const key of Object.keys(glyph)) {
		expect(compareGlyphs([glyph], [{ ...glyph, [key]: 10 }])).not.toBe("match");
	}
	const missing = { ...glyph, g: 0 };
	expect(compareGlyphs([missing], [missing])).toBe("missing glyph");
	expect(compareGlyphs([missing], [glyph])).toContain("ID");
	expect(compareGlyphs([missing], [{ ...missing, dx: 10 }])).toContain(
		"offset",
	);
	expect(() => compareGlyphs([], [])).toThrow();
});

test("latency percentiles use nearest ranks and reject missing measurements", () => {
	expect(summarize(Array.from({ length: 100 }, (_, i) => 100 - i))).toEqual({
		p50: 50,
		p95: 95,
		p99: 99,
	});
	for (const times of [[], [0], [-1], [NaN], [Infinity]]) {
		expect(() => summarize(times)).toThrow();
	}
});

test("grapheme inputs include joiners, a conjunct and combining marks", () => {
	expect(CLUSTER_TEXTS.emoji_zwj).toContain("\u200d");
	expect(CLUSTER_TEXTS.devanagari).toContain("\u094d");
	expect(CLUSTER_TEXTS.combining).toMatch(/\p{Mark}/u);
});
