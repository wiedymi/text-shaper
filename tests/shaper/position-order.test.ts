import { expect, test } from "bun:test";
import {
	Direction,
	feature,
	Font,
	GlyphBuffer,
	GlyphClass,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";
import { Reader } from "../../src/font/binary/reader.ts";
import { GposLookupType } from "../../src/font/tables/gpos.ts";
import { parseAnchor } from "../../src/font/tables/gpos-mark.ts";
import { GsubLookupType } from "../../src/font/tables/gsub.ts";
import { ClassDef } from "../../src/layout/structures/class-def.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { LookupFlag } from "../../src/layout/structures/layout-common.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";
import { createShapePlan } from "../../src/shaper/shape-plan.ts";
import { __testing } from "../../src/shaper/shaper.ts";
import { verticalFeatures } from "../../src/shaper/vertical.ts";

const coverage = Coverage.format1(Uint16Array.of(1));
const digest = new SetDigest();
digest.addCoverage(coverage);
const font = {
	gdef: { glyphClassDef: ClassDef.format1(1, Uint16Array.of(1, 3)) },
} as unknown as Font;

for (const vertical of [false, true]) {
	test(`GPOS keeps the Korean tone's advance with GDEF mark class, vertical=${vertical}`, () => {
		const face = {
			...font,
			glyphId: (cp: number) => (cp === 0x302e ? 2 : 1),
			advanceWidth: (id: number) => (id === 2 ? 100 : 500),
			ascender: 800,
			descender: -200,
			getGlyphBounds: () => null,
		} as unknown as Font;
		const plan = createShapePlan(
			face,
			"hang",
			null,
			"ltr",
			vertical ? verticalFeatures("hang") : [],
		);
		plan.gposLookups = [
			{
				index: 0,
				lookup: {
					type: GposLookupType.Single,
					digest,
					flag: 0,
					subtables: [
						{ format: 1, coverage, valueFormat: 1, value: { xPlacement: 5 } },
					],
				},
			},
		];
		const input = new UnicodeBuffer()
			.addStr("가〮")
			.setDirection(vertical ? Direction.TTB : Direction.LTR);
		const result = shape(face, input);
		expect(result.glyphIds()).toEqual([2, 1]);
		expect(result.positions[1]!.xOffset).toBe(vertical ? -245 : 5);
		expect(result.positions[0]!.xAdvance).toBe(vertical ? 0 : 100);
		expect(result.positions[0]!.yAdvance).toBe(vertical ? -1000 : 0);
	});
}

function run(ids: number[]) {
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints(
		ids,
		ids.map((_, i) => i),
		(id) => id,
	);
	return buffer;
}
for (const format of [1, 2] as const) {
	for (const skip of [false, true]) {
		test(`pair format ${format} consumes its second record with skip=${skip}`, () => {
			const buffer = run(skip ? [1, 2, 1, 1, 1] : [1, 1, 1, 1]);
			const pair = { value1: { xAdvance: 10 }, value2: { xPlacement: 5 } };
			const common = { coverage, valueFormat1: 4, valueFormat2: 1 };
			__testing.applyPairPosLookup(
				font,
				buffer,
				{
					type: GposLookupType.Pair,
					digest,
					flag: skip ? LookupFlag.IgnoreMarks : 0,
					subtables: [
						format === 1
							? {
									format,
									...common,
									pairSets: [
										{ pairValueRecords: [{ secondGlyph: 1, ...pair }] },
									],
								}
							: {
									format,
									...common,
									classDef1: ClassDef.empty(),
									classDef2: ClassDef.empty(),
									class1Count: 1,
									class2Count: 1,
									class1Records: [{ class2Records: [pair] }],
								},
					],
				},
				skip,
			);
			expect(buffer.positions.map((p) => p.xAdvance)).toEqual(
				skip ? [10, 0, 0, 10, 0] : [10, 0, 10, 0],
			);
			expect(buffer.positions.map((p) => p.xOffset)).toEqual(
				skip ? [0, 0, 5, 0, 5] : [0, 5, 0, 5],
			);
		});
	}
}
for (const rtl of [false, true]) {
	test(`cursive attachment accumulates the offsets of a three-letter chain with RTL flag ${rtl}`, () => {
		const buffer = run([1, 1, 1]);
		for (const pos of buffer.positions) pos.xAdvance = 100;
		__testing.applyCursivePosLookup(
			font,
			buffer,
			{
				type: GposLookupType.Cursive,
				digest,
				flag: rtl ? LookupFlag.RightToLeft : 0,
				subtables: [
					{
						coverage,
						entryExitRecords: [
							{
								entryAnchor: { xCoordinate: 5, yCoordinate: 5 },
								exitAnchor: { xCoordinate: 80, yCoordinate: 20 },
							},
						],
					},
				],
			},
			false,
		);
		expect(buffer.positions.map((p) => p.yOffset)).toEqual(
			rtl ? [-30, -15, 0] : [0, 15, 30],
		);
		expect(buffer.positions.map((p) => p.xAdvance)).toEqual([80, 75, 95]);
		expect(buffer.positions.map((p) => p.xOffset)).toEqual([0, -5, -5]);
	});
}

test("vertical cursive attachment aligns the Newa vowel exit and consonant entry", async () => {
	const face = await Font.fromFile("tests/fixtures/NotoSansNewa-Regular.ttf");
	const input = new UnicodeBuffer().addStr("𑐎\u{11436}").setScript("newa");
	const options = { features: [feature("curs")] };
	const out = new GlyphBuffer();
	for (const direction of [Direction.TTB, Direction.BTT]) {
		input.setDirection(direction);
		shapeInto(face, input, out, options);
		expect(out.positions).toEqual(shape(face, input, options).positions);
		// The exit (585,622) and entry (375,622) meet at (480,-526).
		expect(out.serialize()).toBe(
			"[61=0@-105,-1148+0,-526|21=0@105,-622+0,-1027]",
		);
		expect(shape(face, input).positions.map((p) => p.yAdvance)).toEqual([
			-1432, -1432,
		]);
	}
});

for (const rtl of [false, true]) {
	test(`cursive attachment uses the run axis and both variation coordinates with RTL flag ${rtl}`, () => {
		const data = new DataView(new ArrayBuffer(22));
		[3, 82, 20, 10, 16, 0, 1, 0x8000, 0, 2, 0x8000].forEach((value, index) =>
			data.setUint16(index * 2, value),
		);
		const exitAnchor = parseAnchor(new Reader(data));
		const lookup = {
			type: GposLookupType.Cursive as const,
			digest,
			flag: rtl ? LookupFlag.RightToLeft : 0,
			subtables: [
				{
					coverage,
					entryExitRecords: [
						{ entryAnchor: { xCoordinate: 5, yCoordinate: 8 }, exitAnchor },
					],
				},
			],
		};
		for (const direction of [Direction.LTR, Direction.RTL, Direction.TTB]) {
			const buffer = run([1, 1, 1]);
			buffer.direction = direction;
			const vertical = direction === Direction.TTB;
			for (const pos of buffer.positions) {
				if (vertical) {
					pos.yAdvance = 100;
					pos.yOffset = -80;
				} else pos.xAdvance = 100;
			}
			__testing.applyCursivePosLookup(
				font,
				buffer,
				lookup,
				false,
				-1,
				(index) =>
					"deltaSetInnerIndex" in index && index.deltaSetInnerIndex === 1
						? -2
						: 3,
			);
			const cross = buffer.positions.map((p) =>
				vertical ? p.xOffset : p.yOffset,
			);
			const step = vertical ? 75 : 15;
			expect(cross).toEqual(rtl ? [-2 * step, -step, 0] : [0, step, 2 * step]);
			if (vertical) {
				expect(buffer.positions.map((p) => p.yAdvance)).toEqual([57, -15, 28]);
				expect(buffer.positions.map((p) => p.yOffset)).toEqual([-80, -8, -8]);
			} else {
				expect(buffer.positions.map((p) => p.xAdvance)).toEqual(
					direction === Direction.RTL ? [20, -75, 5] : [80, 75, 95],
				);
			}
		}
	});
}

for (const parent of [GlyphClass.Base, GlyphClass.Ligature]) {
	for (const direction of ["ltr", "rtl"] as const) {
		test(`a mark follows a later horizontal adjustment to its ${GlyphClass[parent]} in ${direction}`, () => {
			const face = {
				gdef: {
					glyphClassDef: ClassDef.format1(
						1,
						Uint16Array.of(parent, GlyphClass.Mark),
					),
				},
				glyphId: (cp: number) => (cp === 0x301 ? 2 : 1),
				advanceWidth: (id: number) => (id === 1 ? 615 : 0),
			} as unknown as Font;
			const plan = createShapePlan(face, "latn", null, direction);
			const markCoverage = Coverage.format1(Uint16Array.of(2));
			const marks = new SetDigest();
			marks.addCoverage(markCoverage);
			const anchor = { xCoordinate: 220, yCoordinate: 430 };
			const common = {
				markCoverage,
				markClassCount: 1,
				markArray: {
					markRecords: [
						{ markClass: 0, markAnchor: { xCoordinate: 20, yCoordinate: 30 } },
					],
				},
			};
			plan.gposLookups = [
				{
					index: 0,
					lookup:
						parent === GlyphClass.Base
							? {
									type: GposLookupType.MarkToBase,
									digest: marks,
									flag: 0,
									subtables: [
										{
											...common,
											baseCoverage: coverage,
											baseArray: [{ baseAnchors: [anchor] }],
										},
									],
								}
							: {
									type: GposLookupType.MarkToLigature,
									digest: marks,
									flag: 0,
									subtables: [
										{
											...common,
											ligatureCoverage: coverage,
											ligatureArray: [
												{ componentRecords: [{ ligatureAnchors: [anchor] }] },
											],
										},
									],
								},
				},
				{
					index: 1,
					lookup: {
						type: GposLookupType.Single,
						digest,
						flag: 0,
						subtables: [
							{
								format: 1,
								coverage,
								valueFormat: 5,
								value: { xPlacement: 40, xAdvance: 70 },
							},
						],
					},
				},
			];
			const input = new UnicodeBuffer().addStr("q\u0301");
			const result = shape(face, input, { direction });
			const reused = new GlyphBuffer();
			shapeInto(face, input, reused, { direction });
			expect(reused.positions).toEqual(result.positions);
			const mark = result.positions[direction === "ltr" ? 1 : 0]!;
			expect(mark.xOffset).toBe(direction === "ltr" ? -445 : 240);
			expect(mark.yOffset).toBe(400);
		});
	}
}

test("Recursive kerning moves the acute with q before V", async () => {
	const font = await Font.fromFile("docs/public/fonts/Recursive-Variable.ttf");
	const result = shape(font, new UnicodeBuffer().addStr("q\u0301V"));
	// hb-shape --script=latn --no-glyph-names
	expect(result.serialize()).toBe("[389=0+590|513=0@-290,0+0|196=2+650]");
});

const amiri = "reference/rustybuzz/benches/fonts/Amiri-Regular.ttf";
test.skipIf(!(await Bun.file(amiri).exists()))(
	"Amiri attaches the generated shadda and superscript alef to the second lam",
	async () => {
		const font = await Font.fromFile(amiri);
		const text = new UnicodeBuffer().addStr("والله");
		const out = shape(font, text, { direction: "rtl" });
		// hb-shape --script=arab --direction=rtl --no-glyph-names
		expect(out.glyphIds()).toEqual([
			1809, 461, 430, 6630, 1808, 1807, 388, 421,
		]);
		expect(
			out.positions.slice(1, 3).map((p) => [p.xOffset, p.yOffset]),
		).toEqual([
			[-267, -162],
			[-277, -440],
		]);
	},
);

for (const direction of ["ltr", "rtl"] as const) {
	test(`a mark can reach the first output of a multiple substitution in ${direction}`, () => {
		const font = {
			gdef: { glyphClassDef: ClassDef.format1(1, Uint16Array.of(1, 1, 3)) },
			glyphId: (cp: number) => cp - 0x40,
			advanceWidth: (id: number) => (id === 1 ? 500 : id === 2 ? 60 : 0),
		} as unknown as Font;
		const plan = createShapePlan(font, "latn", null, direction);
		const sequence = [1, 2, 3];
		plan.gsubLookups = [
			{
				index: 0,
				lookup: {
					type: GsubLookupType.Multiple,
					digest,
					flag: 0,
					subtables: [{ coverage, sequences: [sequence] }],
				},
			},
		];
		const marks = new SetDigest();
		marks.add(3);
		const subtable = {
			markCoverage: Coverage.format1(Uint16Array.of(3)),
			baseCoverage: coverage,
			markClassCount: 1,
			markArray: {
				markRecords: [
					{ markClass: 0, markAnchor: { xCoordinate: 0, yCoordinate: 0 } },
				],
			},
			baseArray: [200, 240].map((xCoordinate) => ({
				baseAnchors: [{ xCoordinate, yCoordinate: 100 }],
			})),
		};
		plan.gposLookups = [
			{
				index: 0,
				lookup: {
					type: GposLookupType.MarkToBase,
					digest: marks,
					flag: 0,
					subtables: [subtable],
				},
			},
		];
		const output = new GlyphBuffer();
		const markOffset = () => {
			shapeInto(font, new UnicodeBuffer().addStr("A"), output, { direction });
			return output.positions[direction === "ltr" ? output.length - 1 : 0]!
				.xOffset;
		};
		// The last piece wins if it has an anchor. An intervening mark
		// stops the search, as does an unrelated letter with the same cluster.
		expect(markOffset()).toBe(direction === "ltr" ? -360 : 260);
		subtable.baseCoverage = Coverage.format1(Uint16Array.of(1, 2));
		expect(markOffset()).toBe(direction === "ltr" ? 180 : 240);
		subtable.baseCoverage = coverage;
		sequence.splice(1, 0, 3);
		expect(markOffset()).toBe(0);
		plan.gsubLookups = [];
		const text = new UnicodeBuffer()
			.addCodepoint(65, 0)
			.addCodepoint(66, 0)
			.addCodepoint(67, 0);
		shapeInto(font, text, output, { direction });
		expect(output.positions[direction === "ltr" ? 2 : 0]!.xOffset).toBe(0);
	});
}

for (const nested of [false, true]) {
	test(`cursive attachment across hidden controls, nested=${nested}`, () => {
		const face = { glyphId: (cp: number) => cp } as unknown as Font;
		for (const cp of [0xad, 0x200b, 0x200d, 0x2060, 0xfeff]) {
			const buffer = run([1, cp, 1]);
			__testing.applyCursivePosLookup(
				face,
				buffer,
				{
					type: GposLookupType.Cursive,
					digest,
					flag: 0,
					subtables: [
						{
							coverage,
							entryExitRecords: [
								{
									entryAnchor: { xCoordinate: 10, yCoordinate: 60 },
									exitAnchor: { xCoordinate: 350, yCoordinate: 200 },
								},
							],
						},
					],
				},
				false,
				nested ? 2 : -1,
			);
			expect(buffer.positions[0]!.xAdvance).toBe(350);
			expect(buffer.positions[2]!.yOffset).toBe(140);
		}
	});
}

for (const direction of [Direction.LTR, Direction.RTL, Direction.TTB]) {
	test(`cursive attachment preserves a chain across lookups in ${Direction[direction]}`, () => {
		const font = {
			glyphId: (cp: number) =>
				cp === 0x301 ? 4 : cp >= 65 && cp <= 67 ? cp - 64 : 0,
			advanceWidth: () => 100,
			ascender: 80,
			descender: -20,
			getGlyphBounds: () => null,
		} as unknown as Font;
		const vertical = direction === Direction.TTB;
		const options = { features: [feature("curs")] };
		const plan = createShapePlan(
			font,
			"latn",
			null,
			direction === Direction.RTL ? "rtl" : "ltr",
			vertical ? verticalFeatures("latn", options.features) : options.features,
		);
		const makeLookup = (first: number, second: number, rtl: boolean) => {
			const coverage = Coverage.format1(Uint16Array.of(first, second));
			const digest = new SetDigest();
			digest.addCoverage(coverage);
			return {
				type: GposLookupType.Cursive as const,
				digest,
				flag: rtl ? LookupFlag.RightToLeft : 0,
				subtables: [
					{
						coverage,
						entryExitRecords: [
							{
								entryAnchor: null,
								exitAnchor: { xCoordinate: 80, yCoordinate: 20 },
							},
							{
								entryAnchor: { xCoordinate: 5, yCoordinate: 5 },
								exitAnchor: null,
							},
						],
					},
				],
			};
		};
		const text = new UnicodeBuffer()
			.addStr("ABC")
			.setDirection(direction)
			.setScript("latn");
		const result = new GlyphBuffer();
		const offset = vertical ? "xOffset" : "yOffset";
		const rise = vertical ? 75 : 15;
		const baseline = vertical ? -50 : 0;
		for (const rtl of [true, false]) {
			const ab = makeLookup(1, 2, rtl);
			const bc = makeLookup(2, 3, rtl);
			// Move the baseline end after both connections have formed.
			const root = rtl ? 3 : 1;
			const rootCoverage = Coverage.format1(Uint16Array.of(root));
			const rootDigest = new SetDigest();
			rootDigest.addCoverage(rootCoverage);
			for (const reverse of [false, true]) {
				const [first, second] = reverse ? [bc, ab] : [ab, bc];
				plan.gposLookups = [
					{ index: 0, lookup: first },
					{ index: 1, lookup: second },
					{
						index: 2,
						lookup: {
							type: GposLookupType.Single,
							digest: rootDigest,
							flag: 0,
							subtables: [
								{
									format: 1,
									coverage: rootCoverage,
									valueFormat: vertical ? 1 : 2,
									value: vertical ? { xPlacement: 7 } : { yPlacement: 7 },
								},
							],
						},
					},
				];
				const expected = [0, rise, 2 * rise].map(
					(value) => baseline + 7 + value - (rtl ? 2 * rise : 0),
				);
				if (direction === Direction.RTL) expected.reverse();
				shapeInto(font, text, result, options);
				expect(result.positions.map((p) => p[offset])).toEqual(expected);
				expect(shape(font, text, options).serialize()).toBe(result.serialize());
				// Attach an accent to the end furthest from the baseline.
				const markId = 4;
				const markCoverage = Coverage.format1(Uint16Array.of(markId));
				const markDigest = new SetDigest();
				markDigest.addCoverage(markCoverage);
				plan.gposLookups.push({
					index: 3,
					lookup: {
						type: GposLookupType.MarkToBase,
						digest: markDigest,
						flag: 0,
						subtables: [
							{
								markCoverage,
								baseCoverage: Coverage.format1(Uint16Array.of(rtl ? 1 : 3)),
								markClassCount: 1,
								markArray: {
									markRecords: [
										{
											markClass: 0,
											markAnchor: { xCoordinate: 0, yCoordinate: 0 },
										},
									],
								},
								baseArray: [
									{ baseAnchors: [{ xCoordinate: 32, yCoordinate: 45 }] },
								],
							},
						],
					},
				});
				for (const lookup of [ab, bc]) lookup.flag |= LookupFlag.IgnoreMarks;
				const marked = new UnicodeBuffer()
					.addStr(rtl ? "A\u0301BC" : "ABC\u0301")
					.setDirection(direction)
					.setScript("latn");
				shapeInto(font, marked, result, options);
				const base = result.infos.findIndex(
					(info) => info.glyphId === (rtl ? 1 : 3),
				);
				const mark = result.infos.findIndex((info) => info.glyphId === markId);
				expect(result.positions[mark]![offset]).toBe(
					result.positions[base]![offset] + (vertical ? 32 : 45),
				);
				for (const lookup of [ab, bc]) lookup.flag &= ~LookupFlag.IgnoreMarks;
			}
		}
	});
}

for (const [direction, expected] of [
	[
		Direction.LTR,
		[
			"[1=0+80|3=0@-5,15+0]",
			"[1=0+80|3=0@-50,40+0]",
			"[1=0@0,-15+80|3=0@-5,0+0]",
			"[1=0@0,10+80|3=0@-50,25+0]",
		],
	],
	[
		Direction.RTL,
		[
			"[3=0@30,15+0|1=0@-80,0+20]",
			"[3=0@-50,40+0|1=0@-80,0+20]",
			"[3=0@30,0+0|1=0@-80,-15+20]",
			"[3=0@-50,25+0|1=0@-80,10+20]",
		],
	],
	[
		Direction.TTB,
		[
			"[1=0@-50,-50+0,-30|3=0@25,-5+0]",
			"[1=0@-50,-50+0,-30|3=0@-20,20+0]",
			"[1=0@-75,-50+0,-30|3=0@0,-5+0]",
			"[1=0@-120,-50+0,-30|3=0@-45,20+0]",
		],
	],
] as const) {
	for (const flag of [0, LookupFlag.RightToLeft]) {
		for (const reverse of [false, true]) {
			test(`cursive and mark attachment share links in ${Direction[direction]}, flag=${flag}, reversed=${reverse}`, () => {
				const font = {
					glyphId: (cp: number) => (cp === 0x301 ? 3 : cp === 65 ? 1 : 0),
					advanceWidth: (id: number) => (id === 3 ? 0 : 100),
					ascender: 80,
					descender: -20,
					getGlyphBounds: () => null,
				} as unknown as Font;
				const plan = createShapePlan(
					font,
					"latn",
					null,
					direction === Direction.RTL ? "rtl" : "ltr",
					direction === Direction.TTB ? verticalFeatures("latn") : [],
				);
				const markCoverage = Coverage.format1(Uint16Array.of(3));
				const markDigest = new SetDigest();
				markDigest.addCoverage(markCoverage);
				const cursiveCoverage = Coverage.format1(Uint16Array.of(1, 3));
				const cursiveDigest = new SetDigest();
				cursiveDigest.addCoverage(cursiveCoverage);
				plan.gposLookups = [
					{
						index: 0,
						lookup: {
							type: GposLookupType.MarkToBase,
							flag: 0,
							digest: markDigest,
							subtables: [
								{
									markCoverage,
									baseCoverage: coverage,
									markClassCount: 1,
									markArray: {
										markRecords: [
											{
												markClass: 0,
												markAnchor: { xCoordinate: 0, yCoordinate: 0 },
											},
										],
									},
									baseArray: [
										{ baseAnchors: [{ xCoordinate: 30, yCoordinate: 40 }] },
									],
								},
							],
						},
					},
					{
						index: 1,
						lookup: {
							type: GposLookupType.Cursive,
							flag,
							digest: cursiveDigest,
							subtables: [
								{
									coverage: cursiveCoverage,
									entryExitRecords: [
										{
											entryAnchor: null,
											exitAnchor: { xCoordinate: 80, yCoordinate: 20 },
										},
										{
											entryAnchor: { xCoordinate: 5, yCoordinate: 5 },
											exitAnchor: null,
										},
									],
								},
							],
						},
					},
				];
				if (reverse) plan.gposLookups.reverse();
				const input = new UnicodeBuffer()
					.addStr("A\u0301")
					.setDirection(direction);
				const serialized = expected[flag * 2 + Number(reverse)];
				const out = shape(font, input);
				expect(out.serialize()).toBe(serialized!);
				shapeInto(font, new UnicodeBuffer().addStr("B"), out);
				shapeInto(font, input, out);
				expect(out.serialize()).toBe(serialized!);
			});
		}
	}
}
