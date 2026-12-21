import { expect, test } from "bun:test";
import { CLUSTER_TEXTS } from "../bench/workloads.ts";
import { compareGlyphs, summarize } from "../bench/report.ts";
import {
	compareSpeed,
	comparisons,
} from "../docs/.vitepress/components/benchmark-data.ts";
import data from "../docs/.vitepress/data/benchmarks.json";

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

test("the faster engine has the longer bar and the lead is based on throughput", () => {
	const left = compareSpeed(4, 5);
	expect(left.winner).toBe("ours");
	expect(left.lead).toBe("25%");
	expect(left.rates).toEqual([250000, 200000]);
	expect(compareSpeed(5, 4).winner).toBe("theirs");
	expect(compareSpeed(5, 4).lead).toBe("25%");
	expect(compareSpeed(5, 5).winner).toBe("tie");
	expect(compareSpeed(1.00001, 1).lead).toBe("<0.1%");
	for (const invalid of [0, -1, Infinity, NaN]) {
		expect(() => compareSpeed(1, invalid)).toThrow();
	}
});

test("charts exclude incomplete rendering and unmatched segmentation", () => {
	for (const key of ["shaping", "firstUse"] as const) {
		expect(comparisons[key].map((row) => row.label)).toEqual(
			data[key]
				.filter(
					(row) => row.status === "match" && row.theirs && !row.missing.length,
				)
				.map((row) => row.name),
		);
	}
	expect(comparisons.segmentation.map((row) => row.label)).toEqual(
		data.segmentation
			.filter((row) => row.theirs && row.count === row.referenceCount)
			.map((row) => row.text),
	);
});
