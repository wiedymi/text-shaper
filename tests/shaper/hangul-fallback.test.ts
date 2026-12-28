import { expect, test } from "bun:test";
import { GsubLookupType } from "../../src/font/tables/gsub.ts";
import {
	breakIntoLines,
	BufferFlags,
	ClusterLevel,
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";
import { feature } from "../../src/shaper/features.ts";
import { tag } from "../../src/types.ts";

function jamoFont() {
	const ids = new Map([
		[0x1100, 1],
		[0x1161, 2],
		[0x11a8, 3],
		[0xac00, 4],
		[0x1113, 1],
		[0x1176, 2],
		[0x11c3, 3],
		[0xa960, 1],
		[0xd7b0, 2],
		[0xd7cb, 3],
		[0x21, 5],
	]);
	const features = ["ljmo", "vjmo", "tjmo"];
	const script = {
		defaultLangSys: { requiredFeatureIndex: 0xffff, featureIndices: [0, 1, 2] },
		langSysRecords: [],
	};
	const font = {
		unitsPerEm: 1000,
		glyphId: (cp: number) => ids.get(cp) ?? 0,
		advanceWidth: (id: number) => id * 10,
		gsub: {
			scriptList: { scripts: [{ scriptTag: tag("hang"), script }] },
			featureList: {
				features: features.map((name, i) => ({
					featureTag: tag(name),
					feature: { lookupListIndices: [i] },
				})),
			},
			lookups: features.map((_, i) => {
				const coverage = Coverage.format1(Uint16Array.of(i + 1));
				const digest = new SetDigest();
				digest.addCoverage(coverage);
				return {
					type: GsubLookupType.Single,
					flag: 0,
					digest,
					subtables: [{ format: 1, coverage, deltaGlyphId: 10 }],
				};
			}),
		},
	} as unknown as Font;
	return { font, ids };
}

for (const [text, indices] of [
	["각", [0, 1, 2]],
	["각", [0, 0, 1]],
	["각", [0, 0, 0]],
	["가ᇃ", [0, 1, 2]],
	["ᄓᅶᆨ", [0, 1, 2]],
	["ꥠힰퟋ", [0, 1, 2]],
] as const) {
	test(`Hangul ${text} uses conjoining forms and keeps source indices`, () => {
		const { font } = jamoFont();
		const output = new GlyphBuffer();
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			const input = new UnicodeBuffer().addStr(text, 7).setClusterLevel(level);
			const result = shape(font, input);
			shapeInto(font, input, output, { script: "hang" });
			expect(result.glyphIds()).toEqual([11, 12, 13]);
			expect(result.clusters()).toEqual(
				level === ClusterLevel.MonotoneGraphemes
					? [7, 7, 7]
					: indices.map((i) => 7 + i),
			);
			expect(result.positions.map((p) => p.xAdvance)).toEqual([110, 120, 130]);
			expect(output.infos).toEqual(result.infos);
			expect(output.positions).toEqual(result.positions);
		}
	});
}

test("Hangul decomposes a missing syllable only with full component coverage", () => {
	const { font, ids } = jamoFont();
	const input = new UnicodeBuffer().addStr("각");
	ids.delete(0x11a8);
	expect(shape(font, input).glyphIds()).toEqual([0]);
	ids.set(0x11a8, 3);
	expect(shape(font, input).glyphIds()).toEqual([11, 12, 13]);
	ids.set(0xac01, 6);
	expect(shape(font, input).glyphIds()).toEqual([6]);
});

test("composition and decomposition can cancel each other's length changes", () => {
	const { font, ids } = jamoFont();
	ids.set(0xac01, 6);
	ids.delete(0xac00);
	const input = new UnicodeBuffer().addStr("각가가!");
	const output = shape(font, input);
	expect(output.glyphIds()).toEqual([6, 11, 12, 11, 12, 5]);
	expect(output.clusters()).toEqual([0, 3, 3, 4, 4, 5]);
});

for (const text of ["가", "각", "각", "ᄓᅶᇃ"]) {
	test(`a mark retains the entire Hangul syllable cluster after normalizing ${text}`, () => {
		const { font, ids } = jamoFont();
		ids.set(0xac01, 6);
		ids.set(0x20dd, 7);
		const input = new UnicodeBuffer().addStr(text + "\u20dd!", 7);
		const out = new GlyphBuffer();
		const end = 7 + text.length;
		shapeInto(font, input, out);
		expect(out.clusters()).toEqual(
			text === "ᄓᅶᇃ" ? [7, 7, 7, 7, end + 1] : [7, 7, end + 1],
		);
		expect(breakIntoLines(out, 80).breakPoints).toEqual([out.length - 1]);
		expect(shape(font, input).infos).toEqual(out.infos);
		for (const level of [
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			shapeInto(font, input.setClusterLevel(level), out);
			expect(out.clusters().slice(-2)).toEqual([end, end + 1]);
		}
	});
}

test("Hangul feature overrides affect complete syllables only", () => {
	const { font } = jamoFont();
	const input = new UnicodeBuffer().addStr("ᄀ!ᅡ!ᆨ!각");
	const output = new GlyphBuffer();
	for (const enabled of [true, false, true]) {
		shapeInto(font, input, output, {
			script: "hang",
			features: [feature("vjmo", enabled)],
		});
		expect(output.glyphIds()).toEqual([
			1,
			5,
			2,
			5,
			3,
			5,
			11,
			enabled ? 12 : 2,
			13,
		]);
	}
});

for (const [text, expected, indices] of [
	["가〮", [8, 4], [1, 0]],
	["각〯", [9, 11, 12, 13], [1, 0, 0, 0]],
	["가〮", [8, 4], [2, 0]],
	["ᄓᅶᇃ〯", [9, 11, 12, 13], [3, 0, 1, 2]],
] as const) {
	test(`a spacing tone precedes the entire Hangul syllable in ${text}`, () => {
		const { font, ids } = jamoFont();
		ids.set(0x302e, 8);
		ids.set(0x302f, 9);
		const out = new GlyphBuffer();
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			const input = new UnicodeBuffer()
				.addStr("!" + text, 6)
				.setClusterLevel(level);
			shapeInto(font, input, out);
			expect(out.glyphIds()).toEqual([5, ...expected]);
			expect(out.positions[1]!.xAdvance).toBe(expected[0] * 10);
			expect(out.positions[1]!.xOffset).toBe(0);
			const sources = indices.map((i) =>
				level === ClusterLevel.Characters ? 7 + i : 7,
			);
			expect(out.clusters()).toEqual([6, ...sources]);
			expect(shape(font, input).infos).toEqual(out.infos);
		}
	});
}

test("an overprinting Hangul tone keeps its position after a syllable", () => {
	const { font, ids } = jamoFont();
	ids.set(0x302e, 8);
	font.advanceWidth = (id) => (id === 8 ? 0 : 500);
	const input = new UnicodeBuffer()
		.addStr("가〮")
		.setClusterLevel(ClusterLevel.Characters);
	const out = shape(font, input);
	expect(out.serialize()).toBe("[4=0+500|8=1+0]");
});

test("a missing syllable cannot serve as the base for a Hangul tone", () => {
	const { font, ids } = jamoFont();
	ids.set(0x302e, 8);
	ids.set(0x25cc, 7);
	ids.delete(0x11a8);
	const input = new UnicodeBuffer().addStr("각〮");
	expect(shape(font, input).glyphIds()).toEqual([0, 8, 7]);
	ids.set(0x11a8, 3);
	expect(shape(font, input).glyphIds()).toEqual([8, 11, 12, 13]);
});

test("an orphan Hangul tone accepts one dotted circle when permitted and available", () => {
	const { font, ids } = jamoFont();
	ids.set(0x302f, 9);
	ids.set(0x25cc, 7);
	const input = new UnicodeBuffer().addStr("〯!〯", 5).setScript("hang");
	for (const flags of [BufferFlags.Default, BufferFlags.BeginningOfText]) {
		const out = shape(font, input.setFlags(flags));
		expect(out.glyphIds()).toEqual([9, 7, 5, 9, 7]);
		expect(out.clusters()).toEqual([5, 5, 6, 6, 6]);
	}
	input.setFlags(BufferFlags.DoNotInsertDottedCircle);
	expect(shape(font, input).glyphIds()).toEqual([9, 5, 9]);
	input.setFlags(BufferFlags.Default);
	font.advanceWidth = (id) => (id === 9 ? 0 : 500);
	expect(shape(font, input).glyphIds()).toEqual([7, 9, 5, 7, 9]);
	ids.delete(0x25cc);
	expect(shape(font, input).glyphIds()).toEqual([9, 5, 9]);
});

const arialUnicode = "/System/Library/Fonts/Supplemental/Arial Unicode.ttf";
test.skipIf(!(await Bun.file(arialUnicode).exists()))(
	"Arial Unicode keeps the advance of each Korean tone",
	async () => {
		const font = await Font.fromFile(arialUnicode);
		const input = new UnicodeBuffer().addStr("가〮각〯");
		expect(shape(font, input).serialize()).toBe(
			"[4633=0+2048|38325=0+2048|4634=2+2048|38326=2+2048]",
		);
	},
);

test("a missing LV glyph keeps the following Jamo in the normalized syllable", () => {
	const { font, ids } = jamoFont();
	ids.delete(0xac00);
	const out = new GlyphBuffer();
	const origin = 2 ** 32 + 7;
	const spellings = [
		["각", [0, 0, 0]],
		["각", [0, 1, 2]],
		["각", [0, 0, 1]],
		["가ᇃ", [0, 1, 2]],
		["가ᇃ", [0, 0, 1]],
	] as const;
	for (const level of [
		ClusterLevel.MonotoneGraphemes,
		ClusterLevel.MonotoneCharacters,
		ClusterLevel.Characters,
	]) {
		for (const enabled of [true, false]) {
			const features = [feature("tjmo", enabled)];
			const tail = enabled ? 13 : 3;
			for (const [text, sourceIndices] of spellings) {
				const input = new UnicodeBuffer()
					.addStr(text, origin)
					.addStr("!")
					.setClusterLevel(level);
				const fresh = shape(font, input, { features });
				shapeInto(font, input, out, { features, script: "hang" });
				expect(fresh.glyphIds()).toEqual([11, 12, tail, 5]);
				expect(fresh.clusters()).toEqual([
					...sourceIndices.map((i) =>
						level === ClusterLevel.MonotoneGraphemes ? origin : origin + i,
					),
					origin + text.length,
				]);
				expect(fresh.positions.map((p) => p.xAdvance)).toEqual([
					110,
					120,
					tail * 10,
					50,
				]);
				expect(out.infos).toEqual(fresh.infos);
				expect(out.positions).toEqual(fresh.positions);
				expect(input.clusters).toEqual(
					Array.from(text + "!", (_, i) => origin + i),
				);
			}
		}
	}
	ids.delete(0x1161);
	expect(shape(font, new UnicodeBuffer().addStr("각")).glyphIds()).toEqual([
		0, 3,
	]);
});

test("a spacing tone stays with a syllable from an unmapped LV and trailing Jamo", () => {
	const { font, ids } = jamoFont();
	ids.delete(0xac00);
	ids.set(0x302e, 8);
	ids.set(0x25cc, 7);
	const out = new GlyphBuffer();
	const origin = 2 ** 32 + 7;
	for (const level of [
		ClusterLevel.MonotoneGraphemes,
		ClusterLevel.MonotoneCharacters,
		ClusterLevel.Characters,
	]) {
		const input = new UnicodeBuffer()
			.addStr("각〮!", origin)
			.setClusterLevel(level);
		shapeInto(font, input, out);
		expect(out.glyphIds()).toEqual([8, 11, 12, 13, 5]);
		expect(out.clusters()).toEqual(
			(level === ClusterLevel.Characters
				? [2, 0, 0, 1, 3]
				: [0, 0, 0, 0, 3]
			).map((i) => origin + i),
		);
		expect(out.positions.map((p) => p.xAdvance)).toEqual([
			80, 110, 120, 130, 50,
		]);
		expect(out.infos).toEqual(shape(font, input).infos);
	}
});
