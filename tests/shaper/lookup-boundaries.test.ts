import { expect, test } from "bun:test";
import { GlyphBuffer } from "../../src/buffer/glyph-buffer.ts";
import { UnicodeBuffer } from "../../src/buffer/unicode-buffer.ts";
import { Font } from "../../src/font/font.ts";
import { GposLookupType } from "../../src/font/tables/gpos.ts";
import { GsubLookupType } from "../../src/font/tables/gsub.ts";
import { ClassDef } from "../../src/layout/structures/class-def.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { LookupFlag } from "../../src/layout/structures/layout-common.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";
import type { ShapePlan } from "../../src/shaper/shape-plan.ts";
import { __testing, releaseBuffer, shape } from "../../src/shaper/shaper.ts";
import { ClusterLevel, Direction } from "../../src/types.ts";

test("reverse chaining walks backwards while lookahead stays in logical order", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansCoptic-Regular.ttf");
	const text = new UnicodeBuffer().addStr("ⲁ\u0305ⲁ\u0305Ϣ\u0305");
	// hb-shape --no-glyph-names --script=copt on the bundled font.
	expect(shape(font, text, { script: "copt" }).glyphIds()).toEqual([
		34, 199, 34, 199, 18, 198,
	]);
});

test("two releases cannot give the same buffer to two live results", () => {
	const font = {
		glyphId: (cp: number) => cp,
		advanceWidth: () => 1,
	} as unknown as Font;
	const result = shape(font, new UnicodeBuffer().addStr("A"));
	releaseBuffer(result);
	releaseBuffer(result);
	const first = shape(font, new UnicodeBuffer().addStr("B"));
	const second = shape(font, new UnicodeBuffer().addStr("C"));
	expect(first.glyphIds()).toEqual([66]);
	expect(second.glyphIds()).toEqual([67]);
	expect(first).not.toBe(second);
});

const font = {
	gdef: { glyphClassDef: { get: (id: number) => (id === 9 ? 3 : 1) } },
} as unknown as Font;
const digest = new SetDigest();
digest.add(1);
const coverage = Coverage.format1(Uint16Array.of(1));
const single = {
	flag: 0,
	digest,
	type: GsubLookupType.Single,
	subtables: [{ format: 1, coverage, deltaGlyphId: 1 }],
};
const position = {
	flag: 0,
	digest,
	type: GposLookupType.Single,
	subtables: [{ format: 1, coverage, valueFormat: 4, value: { xAdvance: 10 } }],
};
const plan = {
	gsubLookupMap: new Map([[0, { index: 0, lookup: single }]]),
	gposLookupMap: new Map([[0, { index: 0, lookup: position }]]),
} as unknown as ShapePlan;

function input(ids: number[]) {
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints(
		ids,
		ids.map((_, i) => i),
		(cp) => cp,
	);
	return buffer;
}

function context(
	format: number,
	chained: boolean,
	index = 0,
	classDef = ClassDef.empty(),
) {
	const lookupRecords = [{ sequenceIndex: index, lookupListIndex: 0 }];
	const simple = { inputSequence: [1], glyphCount: 2, lookupRecords };
	const classes = { inputClasses: [0], glyphCount: 2, lookupRecords };
	const subtables = [
		format === 1
			? chained
				? {
						format,
						coverage,
						chainRuleSets: [
							[{ ...simple, backtrackSequence: [], lookaheadSequence: [] }],
						],
					}
				: { format, coverage, ruleSets: [[simple]] }
			: format === 2
				? chained
					? {
							format,
							coverage,
							inputClassDef: classDef,
							backtrackClassDef: classDef,
							lookaheadClassDef: classDef,
							chainClassRuleSets: [
								[{ ...classes, backtrackClasses: [], lookaheadClasses: [] }],
							],
						}
					: { format, coverage, classDef, classRuleSets: [[classes]] }
				: chained
					? {
							format,
							inputCoverages: [coverage, coverage],
							backtrackCoverages: [],
							lookaheadCoverages: [],
							lookupRecords,
						}
					: { format, coverages: [coverage, coverage], lookupRecords },
	];
	return { flag: LookupFlag.IgnoreMarks, digest, subtables };
}

for (const chained of [false, true]) {
	for (const format of [1, 2, 3]) {
		const name = `${chained ? "chaining " : ""}context format ${format}`;
		test(`GSUB consumes the full ${name} including skipped marks`, () => {
			const buffer = input([1, 9, 1, 1, 1]);
			__testing.applyGsubLookup(
				font,
				buffer,
				{
					type: chained
						? GsubLookupType.ChainingContext
						: GsubLookupType.Context,
					...context(format, chained),
				} as Parameters<typeof __testing.applyGsubLookup>[2],
				plan,
			);
			expect(buffer.glyphIds()).toEqual([2, 9, 1, 2, 1]);
		});
		test(`GPOS consumes the full ${name} including skipped marks`, () => {
			const buffer = input([1, 9, 1, 1, 1]);
			__testing.applyGposLookup(
				font,
				buffer,
				{
					type: chained
						? GposLookupType.ChainingContext
						: GposLookupType.Context,
					...context(format, chained),
				} as Parameters<typeof __testing.applyGposLookup>[2],
				plan,
				undefined,
				new Int32Array(5),
				true,
			);
			expect(buffer.positions.map((p) => p.xAdvance)).toEqual([
				10, 0, 0, 10, 0,
			]);
		});
	}
}

// A control can be skipped only if it was not an explicit input.
const withControls = {
	...font,
	glyphId: (cp: number) => (cp >= 0xad ? 7 : cp),
} as Font;
function controlInput(cp: number) {
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints(
		[1, cp, 9, 1, 1],
		[0, 1, 2, 3, 4],
		withControls.glyphId,
	);
	return buffer;
}
for (const chained of [false, true]) {
	for (const format of [1, 2, 3]) {
		const name = `${chained ? "chaining " : ""}context format ${format}`;
		const rule = context(
			format,
			chained,
			1,
			ClassDef.format1(7, Uint16Array.of(1)),
		);
		test(`GSUB ${name} targets the matched glyph after an implicit control`, () => {
			for (const cp of [0xad, 0x200d, 0x200c]) {
				const buffer = controlInput(cp);
				__testing.applyGsubLookup(
					withControls,
					buffer,
					{
						type: chained
							? GsubLookupType.ChainingContext
							: GsubLookupType.Context,
						...rule,
					} as Parameters<typeof __testing.applyGsubLookup>[2],
					plan,
					undefined,
					0,
					true,
				);
				// A non-joiner blocks the first pair. The last two glyphs still match.
				expect(buffer.glyphIds()).toEqual(
					cp === 0x200c ? [1, 7, 9, 1, 2] : [1, 7, 9, 2, 1],
				);
			}
		});
		test(`GPOS ${name} targets the matched glyph after an implicit control`, () => {
			for (const cp of [0xad, 0x200d, 0x200c]) {
				const buffer = controlInput(cp);
				__testing.applyGposLookup(
					withControls,
					buffer,
					{
						type: chained
							? GposLookupType.ChainingContext
							: GposLookupType.Context,
						...rule,
					} as Parameters<typeof __testing.applyGposLookup>[2],
					plan,
					undefined,
					new Int32Array(5),
					true,
				);
				expect(buffer.positions.map((p) => p.xAdvance)).toEqual([
					0, 0, 0, 10, 0,
				]);
			}
		});
	}
}

test("an explicit control counts as an input after a different rule skips it", () => {
	const input = controlInput(0xad);
	const control = Coverage.format1(Uint16Array.of(7));
	const miss = Coverage.format1(Uint16Array.of(6));
	const subtable = (second: Coverage) => ({
		format: 3 as const,
		coverages: [coverage, second, coverage],
		lookupRecords: [{ sequenceIndex: 2, lookupListIndex: 0 }],
	});
	__testing.applyGsubLookup(
		withControls,
		input,
		{
			type: GsubLookupType.Context,
			flag: LookupFlag.IgnoreMarks,
			digest,
			subtables: [subtable(miss), subtable(control)],
		},
		plan,
	);
	expect(input.glyphIds()).toEqual([1, 7, 9, 2, 1]);
});

test("a GSUB record cannot target a glyph beyond the matched input", () => {
	const buffer = input([1, 1, 1]);
	__testing.applyGsubLookup(
		font,
		buffer,
		{
			type: GsubLookupType.ChainingContext,
			...context(3, true, 2),
		} as Parameters<typeof __testing.applyGsubLookup>[2],
		plan,
	);
	expect(buffer.glyphIds()).toEqual([1, 1, 1]);
});

test("a GPOS record cannot target a glyph beyond the matched input", () => {
	const buffer = input([1, 1, 1]);
	__testing.applyGposLookup(
		font,
		buffer,
		{
			type: GposLookupType.Context,
			...context(3, false, 2),
		} as Parameters<typeof __testing.applyGposLookup>[2],
		plan,
		undefined,
		new Int32Array(3),
		true,
	);
	expect(buffer.positions.map((p) => p.xAdvance)).toEqual([0, 0, 0]);
});

test("a nested alternate substitution affects only the targeted occurrence", () => {
	const buffer = input([1, 1, 1]);
	const lookup = {
		type: GsubLookupType.Alternate,
		flag: 0,
		digest,
		subtables: [{ coverage, alternateSets: [[5, 6]] }],
	};
	__testing.applyNestedLookups(
		font,
		buffer,
		0,
		[{ sequenceIndex: 1, lookupListIndex: 0 }],
		{
			gsubLookupMap: new Map([[0, { index: 0, lookup }]]),
		} as unknown as ShapePlan,
	);
	expect(buffer.glyphIds()).toEqual([1, 5, 1]);
});

test("a nested contextual substitution runs only at its designated input", () => {
	const buffer = input([1, 1, 1]);
	const nested = { type: GsubLookupType.Context, ...context(3, false) };
	const lookups = new Map(plan.gsubLookupMap);
	lookups.set(1, { index: 1, lookup: nested } as unknown as ReturnType<
		typeof lookups.get
	> &
		object);
	__testing.applyNestedLookups(
		font,
		buffer,
		0,
		[{ sequenceIndex: 1, lookupListIndex: 1 }],
		{ ...plan, gsubLookupMap: lookups },
	);
	expect(buffer.glyphIds()).toEqual([1, 2, 1]);
});

test("a nested chaining substitution runs only at its designated input", () => {
	const buffer = input([1, 1, 1]);
	const nested = { type: GsubLookupType.ChainingContext, ...context(3, true) };
	const lookups = new Map(plan.gsubLookupMap);
	lookups.set(1, { index: 1, lookup: nested } as unknown as ReturnType<
		typeof lookups.get
	> &
		object);
	__testing.applyNestedLookups(
		font,
		buffer,
		0,
		[{ sequenceIndex: 1, lookupListIndex: 1 }],
		{ ...plan, gsubLookupMap: lookups },
	);
	expect(buffer.glyphIds()).toEqual([1, 2, 1]);
});

test("a self-referencing GSUB context terminates without changing input", () => {
	const buffer = input([1, 1, 1]);
	const nested = { type: GsubLookupType.Context, ...context(3, false) };
	__testing.applyNestedLookups(
		font,
		buffer,
		0,
		[{ sequenceIndex: 0, lookupListIndex: 0 }],
		{
			gsubLookupMap: new Map([[0, { index: 0, lookup: nested }]]),
		} as unknown as ShapePlan,
	);
	expect(buffer.glyphIds()).toEqual([1, 1, 1]);
});

for (const [sequenceIndex, expected] of [
	[0, [2, 1, 1]],
	[1, [1, 2, 1]],
	[2, [1, 1, 1]],
] as const) {
	test(`nested GSUB record ${sequenceIndex} counts remaining input after deleting its first glyph`, () => {
		const buffer = input([1, 1, 1, 1]);
		const gsubLookupMap = new Map(plan.gsubLookupMap);
		gsubLookupMap.set(1, {
			index: 1,
			lookup: {
				type: GsubLookupType.Multiple,
				flag: 0,
				digest,
				subtables: [{ coverage, sequences: [[]] }],
			},
		});
		__testing.applyGsubLookup(
			font,
			buffer,
			{
				type: GsubLookupType.Context,
				flag: 0,
				digest,
				subtables: [
					{
						format: 3,
						coverages: [coverage, coverage, coverage],
						lookupRecords: [
							{ sequenceIndex: 0, lookupListIndex: 1 },
							{ sequenceIndex, lookupListIndex: 0 },
						],
					},
				],
			},
			{ ...plan, gsubLookupMap },
		);
		buffer.compact();
		expect(buffer.glyphIds()).toEqual([...expected]);
		expect(buffer.clusters()).toEqual([0, 2, 3]);
	});
}

for (const ligature of [false, true]) {
	test(`a nested ${ligature ? "ligature" : "chaining rule"} inherits its parent’s joiner policy`, () => {
		const nested = ligature
			? {
					type: GsubLookupType.Ligature,
					flag: 0,
					digest,
					subtables: [
						{
							format: 1,
							coverage,
							ligatureSets: [
								{ ligatures: [{ ligatureGlyph: 3, componentGlyphIds: [1] }] },
							],
						},
					],
				}
			: { type: GsubLookupType.ChainingContext, ...context(3, true, 1) };
		const lookups = new Map(plan.gsubLookupMap);
		lookups.set(1, { index: 1, lookup: nested } as unknown as NonNullable<
			ReturnType<typeof lookups.get>
		>);
		for (const [cp, automatic] of [
			[0x200c, true],
			[0x200d, false],
			[0x200d, true],
		] as const) {
			const buffer = new GlyphBuffer();
			buffer.initFromCodepoints([1, cp, 1], [0, 1, 2], withControls.glyphId);
			__testing.applyGsubLookup(
				withControls,
				buffer,
				{
					type: GsubLookupType.Context,
					flag: 0,
					digest,
					subtables: [
						{
							format: 3,
							coverages: [coverage],
							lookupRecords: [{ sequenceIndex: 0, lookupListIndex: 1 }],
						},
					],
				},
				{ ...plan, gsubLookupMap: lookups },
				undefined,
				0,
				automatic,
			);
			buffer.compact();
			const matches = automatic && cp === 0x200d;
			expect(buffer.glyphIds()).toEqual(
				matches ? (ligature ? [3, 7] : [1, 7, 2]) : [1, 7, 1],
			);
		}
	});
}

for (const format of [1, 2, 3] as const) {
	for (const side of ["backtrack", "input", "lookahead"] as const) {
		test(`chaining format ${format} ignores a consumed component in its ${side}`, () => {
			// First replace [1,3] by 1. A second record sees the two remaining
			// glyphs before the parent lookup has compacted the buffer.
			const buffer = input([1, 3, 1]);
			const gsubLookupMap = new Map(plan.gsubLookupMap);
			gsubLookupMap.set(1, {
				index: 1,
				lookup: {
					type: GsubLookupType.Ligature,
					flag: 0,
					digest,
					subtables: [
						{
							coverage,
							ligatureSets: [
								{ ligatures: [{ ligatureGlyph: 1, componentGlyphIds: [3] }] },
							],
						},
					],
				},
			});
			const def = ClassDef.format1(3, Uint16Array.of(1));
			const back = side === "backtrack";
			const within = side === "input";
			const ahead = side === "lookahead";
			const lookupRecords = [
				{ sequenceIndex: Number(within), lookupListIndex: 0 },
			];
			gsubLookupMap.set(2, {
				index: 2,
				lookup: {
					type: GsubLookupType.ChainingContext,
					flag: 0,
					digest,
					subtables: [
						format === 1
							? {
									format,
									coverage,
									chainRuleSets: [
										[
											{
												backtrackSequence: back ? [1] : [],
												inputSequence: within ? [1] : [],
												lookaheadSequence: ahead ? [1] : [],
												lookupRecords,
											},
										],
									],
								}
							: format === 2
								? {
										format,
										coverage,
										backtrackClassDef: def,
										inputClassDef: def,
										lookaheadClassDef: def,
										chainClassRuleSets: [
											[
												{
													backtrackClasses: back ? [0] : [],
													inputClasses: within ? [0] : [],
													lookaheadClasses: ahead ? [0] : [],
													lookupRecords,
												},
											],
										],
									}
								: {
										format,
										backtrackCoverages: back ? [coverage] : [],
										inputCoverages: within ? [coverage, coverage] : [coverage],
										lookaheadCoverages: ahead ? [coverage] : [],
										lookupRecords,
									},
					],
				},
			});
			__testing.applyNestedLookups(
				font,
				buffer,
				0,
				[
					{ sequenceIndex: 0, lookupListIndex: 1 },
					{ sequenceIndex: Number(back), lookupListIndex: 2 },
				],
				{ ...plan, gsubLookupMap },
			);
			buffer.compact();
			expect(buffer.glyphIds()).toEqual(ahead ? [2, 1] : [1, 2]);
			expect(buffer.clusters()).toEqual([0, 2]);
		});
	}
}

for (const index of [1, 2]) {
	test(`a change of glyph class keeps nested GSUB target ${index} in the original match`, () => {
		const buffer = input([1, 9, 1, 1]);
		const gsubLookupMap = new Map(plan.gsubLookupMap);
		gsubLookupMap.set(1, {
			index: 1,
			lookup: {
				type: GsubLookupType.Single,
				flag: 0,
				digest,
				subtables: [{ format: 1, coverage, deltaGlyphId: 8 }],
			},
		});
		const all = Coverage.format1(Uint16Array.of(1, 9));
		const both = new SetDigest();
		both.addCoverage(all);
		gsubLookupMap.set(2, {
			index: 2,
			lookup: {
				type: GsubLookupType.Single,
				flag: 0,
				digest: both,
				subtables: [{ format: 1, coverage: all, deltaGlyphId: 1 }],
			},
		});
		__testing.applyGsubLookup(
			font,
			buffer,
			{
				type: GsubLookupType.Context,
				flag: LookupFlag.IgnoreMarks,
				digest,
				subtables: [
					{
						format: 3,
						coverages: [coverage, coverage, coverage],
						lookupRecords: [
							{ sequenceIndex: 1, lookupListIndex: 1 },
							{ sequenceIndex: index, lookupListIndex: 2 },
						],
					},
				],
			},
			{ ...plan, gsubLookupMap },
		);
		// The original mark is skipped. The middle input became a mark
		// after matching, so it still occupies input position 1.
		expect(buffer.glyphIds()).toEqual(
			index === 1 ? [1, 9, 10, 1] : [1, 9, 9, 2],
		);
	});
}

for (const chained of [false, true]) {
	for (const format of [1, 2, 3]) {
		test(`${chained ? "chaining " : ""}context format ${format} respects IgnoreLigatures for attached marks`, () => {
			for (const [cls, flag, skip] of [
				[2, 0, false],
				[2, LookupFlag.IgnoreLigatures, true],
				[1, LookupFlag.IgnoreLigatures, false],
				[0, LookupFlag.IgnoreLigatures, false],
				[1, LookupFlag.IgnoreBaseGlyphs, true],
			] as const) {
				const face = {
					gdef: {
						glyphClassDef: ClassDef.format1(1, Uint16Array.of(3, 3, cls)),
					},
				} as unknown as Font;
				const buffer = input([3, 1, 1]);
				buffer.ligatureComponents = new Map([
					[buffer.infos[1]!, 0],
					[buffer.infos[2]!, 1],
				]);
				const rule = { ...context(format, chained), flag };
				__testing.applyGposLookup(
					face,
					buffer,
					{
						type: chained
							? GposLookupType.ChainingContext
							: GposLookupType.Context,
						...rule,
					} as Parameters<typeof __testing.applyGposLookup>[2],
					plan,
					undefined,
					new Int32Array(3),
					true,
				);
				__testing.applyGsubLookup(
					face,
					buffer,
					{
						type: chained
							? GsubLookupType.ChainingContext
							: GsubLookupType.Context,
						...rule,
					} as Parameters<typeof __testing.applyGsubLookup>[2],
					plan,
				);
				expect([buffer.positions[1]!.xAdvance, ...buffer.glyphIds()]).toEqual(
					skip ? [10, 3, 2, 1] : [0, 3, 1, 1],
				);
			}
		});
	}
}

for (const [ids, clusters, expected] of [
	[
		[1, 2, 9, 3],
		[7, 8, 8, 10],
		[7, 7, 10],
	],
	[
		[1, 1, 2, 9, 3],
		[7, 8, 9, 9, 11],
		[7, 7, 11],
	],
	[
		[2, 1, 1, 2, 9],
		[7, 8, 9, 10, 10],
		[7, 10, 10],
	],
	[
		[1, 2, 9, 1, 1, 2],
		[12, 10, 10, 9, 8, 7],
		[8, 8, 7],
	],
	[
		[2, 9, 1, 1],
		[9, 9, 8, 7],
		[7, 7],
	],
	[
		[2, 1, 9, 2],
		[10, 9, 9, 7],
		[10, 9, 7],
	],
] as const) {
	test(`deleting glyph 1 from ${ids} preserves whole source clusters`, () => {
		const buffer = new GlyphBuffer();
		for (const characters of [false, true]) {
			buffer.initFromCodepoints(ids, clusters, (cp) => cp);
			buffer.direction =
				clusters[0] > clusters.at(-1)! ? Direction.BTT : Direction.LTR;
			buffer.clusterLevel = characters
				? ClusterLevel.Characters
				: ClusterLevel.MonotoneGraphemes;
			__testing.applyMultipleSubstLookup(font, buffer, {
				type: GsubLookupType.Multiple,
				flag: 0,
				digest,
				subtables: [{ coverage, sequences: [[]] }],
			});
			buffer.compact();
			expect(buffer.clusters()).toEqual(
				characters ? clusters.filter((_, i) => ids[i] !== 1) : [...expected],
			);
		}
	});
}

test("a descending ligature merges both edge clusters and all skipped marks", () => {
	const buffer = new GlyphBuffer();
	const ids = [9, 1, 9, 1, 9, 2, 9];
	const clusters = [10, 10, 10, 9, 9, 7, 7];
	for (const level of [
		ClusterLevel.MonotoneGraphemes,
		ClusterLevel.MonotoneCharacters,
		ClusterLevel.Characters,
	]) {
		buffer.initFromCodepoints(ids, clusters, (cp) => cp);
		buffer.direction = Direction.BTT;
		buffer.clusterLevel = level;
		__testing.applyLigatureSubstLookup(font, buffer, {
			type: GsubLookupType.Ligature,
			flag: LookupFlag.IgnoreMarks,
			digest,
			subtables: [
				{
					coverage,
					ligatureSets: [
						{ ligatures: [{ ligatureGlyph: 3, componentGlyphIds: [1, 2] }] },
					],
				},
			],
		});
		buffer.compact();
		expect(buffer.glyphIds()).toEqual([9, 3, 9, 9, 9]);
		expect(buffer.clusters()).toEqual(
			level === ClusterLevel.Characters ? [10, 10, 10, 9, 7] : [7, 7, 7, 7, 7],
		);
	}
});
