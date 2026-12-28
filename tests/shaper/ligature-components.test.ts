import { expect, test } from "bun:test";
import { GposLookupType } from "../../src/font/tables/gpos.ts";
import { GsubLookupType } from "../../src/font/tables/gsub.ts";
import {
	ClusterLevel,
	type Font,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";
import { ClassDef } from "../../src/layout/structures/class-def.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { LookupFlag } from "../../src/layout/structures/layout-common.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";
import { createShapePlan } from "../../src/shaper/shape-plan.ts";

// f, i, acute, ff, ffi, fi, grave, combined mark, fifi.
type Rule = readonly [number, readonly number[], number, number?];
function ligatureFont(rules: readonly Rule[]) {
	const ids = new Map([
		[102, 1],
		[105, 2],
		[0x301, 3],
		[0x300, 7],
	]);
	const classes = ClassDef.format1(
		1,
		Uint16Array.of(1, 1, 3, 2, 2, 2, 3, 3, 2),
	);
	const font = {
		glyphId: (cp: number) => ids.get(cp) ?? 0,
		advanceWidth: (id: number) => (classes.get(id) === 3 ? 0 : 500),
		gdef: { glyphClassDef: classes },
	} as unknown as Font;
	const plan = createShapePlan(font, "latn", null, "ltr");
	plan.gsubLookups = rules.map(
		(
			[first, components, ligatureGlyph, flag = LookupFlag.IgnoreMarks],
			index,
		) => {
			const digest = new SetDigest();
			digest.add(first);
			return {
				index,
				lookup: {
					type: GsubLookupType.Ligature,
					flag,
					digest,
					subtables: [
						{
							coverage: Coverage.format1(Uint16Array.of(first)),
							ligatureSets: [
								{
									ligatures: [
										{ ligatureGlyph, componentGlyphIds: [...components] },
									],
								},
							],
						},
					],
				},
			};
		},
	);
	const markCoverage = Coverage.format1(Uint16Array.of(3, 7, 8));
	const digest = new SetDigest();
	digest.addCoverage(markCoverage);
	plan.gposLookups = [
		{
			index: 0,
			lookup: {
				type: GposLookupType.MarkToLigature,
				flag: 0,
				digest,
				subtables: [
					{
						markCoverage,
						markClassCount: 1,
						markArray: {
							markRecords: [3, 7, 8].map(() => ({
								markClass: 0,
								markAnchor: { xCoordinate: 0, yCoordinate: 0 },
							})),
						},
						ligatureCoverage: Coverage.format1(Uint16Array.of(5, 9)),
						ligatureArray: [3, 4].map((length) => ({
							componentRecords: Array.from({ length }, (_, i) => ({
								ligatureAnchors: [
									{ xCoordinate: (i + 1) * 100, yCoordinate: 500 },
								],
							})),
						})),
					},
				],
			},
		},
	];
	return font;
}

for (const [name, rules, text, expected] of [
	[
		"(ff)i",
		[
			[1, [1], 4],
			[4, [2], 5],
		],
		"f́f̀í",
		[0, -400, -300, -200],
	],
	[
		"f(fi)",
		[
			[1, [2], 6],
			[1, [6], 5],
		],
		"f́f̀í",
		[0, -400, -300, -200],
	],
	[
		"(fi)(fi)",
		[
			[1, [2], 6],
			[6, [6], 9],
		],
		"f́ìf́ì",
		[0, -400, -300, -200, -100],
	],
] as const) {
	test(`nested ${name} preserves each mark's original anchor`, () => {
		const font = ligatureFont(rules);
		const out = new GlyphBuffer();
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			const input = new UnicodeBuffer().addStr(text).setClusterLevel(level);
			shapeInto(font, input, out);
			expect(out.positions.map((p) => p.xOffset)).toEqual([...expected]);
			expect(shape(font, input).positions).toEqual(out.positions);
		}
	});
}

for (const [text, expected] of [
	["f́f̀i", [5, 3, 7]],
	["ff́ì", [5, 3, 7]],
	["f́̀fi", [5, 8]],
] as const) {
	test(`mark ligatures respect component boundaries in ${text}`, () => {
		const input = new UnicodeBuffer().addStr(text);
		const ffi: Rule = [1, [1, 2], 5];
		const font = ligatureFont([ffi, [3, [7], 8, 0]]);
		expect(shape(font, input).glyphIds()).toEqual([...expected]);
		const skip = ligatureFont([ffi, [3, [7], 8, LookupFlag.IgnoreLigatures]]);
		expect(shape(skip, input).glyphIds()).toEqual([5, 8]);
	});
}

test("all components of a mark ligature must belong to the same letter", () => {
	const font = ligatureFont([
		[1, [1, 2], 5],
		[3, [7, 3], 8, 0],
	]);
	expect(shape(font, new UnicodeBuffer().addStr("f́̀f́i")).glyphIds()).toEqual([
		5, 3, 7, 3,
	]);
	expect(shape(font, new UnicodeBuffer().addStr("f́̀́fi")).glyphIds()).toEqual([
		5, 8,
	]);
});

for (const [cls, flag, skip] of [
	[0, LookupFlag.IgnoreLigatures, false],
	[1, LookupFlag.IgnoreLigatures, false],
	[1, LookupFlag.IgnoreBaseGlyphs, true],
	[2, LookupFlag.IgnoreLigatures, true],
] as const) {
	test(`a mark pair checks owner class ${cls} against flag ${flag}`, () => {
		const font = ligatureFont([
			[1, [1, 2], 5],
			[3, [7], 8, flag],
		]);
		font.gdef!.glyphClassDef = ClassDef.format1(
			1,
			Uint16Array.of(1, 1, 3, 2, cls, 2, 3, 3, 2),
		);
		const text = new UnicodeBuffer().addStr("f\u0301f\u0300i");
		expect(shape(font, text).glyphIds()).toEqual(skip ? [5, 8] : [5, 3, 7]);
	});
}

test("a free mark cannot consume a mark inside a different ligature", () => {
	const font = ligatureFont([
		[1, [2], 6],
		[3, [7], 8, LookupFlag.IgnoreLigatures],
	]);
	const text = new UnicodeBuffer().addStr("i\u0301f\u0300i");
	expect(shape(font, text).glyphIds()).toEqual([2, 3, 6, 7]);
});

test("equal component indices on separate ligatures still have separate owners", () => {
	const font = ligatureFont([
		[1, [1, 2], 5],
		[1, [2], 6],
		[3, [7], 8, LookupFlag.IgnoreLigatures],
	]);
	font.gdef!.glyphClassDef = ClassDef.format1(
		1,
		Uint16Array.of(1, 1, 3, 2, 1, 2, 3, 3, 2),
	);
	const text = new UnicodeBuffer().addStr("f\u0301fif\u0300i");
	expect(shape(font, text).glyphIds()).toEqual([5, 3, 6, 7]);
});

for (const recombine of [false, true]) {
	test(`a split mark retains its component, recombine=${recombine}`, () => {
		const font = ligatureFont([
			[1, [1, 2], 5],
			recombine ? [7, [8], 3, 0] : [8, [7], 3, 0],
		]);
		const plan = createShapePlan(font, "latn", null, "ltr");
		const digest = new SetDigest();
		digest.add(3);
		plan.gsubLookups.splice(1, 0, {
			index: 2,
			lookup: {
				type: GsubLookupType.Multiple,
				flag: 0,
				digest,
				subtables: [
					{
						coverage: Coverage.format1(Uint16Array.of(3)),
						sequences: [[7, 8]],
					},
				],
			},
		});
		const out = new GlyphBuffer();
		for (const [text, offsets] of [
			["f\u0301f\u0301i\u0301", [-400, -300, -200]],
			["ffi\u0301", [-200]],
			["ff\u0301i", [-300]],
		] as const) {
			const input = new UnicodeBuffer().addStr(text);
			shapeInto(font, input, out);
			expect(out.glyphIds()).toEqual([
				5,
				...offsets.flatMap(() => (recombine ? [3] : [7, 8])),
			]);
			expect(out.positions.map((p) => p.xOffset)).toEqual([
				0,
				...offsets.flatMap((x) => (recombine ? [x] : [x, x])),
			]);
			expect(shape(font, input).positions).toEqual(out.positions);
		}
	});
}

for (const cls of [0, 1]) {
	test(`the ligature coverage supplies anchors for a GDEF class ${cls} glyph`, () => {
		const font = ligatureFont([[1, [1, 2], 5]]);
		font.gdef!.glyphClassDef = ClassDef.format1(
			1,
			Uint16Array.of(1, 1, 3, 2, cls, 2, 3, 3, 2),
		);
		const out = new GlyphBuffer();
		for (const [text, expected] of [
			["f\u0301f\u0300i\u0301", [-400, -300, -200]],
			["f\u0301", [0]],
			["ffi\u0301", [-200]],
		] as const) {
			const input = new UnicodeBuffer().addStr(text);
			shapeInto(font, input, out);
			expect(out.positions.slice(1).map((p) => p.xOffset)).toEqual([
				...expected,
			]);
			expect(shape(font, input).positions).toEqual(out.positions);
		}
	});
}

test("a spacing accent outside GDEF keeps its width on a ligature", () => {
	const font = ligatureFont([[1, [1, 2], 5]]);
	font.gdef!.glyphClassDef = ClassDef.format1(
		1,
		Uint16Array.of(1, 1, 0, 2, 2, 2, 3, 3, 2),
	);
	font.advanceWidth = (id) => (id === 3 ? 171 : 500);
	const input = new UnicodeBuffer().addStr("ffi\u0301");
	expect(shape(font, input).serialize()).toBe("[5=0+500|3=0@-200,500+171]");
});

test("a ligature with fewer anchors uses the last available component", () => {
	// Two inputs, ff and i, carry three original letters into the final lookup.
	const font = ligatureFont([
		[1, [1], 4],
		[4, [2], 5],
	]);
	const plan = createShapePlan(font, "latn", null, "ltr");
	const lookup = plan.gposLookups[0]!.lookup;
	if (lookup.type !== GposLookupType.MarkToLigature)
		throw new Error("expected anchors");
	const records = lookup.subtables[0]!.ligatureArray[0]!.componentRecords;
	const input = new UnicodeBuffer().addStr("f\u0301f\u0300i\u0301");
	for (const [length, offsets] of [
		[3, [0, -400, -300, -200]],
		[2, [0, -400, -300, -300]],
		[1, [0, -400, -400, -400]],
		[0, [0, 0, 0, 0]],
	] as const) {
		records.length = length;
		expect(shape(font, input).positions.map((p) => p.xOffset)).toEqual([
			...offsets,
		]);
	}
});

for (const [inner, outer] of [
	[0, 2],
	[1, 2],
	[2, 0],
	[2, 1],
	[0, 0],
] as const) {
	test(`nested f(fi) shifts attached marks with GDEF classes ${inner} and ${outer}`, () => {
		const font = ligatureFont([
			[1, [2], 6],
			[1, [6], 5],
		]);
		font.gdef!.glyphClassDef = ClassDef.format1(
			1,
			Uint16Array.of(1, 1, 3, 2, outer, inner, 3, 3, 2),
		);
		const input = new UnicodeBuffer().addStr("f\u0301f\u0300i\u0301");
		const out = new GlyphBuffer();
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			input.setClusterLevel(level);
			shapeInto(font, input, out);
			expect(out.glyphIds()).toEqual([5, 3, 7, 3]);
			expect(out.positions.map((p) => p.xOffset)).toEqual([
				0, -400, -300, -200,
			]);
			expect(shape(font, input).positions).toEqual(out.positions);
		}
	});
}
