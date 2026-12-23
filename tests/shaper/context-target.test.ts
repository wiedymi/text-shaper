import { expect, test } from "bun:test";
import {
	Direction,
	Font,
	GlyphBuffer,
	shape,
	UnicodeBuffer,
	tag,
} from "../../src/index.ts";
import { LookupFlag } from "../../src/layout/structures/layout-common.ts";
import { GsubLookupType } from "../../src/font/tables/gsub.ts";
import {
	preprocessKhmer,
	reorderKhmer,
} from "../../src/shaper/complex/khmer.ts";
import { GposLookupType } from "../../src/font/tables/gpos.ts";
import { ClassDef } from "../../src/layout/structures/class-def.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";
import { __testing } from "../../src/shaper/shaper.ts";
import {
	createShapePlan,
	type ShapePlan,
} from "../../src/shaper/shape-plan.ts";

test("a nested rule reads only its target and respects later map edits", () => {
	const seen: number[] = [];
	const lookup = {
		type: GsubLookupType.Single,
		flag: 0,
		digest: new SetDigest(),
		subtables: [
			{
				format: 1,
				coverage: Coverage.format1(Uint16Array.of(7)),
				deltaGlyphId: 1,
			},
		],
	};
	const lookups = [lookup, lookup];
	Object.defineProperty(lookups, 0, {
		get() {
			seen.push(0);
			return lookup;
		},
	});
	const font = {
		gdef: null,
		gpos: null,
		gsub: { scriptList: { scripts: [] }, lookups },
	} as unknown as Font;
	const plan = createShapePlan(font, "latn", null, "ltr");
	const apply = (index: number) => {
		const buffer = new GlyphBuffer();
		buffer.initFromCodepoints([7], [0], (cp) => cp);
		__testing.applyNestedLookups(
			font,
			buffer,
			0,
			[{ sequenceIndex: 0, lookupListIndex: index }],
			plan,
		);
		return buffer.infos[0]!.glyphId;
	};
	expect(apply(1)).toBe(8);
	expect(apply(20)).toBe(7);
	expect(seen).toEqual([]);
	plan.gsubLookupMap.delete(1);
	expect(seen).toEqual([0]);
	expect(apply(1)).toBe(7);
});

test("a nested position adjustment affects only the matched occurrence", () => {
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints([1, 2, 2, 2], [0, 1, 2, 3], (cp) => cp);
	const digest = new SetDigest();
	digest.add(2);
	const lookup = {
		type: GposLookupType.Single,
		flag: 0,
		digest,
		subtables: [
			{
				format: 1,
				coverage: Coverage.format1(Uint16Array.of(2)),
				valueFormat: 4,
				value: { xAdvance: 25 },
			},
		],
	};
	const plan = {
		gposLookupMap: new Map([[0, { index: 0, lookup }]]),
	} as unknown as ShapePlan;
	__testing.applyNestedPosLookups(
		{ gdef: null } as Font,
		buffer,
		1,
		[{ sequenceIndex: 1, lookupListIndex: 0 }],
		plan,
		new Map(),
		new Int16Array(4),
		false,
	);
	expect(buffer.positions.map((p) => p.xAdvance)).toEqual([0, 0, 25, 0]);

	// Sequence indices exclude marks skipped by the parent rule.
	buffer.infos[1].glyphId = 3;
	const font = {
		gdef: { glyphClassDef: { get: (id: number) => (id === 3 ? 3 : 1) } },
	} as unknown as Font;
	__testing.applyNestedPosLookups(
		font,
		buffer,
		0,
		[{ sequenceIndex: 1, lookupListIndex: 0 }],
		plan,
		new Map(),
		new Int16Array(4),
		true,
		LookupFlag.IgnoreMarks,
	);
	expect(buffer.positions.map((p) => p.xAdvance)).toEqual([0, 0, 50, 0]);
});

test("Arabic joining forms respect buffer direction and per-letter masks", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoNaskhArabic[wght].ttf");
	const text = new UnicodeBuffer()
		.addStr("ببب")
		.setScript("Arab")
		.setDirection(Direction.RTL);
	// hb-shape on the bundled font, including the three combining dots.
	const out = shape(font, text);
	expect(out.infos.map((g) => g.glyphId)).toEqual([321, 15, 321, 16, 321, 19]);
	expect(out.infos.map((g) => g.cluster)).toEqual([2, 2, 1, 1, 0, 0]);
	expect(out.positions.map((p) => p.xAdvance)).toEqual([
		0, 817, 0, 292, 0, 275,
	]);
	const inferred = new UnicodeBuffer()
		.addStr("ببب")
		.setDirection(Direction.RTL);
	expect(shape(font, inferred).infos.map((g) => g.glyphId)).toEqual(
		out.infos.map((g) => g.glyphId),
	);
	expect(shape(font, text, { direction: "ltr" }).direction).toBe(Direction.LTR);
});

test("Khmer split vowels keep the original input and cluster", () => {
	for (const cp of [0x17be, 0x17bf, 0x17c0, 0x17c4, 0x17c5]) {
		const buffer = new UnicodeBuffer().addStr(String.fromCodePoint(0x1780, cp));
		const input = preprocessKhmer(buffer);
		expect(input.codepoints).toEqual([0x1780, 0x17c1, cp]);
		expect(buffer.codepoints).toEqual([0x1780, cp]);
		const out = new GlyphBuffer();
		out.initFromCodepoints(input.codepoints, input.clusters, (c) => c);
		reorderKhmer(out.infos);
		expect(out.infos.map((i) => i.codepoint)).toEqual([0x17c1, 0x1780, cp]);
		expect(out.infos.map((i) => i.cluster)).toEqual([0, 0, 0]);
	}
});

test("ligature matching follows the font's component count and preserves long buffer indices", () => {
	for (const [start, count] of [
		[0, 17],
		[65535, 2],
	]) {
		const buffer = new GlyphBuffer();
		const ids = new Uint16Array(start + count).fill(2, start);
		ids[start] = 1;
		buffer.initFromCodepoints(ids, ids, (cp) => cp);
		const digest = new SetDigest();
		digest.add(1);
		__testing.applyLigatureSubstLookup({ gdef: null } as Font, buffer, {
			type: GsubLookupType.Ligature,
			flag: 0,
			digest,
			subtables: [
				{
					coverage: Coverage.format1(Uint16Array.of(1)),
					ligatureSets: [
						{
							ligatures: [
								{
									ligatureGlyph: 42,
									componentGlyphIds: Array(count - 1).fill(2),
								},
							],
						},
					],
				},
			],
		});
		buffer.compact();
		expect(buffer.length).toBe(start + 1);
		expect(buffer.infos[start].glyphId).toBe(42);
	}
});

test("chained class rules distinguish explicit and transparent joiners after filtering", () => {
	const font = {
		glyphId: (cp: number) => (cp === 0x200d || cp === 0x200c ? 5 : cp),
		gdef: { glyphClassDef: { get: (id: number) => (id === 9 ? 3 : 1) } },
	} as unknown as Font;
	const classes = ClassDef.format1(1, Uint16Array.of(1, 2, 3, 4, 5));
	const rule = (backtrackClasses: number[], index: number) => ({
		backtrackClasses,
		inputClasses: [3],
		lookaheadClasses: [4],
		lookupRecords: [{ sequenceIndex: 0, lookupListIndex: index }],
	});
	for (const [prefix, expected] of [
		[[1, 9], 1],
		[[1, 0x200d, 9], 2],
		[[1, 0x200c, 9], 2],
		[[0x200c, 9], 3],
		[[0x200d, 9], 3],
		[[9], undefined],
	] as const) {
		const buffer = new GlyphBuffer();
		const text = [...prefix, 2, 9, 3, 9, 4];
		buffer.initFromCodepoints(
			text,
			text.map((_, i) => i),
			(cp) => font.glyphId(cp),
		);
		const subtable = {
			format: 2 as const,
			coverage: Coverage.format1(Uint16Array.of(2)),
			inputClassDef: classes,
			backtrackClassDef: classes,
			lookaheadClassDef: classes,
			chainClassRuleSets: [
				null,
				null,
				[rule([4], 0), rule([5, 1], 2), rule([1], 1), rule([5], 3)],
			],
		};
		const match = __testing.matchChainingFormat2(
			font,
			buffer,
			prefix.length,
			subtable,
			LookupFlag.IgnoreMarks,
		);
		expect(match?.[0]?.lookupListIndex).toBe(expected);
	}
});

test("a chaining rule needs an input glyph at the target", () => {
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints([1], [0], (cp) => cp);
	const rule = {
		format: 3 as const,
		backtrackCoverages: [],
		inputCoverages: [],
		lookaheadCoverages: [],
		lookupRecords: [],
	};
	expect(__testing.matchChainingFormat3({} as Font, buffer, 0, rule, 0)).toBe(
		false,
	);
});

test("chaining rules skip marks only when requested in all three sequences", () => {
	const font = {
		gdef: { glyphClassDef: { get: (id: number) => (id === 9 ? 3 : 1) } },
	} as unknown as Font;
	const coverage = (id: number) => Coverage.format1(Uint16Array.of(id));
	const rule = {
		format: 3 as const,
		backtrackCoverages: [coverage(1)],
		inputCoverages: [coverage(2), coverage(3)],
		lookaheadCoverages: [coverage(4)],
		lookupRecords: [],
	};
	for (const gap of [1, 2, 3]) {
		const ids = [1, 2, 3, 4];
		ids.splice(gap, 0, 9);
		const buffer = new GlyphBuffer();
		buffer.initFromCodepoints(ids, [0, 1, 2, 3, 4], (cp) => cp);
		const start = ids.indexOf(2);
		const match = (flags: number) =>
			__testing.matchChainingFormat3(font, buffer, start, rule, flags);
		expect(match(0)).toBe(false);
		expect(match(LookupFlag.IgnoreMarks)).toBe(true);
	}
});

test("a single-component ligature leaves the following ignored mark outside its span", () => {
	const font = {
		gdef: { glyphClassDef: { get: (id: number) => (id === 9 ? 3 : 1) } },
	} as unknown as Font;
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints([1, 9, 3], [0, 1, 2], (cp) => cp);
	const digest = new SetDigest();
	digest.add(1);
	__testing.applyLigatureSubstLookup(font, buffer, {
		type: GsubLookupType.Ligature,
		flag: LookupFlag.IgnoreMarks,
		digest,
		subtables: [
			{
				coverage: Coverage.format1(Uint16Array.of(1)),
				ligatureSets: [
					{
						ligatures: [
							{ ligatureGlyph: 41, componentGlyphIds: [2] },
							{ ligatureGlyph: 42, componentGlyphIds: [] },
						],
					},
				],
			},
		],
	});
	expect(buffer.infos.map((info) => [info.glyphId, info.cluster])).toEqual([
		[42, 0],
		[9, 1],
		[3, 2],
	]);
});

test("failed ligature alternatives leave marks and clusters for the winning match", () => {
	const font = {
		gdef: { glyphClassDef: { get: (id: number) => (id === 9 ? 3 : 1) } },
	} as unknown as Font;
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints([1, 9, 2, 3], [0, 1, 2, 3], (cp) => cp);
	const digest = new SetDigest();
	digest.add(1);
	const added = new SetDigest();
	__testing.applyLigatureSubstLookup(
		font,
		buffer,
		{
			type: GsubLookupType.Ligature,
			flag: LookupFlag.IgnoreMarks,
			digest,
			subtables: [
				{
					coverage: Coverage.format1(Uint16Array.of(1)),
					ligatureSets: [
						{
							ligatures: [
								{ ligatureGlyph: 41, componentGlyphIds: [2, 3, 4] },
								{ ligatureGlyph: 42, componentGlyphIds: [2, 4] },
								{ ligatureGlyph: 43, componentGlyphIds: [2, 3] },
							],
						},
					],
				},
			],
		},
		added,
	);
	buffer.compact();
	expect(buffer.infos.map((info) => [info.glyphId, info.cluster])).toEqual([
		[43, 0],
		[9, 0],
	]);
	expect(buffer.ligatureComponents?.get(buffer.infos[1]!)).toBe(0);
	expect(added.mayHave(43)).toBe(true);
});

test("two-glyph ligatures still check feature masks and syllable boundaries", () => {
	const font = { gdef: null, glyphId: (cp: number) => cp } as unknown as Font;
	const digest = new SetDigest();
	digest.add(1);
	function match(featureMask: number, sameSyllable: boolean) {
		const buffer = new GlyphBuffer();
		buffer.initFromCodepoints([1, 2], [0, 1], (cp) => cp);
		buffer.infos[0]!.mask = 0x10001;
		buffer.infos[1]!.mask = 0x20000;
		__testing.applyLigatureSubstLookup(
			font,
			buffer,
			{
				type: GsubLookupType.Ligature,
				flag: 0,
				digest,
				subtables: [
					{
						coverage: Coverage.format1(Uint16Array.of(1)),
						ligatureSets: [
							{ ligatures: [{ ligatureGlyph: 42, componentGlyphIds: [2] }] },
						],
					},
				],
			},
			undefined,
			featureMask,
			-1,
			false,
			sameSyllable,
		);
		buffer.compact();
		return buffer.infos.map((info) => info.glyphId);
	}
	expect(match(0, false)).toEqual([42]);
	expect(match(1, false)).toEqual([1, 2]);
	expect(match(0, true)).toEqual([1, 2]);
});

test("compaction can precede positioning without creating empty slots", () => {
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints([1, 2, 3], [0, 1, 2], (cp) => cp);
	buffer.positions.length = 0;
	buffer.markDeleted(1);
	buffer.compact();
	expect(buffer.infos.map((info) => info.glyphId)).toEqual([1, 3]);
	expect(buffer.positions).toEqual([]);
	expect(buffer.hasPendingDeletions()).toBe(false);
});

test("Phags-pa composition respects syllable boundaries and contextual alternates can cross them", () => {
	const digest = new SetDigest();
	digest.add(2);
	const coverage = Coverage.format1(Uint16Array.of(2));
	const lookup = {
		type: GsubLookupType.ChainingContext,
		flag: 0,
		digest,
		subtables: [
			{
				format: 3,
				backtrackCoverages: [Coverage.format1(Uint16Array.of(1))],
				inputCoverages: [coverage],
				lookaheadCoverages: [],
				lookupRecords: [{ sequenceIndex: 0, lookupListIndex: 1 }],
			},
		],
	};
	const nested = {
		type: GsubLookupType.Single,
		flag: 0,
		digest,
		subtables: [{ format: 1, coverage, deltaGlyphId: 1 }],
	};
	function substitute(feature: string, secondMask: number) {
		const font = {
			gdef: null,
			gpos: null,
			gsub: {
				scriptList: {
					scripts: [
						{
							scriptTag: tag("phag"),
							script: {
								defaultLangSys: {
									requiredFeatureIndex: 0xffff,
									featureIndices: [0],
								},
								langSysRecords: [],
							},
						},
					],
				},
				featureList: {
					features: [
						{ featureTag: tag(feature), feature: { lookupListIndices: [0] } },
					],
				},
				lookups: [lookup, nested],
			},
		} as unknown as Font;
		const plan = createShapePlan(font, "phag", null, "ltr");
		const buffer = new GlyphBuffer();
		buffer.initFromCodepoints([1, 2], [0, 1], (cp) => cp);
		buffer.infos[0]!.mask = 0;
		buffer.infos[1]!.mask = secondMask;
		__testing.applyGsub(font, buffer, plan);
		return buffer.infos[1]!.glyphId;
	}
	for (const feature of ["ccmp", "locl"]) {
		expect(substitute(feature, 1 << 16)).toBe(2);
		expect(substitute(feature, 0)).toBe(3);
	}
	expect(substitute("calt", 1 << 16)).toBe(3);
});

test("syllable substitutions keep pooled positions aligned after a length change", () => {
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints([1, 2, 1], [0, 1, 2], (cp) => cp);
	const digest = new SetDigest();
	digest.add(1);
	digest.add(2);
	const lookup = {
		type: GsubLookupType.Multiple,
		flag: 0,
		digest,
		subtables: [
			{
				format: 1,
				coverage: Coverage.format1(Uint16Array.of(1, 2)),
				sequences: [[3, 4], []],
			},
		],
	};
	for (let i = 0; i < buffer.length; i++) buffer.infos[i]!.mask = i << 16;
	const plan = {
		gsubLookups: [{ index: 0, lookup, perSyllable: true }],
	} as unknown as ShapePlan;
	__testing.applyGsub({ gdef: null } as Font, buffer, plan);
	expect(buffer.infos.map((g) => g.glyphId)).toEqual([3, 4, 3, 4]);
	expect(buffer.positions.length).toBe(4);
	expect(buffer.positions.every(Boolean)).toBe(true);
});
