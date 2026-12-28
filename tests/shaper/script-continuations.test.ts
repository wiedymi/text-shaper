import { expect, test } from "bun:test";
import { GsubLookupType } from "../../src/font/tables/gsub.ts";
import {
	breakIntoLines,
	ClusterLevel,
	Direction,
	type Font,
	GlyphBuffer,
	shape,
	shapeInto,
	tag,
	UnicodeBuffer,
} from "../../src/index.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";

// Use nominal glyph IDs so font-specific substitutions cannot hide a
// missing composition or a detached source cluster.
const nominal = {
	glyphId: (cp: number) => cp,
	advanceWidth: () => 500,
	ascender: 800,
	descender: -200,
	unitsPerEm: 1000,
	getGlyphBounds: () => null,
};

test("Han-led text composes pinyin and kana when the mark glyph is absent", () => {
	const font = {
		...nominal,
		glyphId: (cp: number) => (cp === 0x300 || cp === 0x3099 ? 0 : cp),
	} as unknown as Font;
	const out = new GlyphBuffer();
	for (const [text, clusters] of [
		["汉hàn", [7, 8, 9, 11]],
		["私が!", [7, 8, 10]],
	] as const) {
		const input = new UnicodeBuffer().addStr(text.normalize("NFD"), 7);
		const expected = shape(font, new UnicodeBuffer().addStr(text));
		shapeInto(font, input, out);
		expect(out.glyphIds()).toEqual(expected.glyphIds());
		expect(out.positions).toEqual(expected.positions);
		expect(out.clusters()).toEqual([...clusters]);
	}
});

test("marks after a split Thai or Lao SARA AM stay on the same line", () => {
	const font = nominal as unknown as Font;
	for (const text of ["\u0e19\u0e33\u0e49", "\u0e81\u0eb3\u0ec8"]) {
		const input = new UnicodeBuffer().addStr(text, 7);
		const run = shape(font, input);
		expect(run.clusters()).toEqual([7, 7, 7, 7]);
		expect(breakIntoLines(run, 500).lines).toHaveLength(1);
		input.setClusterLevel(ClusterLevel.MonotoneCharacters);
		expect(shape(font, input).clusters()).toEqual([7, 8, 8, 9]);
	}
});

test("Mongolian positional ligatures can consume free variation selectors", () => {
	const letter = 0x1820;
	const selectors = [0x180b, 0x180c, 0x180d, 0x180f];
	const forms = ["isol", "init", "medi", "fina"];
	const digest = new SetDigest();
	digest.add(letter);
	const coverage = Coverage.format1(Uint16Array.of(letter));
	const font = {
		...nominal,
		gsub: {
			scriptList: {
				scripts: [
					{
						scriptTag: tag("mong"),
						script: {
							defaultLangSys: {
								requiredFeatureIndex: 0xffff,
								featureIndices: [0, 1, 2, 3],
							},
							langSysRecords: [],
						},
					},
				],
			},
			featureList: {
				features: forms.map((name, i) => ({
					featureTag: tag(name),
					feature: { lookupListIndices: [i] },
				})),
			},
			lookups: forms.map((_, i) => {
				// Include the vowel separator as a negative control.
				const ligatures = [...selectors, 0x180e].map((cp) => ({
					ligatureGlyph: i + 1,
					componentGlyphIds: [cp],
				}));
				return {
					type: GsubLookupType.Ligature,
					flag: 0,
					digest,
					subtables: [{ coverage, ligatureSets: [{ ligatures }] }],
				};
			}),
		},
	} as unknown as Font;
	const out = new GlyphBuffer();
	const separator = new UnicodeBuffer().addCodepoints([letter, 0x180e]);
	expect(shape(font, separator).glyphIds()).toEqual([letter, 0x20]);
	for (const direction of [Direction.LTR, Direction.TTB]) {
		for (const cp of selectors) {
			const pair = String.fromCodePoint(letter, cp);
			const input = new UnicodeBuffer().setDirection(direction).addStr(pair);
			expect(shape(font, input).glyphIds()).toEqual([1]);
			shapeInto(font, input.addStr(pair.repeat(2)), out);
			expect(out.glyphIds()).toEqual([2, 3, 4]);
			expect(out.clusters()).toEqual([0, 2, 4]);
		}
	}
});
