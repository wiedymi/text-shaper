import { expect, test } from "bun:test";
import {
	GposLookupType,
	type SinglePosLookup,
	type ValueRecord,
} from "../../src/font/tables/gpos.ts";
import {
	BufferFlags,
	Direction,
	Font,
	GlyphBuffer,
	GlyphClass,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";
import { ClassDef } from "../../src/layout/structures/class-def.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { LookupFlag } from "../../src/layout/structures/layout-common.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";
import { createShapePlan } from "../../src/shaper/shape-plan.ts";
import { verticalFeatures } from "../../src/shaper/vertical.ts";

// The grave is an attachment target in GPOS. GDEF can independently
// classify it as a spacing base, as in Noto Serif Myanmar.
function markFont(
	cls: number,
	flag: number,
	ligature = false,
	direction = Direction.LTR,
) {
	const font = {
		glyphId: (cp: number) => (cp === 102 ? 1 : cp === 0x301 ? 2 : 3),
		advanceWidth: (id: number) => [0, 500, 0, 171][id],
		ascender: 800,
		descender: -200,
		getGlyphBounds: () => null,
		gdef: {
			glyphClassDef: ClassDef.format1(
				1,
				Uint16Array.of(ligature ? 2 : 1, 3, cls),
			),
			markAttachClassDef: ClassDef.format1(2, Uint16Array.of(1, 0)),
		},
	} as unknown as Font;
	const plan = createShapePlan(
		font,
		"latn",
		null,
		direction === Direction.RTL ? "rtl" : "ltr",
		direction === Direction.TTB || direction === Direction.BTT
			? verticalFeatures("latn")
			: [],
	);
	const coverage = (...ids: number[]) =>
		Coverage.format1(Uint16Array.from(ids));
	const markCoverage = coverage(2, 3);
	const digest = new SetDigest();
	digest.addCoverage(markCoverage);
	const record = {
		markClass: 0,
		markAnchor: { xCoordinate: 0, yCoordinate: 0 },
	};
	const common = {
		markCoverage,
		markClassCount: 1,
		markArray: { markRecords: [record, record] },
	};
	const anchor = { xCoordinate: 200, yCoordinate: 500 };
	plan.gposLookups = [
		{
			index: 0,
			lookup: ligature
				? {
						type: GposLookupType.MarkToLigature,
						flag,
						digest,
						subtables: [
							{
								...common,
								ligatureCoverage: coverage(1),
								ligatureArray: [
									{ componentRecords: [{ ligatureAnchors: [anchor] }] },
								],
							},
						],
					}
				: {
						type: GposLookupType.MarkToBase,
						flag,
						digest,
						subtables: [
							{
								...common,
								baseCoverage: coverage(1),
								baseArray: [{ baseAnchors: [anchor] }],
							},
						],
					},
		},
		{
			index: 1,
			lookup: {
				type: GposLookupType.MarkToMark,
				digest,
				flag: 0,
				subtables: [
					{
						mark1Coverage: coverage(3),
						mark2Coverage: coverage(2),
						markClassCount: 1,
						mark1Array: { markRecords: [record] },
						mark2Array: [
							{ mark2Anchors: [{ xCoordinate: 10, yCoordinate: 200 }] },
						],
					},
				],
			},
		},
	];
	return { font, plan };
}

function adjustment(id: number, value: ValueRecord) {
	const coverage = Coverage.format1(Uint16Array.of(id));
	const digest = new SetDigest();
	digest.addCoverage(coverage);
	const lookup: SinglePosLookup = {
		type: GposLookupType.Single,
		digest,
		flag: 0,
		subtables: [{ format: 1, coverage, valueFormat: 15, value }],
	};
	return { index: 2, lookup };
}

for (const ligature of [false, true]) {
	test(`RTL anchors include a spacing accent's own width, ligature=${ligature}`, () => {
		const { font } = markFont(0, 0, ligature, Direction.RTL);
		const out = new GlyphBuffer();
		for (const text of ["f\u0300", "f\u0301\u0300", "f\u0300"]) {
			const input = new UnicodeBuffer().addStr(text);
			shapeInto(font, input, out, { direction: "rtl" });
			const accent = out.positions[0]!;
			expect(accent.xAdvance).toBe(171);
			// After reversal the pen moves 171 units before reaching f.
			expect(accent.xOffset - accent.xAdvance).toBe(
				text.length === 2 ? 200 : 210,
			);
			expect(out.getTotalAdvance().x).toBe(671);
		}
	});
}

for (const ligature of [false, true]) {
	for (const direction of [Direction.TTB, Direction.BTT]) {
		test(`a vertical mark follows later Y adjustment in ${Direction[direction]}, ligature=${ligature}`, () => {
			const { font, plan } = markFont(GlyphClass.Mark, 0, ligature, direction);
			plan.gposLookups.push(
				adjustment(1, { xPlacement: 25, yPlacement: 25, yAdvance: 45 }),
			);
			const input = new UnicodeBuffer()
				.addStr("f\u0300")
				.setDirection(direction);
			const result = shape(font, input);
			const mark = result.positions[1]!;
			// Y follows the final advance and offset. X uses the offset
			// at attachment time, before this lookup moved the parent.
			expect([mark.xOffset, mark.yOffset]).toEqual([-50, 1070]);
			plan.gposLookups.unshift(plan.gposLookups.pop()!);
			shapeInto(font, input, result);
			expect(result.positions[1]).toMatchObject({
				xOffset: -25,
				yOffset: 1070,
			});
		});
	}
}

for (const direction of [
	Direction.LTR,
	Direction.RTL,
	Direction.TTB,
	Direction.BTT,
]) {
	test(`GPOS cannot move the pen through a hidden soft hyphen in ${Direction[direction]}`, () => {
		const { font, plan } = markFont(0, 0, false, direction);
		plan.gposLookups.push(
			adjustment(3, {
				xPlacement: 25,
				yPlacement: 25,
				xAdvance: 45,
				yAdvance: 45,
			}),
		);
		const out = new GlyphBuffer();
		const vertical = direction === Direction.TTB || direction === Direction.BTT;
		const input = new UnicodeBuffer()
			.addStr("f\u00adf")
			.setDirection(direction);
		for (const flags of [
			BufferFlags.PreserveDefaultIgnorables,
			BufferFlags.Default,
			BufferFlags.RemoveDefaultIgnorables,
		]) {
			shapeInto(font, input.setFlags(flags), out);
			const preserve = flags === BufferFlags.PreserveDefaultIgnorables;
			expect(out.getTotalAdvance()).toEqual(
				vertical
					? { x: 0, y: preserve ? -3045 : -2000 }
					: { x: preserve ? 1216 : 1000, y: 0 },
			);
			if (flags === BufferFlags.Default) {
				const control = out.positions[1]!;
				expect(vertical ? control.yOffset : control.xOffset).toBe(0);
			}
			if (direction === Direction.TTB) {
				const accented = new UnicodeBuffer()
					.addStr("f\u00ad\u0301")
					.setFlags(flags)
					.setDirection(direction);
				shapeInto(font, accented, out);
				expect(out.positions.at(-1)!.yOffset).toBe(preserve ? 2045 : 1000);
			}
		}
	});

	test(`GPOS cannot add an advance to a nonspacing Latin accent in ${Direction[direction]}`, () => {
		const { font, plan } = markFont(GlyphClass.Mark, 0, false, direction);
		plan.gposLookups.push(adjustment(2, { xAdvance: 45, yAdvance: 45 }));
		const input = new UnicodeBuffer()
			.addStr("f\u0301\u0300")
			.setDirection(direction);
		const result = shape(font, input);
		const accent = result.positions[1]!;
		expect([accent.xAdvance, accent.yAdvance]).toEqual([0, 0]);
		plan.gposLookups.unshift(plan.gposLookups.pop()!);
		const reused = new GlyphBuffer();
		shapeInto(font, input, reused);
		expect(reused.positions).toEqual(result.positions);
		const isolated = new UnicodeBuffer()
			.addStr("\u0301")
			.setScript("latn")
			.setDirection(direction);
		shapeInto(font, isolated, reused);
		expect(reused.getTotalAdvance()).toEqual({ x: 0, y: 0 });
	});
}

for (const ligature of [false, true]) {
	for (const [cls, flag, apply] of [
		[0, LookupFlag.IgnoreMarks, true],
		[0, 0x100, true],
		[GlyphClass.Base, 0, true],
		[GlyphClass.Base, LookupFlag.IgnoreBaseGlyphs, false],
		[GlyphClass.Ligature, LookupFlag.IgnoreBaseGlyphs, true],
		[GlyphClass.Ligature, LookupFlag.IgnoreLigatures, false],
	] as const) {
		test(`GPOS attaches class ${cls} with flag ${flag}, ligature=${ligature}`, () => {
			const { font } = markFont(cls, flag, ligature);
			const out = new GlyphBuffer();
			// A single glyph can be reached through two different characters.
			for (const text of ["f\u0300", "fa", "f\u0300"]) {
				const input = new UnicodeBuffer().addStr(text);
				shapeInto(font, input, out);
				expect(out.glyphIds()).toEqual([1, 3]);
				expect(out.positions[1]).toEqual({
					xOffset: apply ? -300 : 0,
					yOffset: apply ? 500 : 0,
					xAdvance: 171,
					yAdvance: 0,
				});
				expect(shape(font, input).positions).toEqual(out.positions);
			}
		});
	}
}

for (const [cls, flag, x, y] of [
	[0, 0, -290, 700],
	[0, LookupFlag.IgnoreMarks, -290, 700],
	[GlyphClass.Base, 0x100, -290, 700],
	[GlyphClass.Base, LookupFlag.IgnoreBaseGlyphs, -300, 500],
] as const) {
	test(`GPOS stacks a class ${cls} accent with flag ${flag}`, () => {
		const { font, plan } = markFont(cls, 0);
		plan.gposLookups[1]!.lookup.flag = flag;
		const input = new UnicodeBuffer().addStr("f\u0301\u0300");
		const output = shape(font, input);
		expect(output.positions[2]).toEqual({
			xOffset: x,
			yOffset: y,
			xAdvance: 171,
			yAdvance: 0,
		});
	});
}

for (const [path, text, expected] of [
	["NotoSerifMyanmar.ttc", "\u1000\u1068", "[42=0+1029|477=0@-547,0+472]"],
	[
		"Supplemental/Myanmar MN.ttc",
		"\u1000\u1039\u1000",
		"[114=0+2130|232=0@-213,0+0]",
	],
] as const) {
	const file = `/System/Library/Fonts/${path}`;
	test.skipIf(!(await Bun.file(file).exists()))(
		`${path} places a sign with GDEF base class`,
		async () => {
			const font = await Font.fromFile(file);
			const output = shape(font, new UnicodeBuffer().addStr(text));
			expect(output.serialize()).toBe(expected);
		},
	);
}

for (const direction of [Direction.LTR, Direction.RTL]) {
	test(`a Khmer mark accounts for an earlier mark's later advance in ${Direction[direction]}`, () => {
		const font = {
			glyphId: (cp: number) => [0x1780, 0x17c9, 0x17cc].indexOf(cp) + 1,
			advanceWidth: (id: number) => (id === 1 ? 500 : 0),
			gdef: {
				glyphClassDef: ClassDef.format1(1, Uint16Array.of(1, 3, 3)),
			},
		} as unknown as Font;
		const dir = direction === Direction.RTL ? "rtl" : "ltr";
		const plan = createShapePlan(font, "khmr", null, dir);
		const markCoverage = Coverage.format1(Uint16Array.of(2, 3));
		const digest = new SetDigest();
		digest.addCoverage(markCoverage);
		const record = {
			markClass: 0,
			markAnchor: { xCoordinate: 0, yCoordinate: 0 },
		};
		plan.gposLookups = [
			{
				index: 0,
				lookup: {
					type: GposLookupType.MarkToBase,
					flag: 0,
					digest,
					subtables: [
						{
							markCoverage,
							markClassCount: 1,
							markArray: { markRecords: [record, record] },
							baseCoverage: Coverage.format1(Uint16Array.of(1)),
							baseArray: [
								{ baseAnchors: [{ xCoordinate: 200, yCoordinate: 0 }] },
							],
						},
					],
				},
			},
		];
		const text = new UnicodeBuffer()
			.addStr("\u1780\u17c9\u17cc")
			.setDirection(direction);
		const result = new GlyphBuffer();
		for (const advance of [0, 100, -30, 0]) {
			plan.gposLookups[1] = adjustment(2, { xAdvance: advance });
			shapeInto(font, text, result);
			expect(result.getTotalAdvance().x).toBe(500 + advance);
			const positions =
				direction === Direction.RTL
					? [...result.positions].reverse()
					: result.positions;
			expect(positions.map((p) => p.xOffset)).toEqual(
				direction === Direction.RTL
					? [0, 200 + advance, 200 + advance]
					: [0, -300, -300 - advance],
			);
		}
	});
}
