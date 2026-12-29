import { expect, test } from "bun:test";
import { GposLookupType } from "../../src/font/tables/gpos.ts";
import { GsubLookupType } from "../../src/font/tables/gsub.ts";
import {
	Font,
	GlyphBuffer,
	GlyphClass,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";
import {
	ClassDef,
	EMPTY_CLASS_DEF,
} from "../../src/layout/structures/class-def.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { LookupFlag } from "../../src/layout/structures/layout-common.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";
import { __testing } from "../../src/shaper/shaper.ts";
import { tag } from "../../src/types.ts";

// Compare with hb-shape --script=latn --no-glyph-names on these fonts
// with the optional glyph class table removed.
for (const [name, text, expected] of [
	["Inter", "q\u0323", "[849=0+1254|1775=0@-491,-417+0]"],
	["Inter", "q\u0301\u0301", "[849=0+1254|1770=0@-878,0+0|1770=0@-878,440+0]"],
	["Recursive", "q\u0301\u0301", "[389=0+600|513=0@-300,0+0|513=0@-424,228+0]"],
	["Recursive", "q\u0301V", "[389=0+590|513=0@-290,0+0|196=2+650]"],
]) {
	test(`${name} positions ${text} without a GDEF glyph class table`, async () => {
		const font = await Font.fromFile(`docs/public/fonts/${name}-Variable.ttf`);
		const output = new GlyphBuffer();
		const input = new UnicodeBuffer().addStr(text);
		const gdef = font.gdef!;
		gdef.glyphClassDef = EMPTY_CLASS_DEF;
		expect(shape(font, input).serialize()).toBe(expected);
		// Inter's stacking lookup explicitly requires a GDEF mark set.
		// Recursive can omit GDEF altogether.
		if (name === "Recursive")
			Object.defineProperty(font, "gdef", { value: null });
		shapeInto(font, input, output);
		expect(output.serialize()).toBe(expected);
	});
}

const noto = "reference/rustybuzz/benches/fonts/NotoSans-Regular.ttf";
test.skipIf(!(await Bun.file(noto).exists()))(
	"Noto Sans forms fi across a mark and uses its anchor without glyph classes",
	async () => {
		const font = await Font.fromFile(noto);
		font.gdef!.glyphClassDef = EMPTY_CLASS_DEF;
		const input = new UnicodeBuffer().addStr("f\u0301i");
		expect(shape(font, input).serialize()).toBe(
			"[1654=0+602|2665=0@-47,229+0]",
		);
	},
);

test("infer nonspacing marks per character only if the class table is absent", () => {
	const output = new GlyphBuffer();
	// Different code points can share a glyph ID. CGJ is a hidden control,
	// and the Devanagari vowel sign is a spacing mark.
	output.initFromCodepoints([0x41, 0x301, 0x34f, 0x93e], [0, 1, 2, 3], () => 7);
	const skipped = (font: Font) =>
		Array.from(
			__testing.precomputeSkipMarkers(font, output, LookupFlag.IgnoreMarks),
		);
	expect(skipped({ gdef: null } as Font)).toEqual([0, 1, 0, 0]);
	const classes = ClassDef.format1(7, Uint16Array.of(GlyphClass.Base));
	const font = { gdef: { glyphClassDef: classes } } as unknown as Font;
	expect(skipped(font)).toEqual([0, 0, 0, 0]);
});

function filteredLigatureFont(flag: number, position: boolean) {
	const scriptList = {
		scripts: [
			{
				scriptTag: tag("latn"),
				script: {
					defaultLangSys: { requiredFeatureIndex: 0xffff, featureIndices: [0] },
					langSysRecords: [],
				},
			},
		],
	};
	const features = (name: string, lookupListIndices: number[]) => ({
		features: [{ featureTag: tag(name), feature: { lookupListIndices } }],
	});
	const coverage = (id: number) => Coverage.format1(Uint16Array.of(id));
	const digest = (id: number) => {
		const set = new SetDigest();
		set.add(id);
		return set;
	};
	const ligature = {
		type: GsubLookupType.Ligature,
		flag: 0,
		digest: digest(113),
		subtables: [
			{
				coverage: coverage(113),
				ligatureSets: [
					{
						ligatures: [
							{ ligatureGlyph: 90, componentGlyphIds: [86] },
							{ ligatureGlyph: 90, componentGlyphIds: [0x301] },
						],
					},
				],
			},
		],
	};
	const single = {
		type: GsubLookupType.Single,
		flag,
		digest: digest(90),
		subtables: [{ format: 1, coverage: coverage(90), deltaGlyphId: -2 }],
	};
	const pair = {
		type: GposLookupType.Pair,
		flag,
		digest: digest(65),
		subtables: [
			{
				format: 1,
				coverage: coverage(65),
				valueFormat1: 4,
				valueFormat2: 0,
				pairSets: [
					{
						pairValueRecords: [
							{ secondGlyph: 66, value1: { xAdvance: -60 }, value2: {} },
						],
					},
				],
			},
		],
	};
	return {
		glyphId: (cp: number) => cp,
		advanceWidth: () => 500,
		gdef: null,
		gsub: {
			scriptList,
			featureList: features("calt", position ? [0] : [0, 1]),
			lookups: [ligature, single],
		},
		gpos: position
			? { scriptList, featureList: features("kern", [0]), lookups: [pair] }
			: null,
	} as unknown as Font;
}

for (const flag of [LookupFlag.IgnoreLigatures, LookupFlag.IgnoreBaseGlyphs]) {
	test(`without GDEF, flag ${flag} distinguishes a ligature from the same nominal glyph`, () => {
		const font = filteredLigatureFont(flag, false);
		const output = new GlyphBuffer();
		const skipLigature = flag === LookupFlag.IgnoreLigatures;
		// qV and q + acute both map to Z. Only qV combines two bases.
		for (const text of ["qVZ", "ZZ", "q\u0301Z", "qVZ"]) {
			shapeInto(font, new UnicodeBuffer().addStr(text), output);
			expect(output.glyphIds()).toEqual([
				(text === "qVZ") === skipLigature ? 90 : 88,
				skipLigature ? 88 : 90,
			]);
		}
	});
}

test("GPOS can kern across a GSUB ligature without GDEF", () => {
	const font = filteredLigatureFont(LookupFlag.IgnoreLigatures, true);
	const output = new GlyphBuffer();
	for (const text of ["AqVB", "AZB", "AqVB"]) {
		shapeInto(font, new UnicodeBuffer().addStr(text), output);
		expect(output.glyphIds()).toEqual([65, 90, 66]);
		expect(output.positions[0]!.xAdvance).toBe(text === "AZB" ? 500 : 440);
	}
});

test("unclassified accents can use GPOS anchors without losing their advances", async () => {
	const font = await Font.fromFile("docs/public/fonts/Inter-Variable.ttf");
	// Keep a nonempty class table, but omit the two accents as in a partial GDEF.
	font.gdef!.glyphClassDef = ClassDef.format1(
		font.glyphId(0x71),
		Uint16Array.of(GlyphClass.Base),
	);
	const output = new GlyphBuffer();
	for (const [text, expected] of [
		["q\u0323", "[849=0+1254|1775=0@-491,-417+495]"],
		["q\u0301", "[849=0+1254|1770=0@-878,0+0]"],
		["q\u0301\u0301", "[849=0+1254|1770=0@-878,0+0|1770=0+0]"],
	] as const) {
		const input = new UnicodeBuffer().addStr(text);
		expect(shape(font, input).serialize()).toBe(expected);
		shapeInto(font, input, output);
		expect(output.serialize()).toBe(expected);
	}
});

const oriya = "/System/Library/Fonts/Supplemental/Oriya Sangam MN.ttc";
test.skipIf(!(await Bun.file(oriya).exists()))(
	"Oriya Sangam places unclassified below-base vowels and conjuncts",
	async () => {
		const font = await Font.fromFile(oriya);
		for (const [text, offset] of [
			["କୁ", -464],
			["କୂ", -464],
			["ସ୍କ", -150],
		] as const) {
			const output = shape(font, new UnicodeBuffer().addStr(text));
			expect(output.positions[1]!.xOffset).toBe(offset);
		}
	},
);
