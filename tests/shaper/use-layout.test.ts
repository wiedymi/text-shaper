import { expect, test } from "bun:test";
import { GposLookupType } from "../../src/font/tables/gpos.ts";
import { GsubLookupType } from "../../src/font/tables/gsub.ts";
import {
	BufferFlags,
	breakIntoLines,
	ClusterLevel,
	Direction,
	feature,
	Font,
	GlyphBuffer,
	GlyphClass,
	shape,
	shapeInto,
	tag,
	UnicodeBuffer,
} from "../../src/index.ts";
import { ClassDef } from "../../src/layout/structures/class-def.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";
import { createShapePlan } from "../../src/shaper/shape-plan.ts";

function nominal(missing?: number) {
	return {
		glyphId: (cp: number) => (cp === missing ? 0 : cp),
		advanceWidth: () => 100,
	} as unknown as Font;
}

test("a BTT Newa pre-base vowel keeps the first source index of its cluster", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansNewa-Regular.ttf");
	const origin = 2 ** 32 + 19;
	const output = new GlyphBuffer();
	for (const level of [
		ClusterLevel.MonotoneGraphemes,
		ClusterLevel.MonotoneCharacters,
		ClusterLevel.Characters,
	]) {
		const input = new UnicodeBuffer()
			.addCodepoints([0x11436, 0x11422, 0x1140e], origin)
			.setDirection(Direction.BTT)
			.setClusterLevel(level);
		const base = level === ClusterLevel.Characters ? origin + 1 : origin;
		const expected = `[21=${origin + 2}@-340,-1027+0,-1432|322=${origin}@-105,-1133+0,-1432|41=${base}@-278,-1027+0,-1432]`;
		expect(shape(font, input).serialize()).toBe(expected);
		shapeInto(font, input, output);
		expect(output.serialize()).toBe(expected);
		const line = breakIntoLines(output, 0).lines[0]!;
		expect(line.serialize()).toBe(expected);

		shapeInto(font, input.setDirection(Direction.TTB), output);
		expect(output.glyphIds()).toEqual([61, 6, 41, 21]);
		expect(output.clusters()).toEqual([origin, origin, origin + 1, origin + 2]);
		expect(line.serialize()).toBe(expected);
		expect(input.clusters).toEqual([origin, origin + 1, origin + 2]);
	}
});

for (const [script, base, sign] of [
	["sinh", 0x0d9a, 0x0dd9],
	["bugi", 0x1a00, 0x1a19],
	["bali", 0x1b13, 0x1b3e],
	["sund", 0x1b8a, 0x1ba6],
	["java", 0xa98f, 0xa9ba],
	["cham", 0xaa06, 0xaa2f],
	["mtei", 0xabc0, 0xaaee],
	["kthi", 0x1108d, 0x110b1],
	["cakm", 0x11107, 0x1112c],
	["shrd", 0x11191, 0x111b4],
	["sind", 0x112ba, 0x112e1],
	["gran", 0x11315, 0x11347],
	["tirh", 0x1148f, 0x114b9],
	["sidd", 0x1158e, 0x115b0],
	["takr", 0x1168a, 0x116ae],
] as const) {
	test(`${script} moves a left vowel across its own base`, () => {
		const font = nominal();
		const output = new GlyphBuffer();
		for (const level of [0, 1, 2] as const) {
			const input = new UnicodeBuffer()
				.addCodepoints([base, base, sign, base], 5)
				.setClusterLevel(level);
			const fresh = shape(font, input, { script });
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([base, sign, base, base]);
			expect(output.clusters()).toEqual([
				5,
				level === ClusterLevel.Characters ? 7 : 6,
				6,
				8,
			]);
			expect(output.infos).toEqual(fresh.infos);
			expect(input.clusters).toEqual([5, 6, 7, 8]);
		}
	});
}

function layout(names: string[], lookups: unknown[] = names.map(() => ({}))) {
	return {
		scriptList: {
			scripts: [
				{
					scriptTag: tag("DFLT"),
					script: {
						defaultLangSys: {
							requiredFeatureIndex: 0xffff,
							featureIndices: names.map((_, i) => i),
						},
						langSysRecords: [],
					},
				},
			],
		},
		featureList: {
			features: names.map((name, i) => ({
				featureTag: tag(name),
				feature: { lookupListIndices: [i] },
			})),
		},
		lookups,
	};
}

test("USE groups basic substitutions before reordering and presentation forms after it", () => {
	const font = {
		gsub: layout([
			"psts",
			"blwf",
			"pres",
			"pref",
			"ccmp",
			"akhn",
			"half",
			"abvs",
			"blws",
		]),
		gpos: layout(["abvm", "dist", "blwm"]),
	} as unknown as Font;
	for (const script of ["java", "bali", "sidd", "batk", "lana"]) {
		const plan = createShapePlan(font, script, null, "ltr");
		expect(
			plan.gsubLookups
				.filter((item) => item.beforeReorder)
				.map((item) => item.index),
		).toEqual([4, 5, 3, 1, 6]);
		expect(
			plan.gsubLookups
				.filter((item) => !item.beforeReorder)
				.map((item) => item.index),
		).toEqual([0, 2, 7, 8]);
		expect(plan.gposLookups.map((item) => item.index)).toEqual([0, 1, 2]);
		const changed = createShapePlan(font, script, null, "ltr", [
			feature("dist", false),
			feature("blwf", false),
		]);
		expect(changed.gsubLookups.map((item) => item.index)).toEqual([
			4, 5, 3, 6, 0, 2, 7, 8,
		]);
		expect(changed.gposLookups.map((item) => item.index)).toEqual([0, 2]);
	}
});

test("only a pref substitution moves a Cham medial before the base", () => {
	const sign = 0xaa34;
	const digest = new SetDigest();
	digest.add(sign);
	const lookup = {
		type: GsubLookupType.Single,
		flag: 0,
		digest,
		subtables: [
			{
				format: 1,
				coverage: Coverage.format1(Uint16Array.of(sign)),
				deltaGlyphId: 1,
			},
		],
	};
	const input = new UnicodeBuffer().addCodepoints([0xaa06, sign]);
	const output = new GlyphBuffer();
	for (const name of ["ccmp", "akhn", "pref", "blwf", "liga"]) {
		const font = Object.assign(nominal(), { gsub: layout([name], [lookup]) });
		shapeInto(font, input, output);
		expect(output.glyphIds()).toEqual(
			name === "pref" ? [sign + 1, 0xaa06] : [0xaa06, sign + 1],
		);
		expect(shape(font, input).infos).toEqual(output.infos);
		if (name === "pref") {
			const plain = shape(font, input, { features: [feature("pref", false)] });
			expect(plain.glyphIds()).toEqual([0xaa06, sign]);
		}
	}
});

test("only the first component of a split pre-base vowel moves", () => {
	const sign = 0x115b9;
	const digest = new SetDigest();
	digest.add(2);
	const font = {
		glyphId: (cp: number) => (cp === sign ? 2 : 1),
		advanceWidth: () => 100,
		gsub: layout(
			["ccmp"],
			[
				{
					type: GsubLookupType.Multiple,
					flag: 0,
					digest,
					subtables: [
						{
							coverage: Coverage.format1(Uint16Array.of(2)),
							sequences: [[3, 4]],
						},
					],
				},
			],
		),
	} as unknown as Font;
	const input = new UnicodeBuffer()
		.addCodepoints([0x1158e, sign])
		.setClusterLevel(ClusterLevel.Characters);
	const output = shape(font, input);
	expect(output.glyphIds()).toEqual([3, 1, 4]);
	expect(output.clusters()).toEqual([1, 0, 1]);
});

for (const [base, vowel, first, second] of [
	[0x1b13, 0x1b40, 0x1b3e, 0x1b35],
	[0x11107, 0x1112e, 0x11131, 0x11127],
	[0x11315, 0x1134b, 0x11347, 0x1133e],
	[0x11392, 0x113c7, 0x113c2, 0x113b8],
	[0x11392, 0x113c8, 0x113c2, 0x113c9],
	[0x1148f, 0x114bb, 0x114b9, 0x114ba],
	[0x1158e, 0x115ba, 0x115b8, 0x115af],
] as const) {
	test(`split USE vowel U+${vowel.toString(16)} needs both components`, () => {
		const input = new UnicodeBuffer()
			.addCodepoints([base, vowel], 7)
			.setClusterLevel(ClusterLevel.Characters);
		const output = shape(nominal(), input);
		const left = vowel !== 0x1112e;
		expect(output.glyphIds()).toEqual(
			left ? [first, base, second] : [base, first, second],
		);
		expect(output.clusters()).toEqual(left ? [8, 7, 8] : [7, 8, 8]);
		expect(shape(nominal(second), input).glyphIds()).toEqual([base, vowel]);
	});
}

const supplemental = "/System/Library/Fonts/Supplemental/";
for (const [file, text, expected] of [
	["Sinhala Sangam MN.ttc", "කො", "[159=0+1013|109=0+1522|151=0+586]"],
	["Sinhala MN.ttc", "ශ්‍රී", "[597=0+1456]"],
	["NotoSansTaiTham-Regular.ttf", "ᨠ᩠ᨠ", "[136=0+1479|181=0+0]"],
	["Sinhala MN.ttc", "කෝ", "[176=0+986|126=0+1690|191=0+676]"],
	[
		"NotoSansJavanese-Regular.otf",
		"ꦲꦭꦺꦴ",
		"[61=0+1195|92=1+677|56=1+1194|78=1+413]",
	],
	["NotoSansJavanese-Regular.otf", "ꦏ꧀ꦏ", "[24=0+1221|257=0@-1,0+0]"],
	["NotoSerifBalinese-Regular.ttf", "ᬓᭀ", "[67=0+483|191=0+1343]"],
	["NotoSansBatak-Regular.ttf", "ᯄ᯦", "[15=0+1058|70=0@-14,48+0]"],
	["NotoSansTaiTham-Regular.ttf", "ᨠᩮ", "[4=0@1140,0+1896|81=0@-1900,0+1104]"],
	["NotoSansCham-Regular.ttf", "ꨆꨴ", "[127=0+400|23=0+855]"],
	[
		"NotoSansSharada-Regular.ttf",
		"\u{111c2}\u{11191}\u{111b4}",
		"[56=0+224|21=0+707|205=0@-932,285+0]",
	],
	[
		"NotoSansSharada-Regular.ttf",
		"\u{111c3}\u{111aa}\u{111b4}",
		"[56=0+224|46=0+619|206=0@-913,245+0]",
	],
	[
		"NotoSansSharada-Regular.ttf",
		"\u{111c2}\u{11191}\u{111b5}",
		"[21=0+707|205=0@-683,250+0|57=0+254]",
	],
	[
		"NotoSansSharada-Regular.ttf",
		"\u{111c3}\u{111a5}\u{111b5}",
		"[41=0+674|206=0@-694,200+0|57=0+254]",
	],
] as const) {
	test.skipIf(!(await Bun.file(supplemental + file).exists()))(
		`${file} shapes ${text}`,
		async () => {
			const font = await Font.fromFile(supplemental + file);
			const input = new UnicodeBuffer().addStr(text);
			const output = new GlyphBuffer();
			shapeInto(font, input, output);
			expect(output.serialize()).toBe(expected);
			expect(shape(font, input).positions).toEqual(output.positions);
		},
	);
}

test("a Kaithi vowel crosses both outputs of a base substitution", () => {
	const digest = new SetDigest();
	digest.add(1);
	const font = {
		glyphId: (cp: number) => (cp === 0x1108d ? 1 : 2),
		advanceWidth: () => 100,
		gsub: layout(
			["ccmp"],
			[
				{
					type: GsubLookupType.Multiple,
					flag: 0,
					digest,
					subtables: [
						{
							coverage: Coverage.format1(Uint16Array.of(1)),
							sequences: [[3, 1]],
						},
					],
				},
			],
		),
	} as unknown as Font;
	const input = new UnicodeBuffer().addCodepoints(
		[0x1108d, 0x110b1, 0x1108d],
		4,
	);
	const output = shape(font, input);
	expect(output.glyphIds()).toEqual([2, 3, 1, 3, 1]);
	expect(output.clusters()).toEqual([4, 4, 4, 6, 6]);
});

test("monotone USE reordering keeps every component of a split source glyph together", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansNewa-Regular.ttf");
	const input = new UnicodeBuffer().addCodepoints(
		[0x11410, 0x11440, 0x11410],
		4,
	);
	const output = new GlyphBuffer();
	input.setClusterLevel(ClusterLevel.MonotoneCharacters);
	shapeInto(font, input, output);
	expect(output.glyphIds()).toEqual([142, 23, 138, 23]);
	expect(output.clusters()).toEqual([4, 4, 4, 6]);
	input.setClusterLevel(ClusterLevel.Characters);
	shapeInto(font, input, output);
	expect(output.clusters()).toEqual([5, 4, 5, 6]);
});

test("Sinhala left and split signs move before a consonant when both parts exist", () => {
	for (const [sign, ...right] of [
		[0x0ddb],
		[0x0dda, 0x0dca],
		[0x0ddc, 0x0dcf],
		[0x0ddd, 0x0dcf, 0x0dca],
		[0x0dde, 0x0ddf],
	] as const) {
		const input = new UnicodeBuffer()
			.addCodepoints([0x0d9a, sign], 5)
			.setClusterLevel(ClusterLevel.Characters);
		const output = shape(nominal(), input);
		const left = sign === 0x0ddb ? sign : 0x0dd9;
		expect(output.glyphIds()).toEqual([left, 0x0d9a, ...right]);
		expect(output.clusters()).toEqual([6, 5, ...right.map(() => 6)]);
		if (right.length) {
			expect(shape(nominal(right[0]), input).glyphIds()).toEqual([
				0x0d9a,
				sign,
			]);
			const decomposed = new UnicodeBuffer().addCodepoints([
				0x0d9a,
				left,
				...right,
			]);
			expect(shape(nominal(), decomposed).glyphIds()).toEqual(
				output.glyphIds(),
			);
		}
	}
});

test("USE basic substitutions respect syllable boundaries while liga can cross them", () => {
	const base = 0xa98f;
	const vowel = 0xa9b4;
	const digest = new SetDigest();
	digest.add(base);
	const lookup = {
		type: GsubLookupType.Ligature,
		flag: 0,
		digest,
		subtables: [
			{
				coverage: Coverage.format1(Uint16Array.of(base)),
				ligatureSets: [
					{
						ligatures: [
							{ ligatureGlyph: 3, componentGlyphIds: [base] },
							{ ligatureGlyph: 4, componentGlyphIds: [vowel] },
						],
					},
				],
			},
		],
	};
	const input = new UnicodeBuffer().addCodepoints(
		[base, base, 0x20, base, vowel],
		5,
	);
	const output = new GlyphBuffer();
	for (const name of ["ccmp", "akhn", "pref", "blwf", "liga"]) {
		const font = Object.assign(nominal(), { gsub: layout([name], [lookup]) });
		shapeInto(font, input, output);
		expect(output.glyphIds()).toEqual(
			name === "liga" ? [3, 0x20, 4] : [base, base, 0x20, 4],
		);
		expect(output.clusters()).toEqual(
			name === "liga" ? [5, 7, 8] : [5, 6, 7, 8],
		);
		expect(output.infos).toEqual(shape(font, input).infos);
	}
});

const tifinaghJoiner = 0x2d7f;

test("a broken Tifinagh cluster inserts a dotted circle with the joiner's cluster", () => {
	const font = nominal();
	const output = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		const input = new UnicodeBuffer()
			.addCodepoints([0x2d31, tifinaghJoiner, tifinaghJoiner, 0x2d33], 7)
			.setClusterLevel(level);
		shapeInto(font, input, output);
		expect(output.glyphIds()).toEqual([
			0x2d31,
			tifinaghJoiner,
			0x25cc,
			tifinaghJoiner,
			0x2d33,
		]);
		expect(output.clusters()).toEqual(
			level === ClusterLevel.MonotoneGraphemes
				? [7, 7, 7, 7, 10]
				: [7, 8, 9, 9, 10],
		);
		expect(shape(font, input).infos).toEqual(output.infos);
		expect(input.codepoints).toEqual([
			0x2d31,
			tifinaghJoiner,
			tifinaghJoiner,
			0x2d33,
		]);
		expect(input.clusters).toEqual([7, 8, 9, 10]);
	}
});

test("dotted-circle suppression preserves a standalone Tifinagh joiner", () => {
	const input = new UnicodeBuffer().addCodepoint(tifinaghJoiner, 9);
	expect(shape(nominal(0x25cc), input).glyphIds()).toEqual([tifinaghJoiner]);
	input.setFlags(
		BufferFlags.DoNotInsertDottedCircle | BufferFlags.BeginningOfText,
	);
	expect(shape(nominal(), input).glyphIds()).toEqual([tifinaghJoiner]);
});

const tifinaghFont = supplemental + "NotoSansTifinagh-Regular.otf";

test.skipIf(!(await Bun.file(tifinaghFont).exists()))(
	"Tifinagh shapes broken joiners, accents, and obligatory bi-consonants",
	async () => {
		const font = await Font.fromFile(tifinaghFont);
		const output = new GlyphBuffer();
		for (const [text, expected] of [
			["\u2d7f", "[148=0+594|149=0+0]"],
			["\u034f\u200d\u2d7f", "[139=0+0|139=0+0|148=0+594|149=0+0]"],
			["\u2d7f\u0307", "[148=0+594|149=0+0|151=0@-221,-174+0]"],
			["ⴱ\u0307\u2d7fⴳ", "[2=0+749|149=0+0|151=0@-286,0+0|4=3+675]"],
			["ⴱ\u2d7fⵜ", "[77=0+1078]"],
			["ⴱ \u2d7fⴳ", "[2=0+779|139=1+260|149=1+0|4=3+675]"],
		] as const) {
			const input = new UnicodeBuffer().addStr(text);
			shapeInto(font, input, output);
			expect(output.serialize()).toBe(expected);
			expect(shape(font, input).serialize()).toBe(expected);
		}
	},
);

test("a leading Newa vowel does not substitute with the next syllable", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansNewa-Regular.ttf");
	const output = new GlyphBuffer();
	const input = new UnicodeBuffer().addCodepoints([0x11436, 0x11410], 6);
	shapeInto(font, input, output);
	expect(output.serialize()).toBe("[61=6+585|6=6@-328,0+266|23=7+576]");
	expect(shape(font, input).infos).toEqual(output.infos);
});

test("consecutive orphan Tifinagh joiners get separate dotted circles", () => {
	const input = new UnicodeBuffer()
		.addCodepoints([tifinaghJoiner, tifinaghJoiner], 4)
		.setClusterLevel(ClusterLevel.MonotoneCharacters);
	const output = shape(nominal(), input);
	expect(output.glyphIds()).toEqual([
		0x25cc,
		tifinaghJoiner,
		0x25cc,
		tifinaghJoiner,
	]);
	expect(output.clusters()).toEqual([4, 4, 5, 5]);
});

test("a left Newa vowel after an above-base vowel starts a new syllable", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansNewa-Regular.ttf");
	for (const [scalars, expected] of [
		[[0x1143f, 0x11436], "[6=0+594|70=0@20,51+0|61=0+585|6=0@-328,0+266]"],
		[
			[0x11410, 0x1143f, 0x11436],
			"[142=0+235|23=0+576|331=0@-793,-18+0|61=0+585|6=0@-328,0+266]",
		],
	] as const) {
		const input = new UnicodeBuffer().addCodepoints([...scalars]);
		expect(shape(font, input).serialize()).toBe(expected);
	}
});

test("Newa orders the nukta before the virama before finding syllables", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansNewa-Regular.ttf");
	const out = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		for (const [codepoints, clusters, ids] of [
			[
				[0x1141a, 0x11442, 0x11446],
				[
					[4, 4, 4],
					[4, 5, 5],
					[4, 6, 5],
				][level]!,
				[33, 77, 73],
			],
			[
				[0x1141a, 0x11446, 0x11442],
				[
					[4, 4, 4],
					[4, 5, 6],
					[4, 5, 6],
				][level]!,
				[33, 77, 73],
			],
			[
				[0x11442, 0x11446],
				[
					[4, 4, 4],
					[4, 4, 4],
					[5, 5, 4],
				][level]!,
				[6, 77, 73],
			],
		] as const) {
			const input = new UnicodeBuffer()
				.addCodepoints([...codepoints], 4)
				.setClusterLevel(level);
			shapeInto(font, input, out);
			expect(out.glyphIds()).toEqual([...ids]);
			expect(out.clusters()).toEqual([...clusters]);
			expect(out.positions.at(-1)).toEqual({
				xAdvance: 0,
				yAdvance: 0,
				xOffset: ids[0] === 6 ? -127 : -60,
				yOffset: ids[0] === 6 ? 17 : 55,
			});
			expect(out.serialize()).toBe(shape(font, input).serialize());
			expect(input.codepoints).toEqual([...codepoints]);
		}
	}
});

test("Newa pre-base vowels cross intervening join controls", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansNewa-Regular.ttf");
	const out = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		for (const joiner of [0x200c, 0x200d]) {
			const input = new UnicodeBuffer()
				.addCodepoints([0x1141a, joiner, 0x11436], 4)
				.setClusterLevel(level);
			shapeInto(font, input, out);
			expect(out.serialize()).toBe(
				level === ClusterLevel.Characters
					? "[61=6+585|33=4@-343,0+190|3=5+0]"
					: "[61=4+585|33=4@-343,0+190|3=4+0]",
			);
			expect(out.serialize()).toBe(shape(font, input).serialize());
		}
	}
	const input = new UnicodeBuffer().addCodepoints(
		[0x1141a, 0x200c, 0x11436, 0x1141a],
		4,
	);
	expect(shape(font, input).serialize()).toBe(
		"[61=4+585|33=4@-343,0+190|3=4+0|33=7+533]",
	);
});

test("an orphan Lepcha sign uses a dotted circle after the basic substitutions", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansLepcha-Regular.ttf");
	const out = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		for (const [codepoints, expected] of [
			[[0x1c24], "[127=4+856|105=4+0]"],
			[[0x1c27], "[99=4+353|127=4+510]"],
			[[0x1c27, 0x1c00], "[99=4+353|127=4+510|46=5+602]"],
			[[0x1c37], "[127=4+510|135=4@-257,0+0]"],
			[[0x1c00, 0x1c27], `[99=${level === 2 ? 5 : 4}+353|46=4+602]`],
		] as const) {
			const input = new UnicodeBuffer()
				.addCodepoints([...codepoints], 4)
				.setClusterLevel(level);
			shapeInto(font, input, out);
			expect(out.serialize()).toBe(expected);
			expect(out.serialize()).toBe(shape(font, input).serialize());
			expect(input.codepoints).toEqual([...codepoints]);
		}
	}
	const input = new UnicodeBuffer()
		.addCodepoints([0x1c27, 0x1c00], 4)
		.setFlags(BufferFlags.DoNotInsertDottedCircle);
	shapeInto(font, input, out);
	expect(out.serialize()).toBe("[99=4+353|46=5+602]");
});

test("dependent signs in other USE scripts start a broken syllable before a letter", () => {
	const out = new GlyphBuffer();
	for (const [vowel, base] of [
		[0x1a19, 0x1a00],
		[0xa9ba, 0xa98f],
		[0x1112c, 0x11107],
	] as const) {
		const input = new UnicodeBuffer().addCodepoints([vowel, base], 4);
		shapeInto(nominal(), input, out);
		expect(out.glyphIds()).toEqual([vowel, 0x25cc, base]);
		expect(out.clusters()).toEqual([4, 4, 5]);
		shapeInto(nominal(0x25cc), input, out);
		expect(out.glyphIds()).toEqual([vowel, base]);
	}
});

test("USE presents the new dotted circle after the basic substitutions", () => {
	const circle = 0x25cc;
	const digest = new SetDigest();
	digest.add(circle);
	const lookup = {
		type: GsubLookupType.Ligature,
		flag: 0,
		digest,
		subtables: [
			{
				coverage: Coverage.format1(Uint16Array.of(circle)),
				ligatureSets: [
					{
						ligatures: [
							{ ligatureGlyph: 4, componentGlyphIds: [tifinaghJoiner] },
						],
					},
				],
			},
		],
	};
	const input = new UnicodeBuffer().addCodepoint(tifinaghJoiner, 11);
	const output = new GlyphBuffer();
	for (const [name, expected] of [
		["ccmp", [circle, tifinaghJoiner]],
		["calt", [4]],
	] as const) {
		const font = Object.assign(nominal(), { gsub: layout([name], [lookup]) });
		shapeInto(font, input, output);
		expect(output.glyphIds()).toEqual([...expected]);
		expect(output.clusters()).toEqual(expected.map(() => 11));
		expect(shape(font, input).serialize()).toBe(output.serialize());
	}
});

test("Lepcha consonant marks stay with their base across CGJ", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansLepcha-Regular.ttf");
	const output = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		for (const [sign, advance, glyph, position] of [
			[0x1c24, 1041, 105, "+0"],
			[0x1c25, 925, 104, "+0"],
			[0x1c37, 695, 135, "@-347,0+0"],
		] as const) {
			const codepoints = [0x1c07, 0x034f, sign, 0x1c00];
			const input = new UnicodeBuffer()
				.addCodepoints(codepoints, 4)
				.setClusterLevel(level);
			for (const flags of [0, BufferFlags.DoNotInsertDottedCircle]) {
				input.setFlags(flags);
				shapeInto(font, input, output);
				expect(output.serialize()).toBe(
					`[14=4+${advance}|3=${level === 0 ? 4 : 5}+0|${glyph}=${level === 0 ? 4 : 6}${position}|46=7+602]`,
				);
				expect(output.serialize()).toBe(shape(font, input).serialize());
			}
			expect(input.codepoints).toEqual(codepoints);
		}
	}
});

test("Newa viramas and conjuncts stay with their base across invisible controls", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansNewa-Regular.ttf");
	const output = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		for (const control of [0x034f, 0x200c, 0x200d]) {
			const controlCluster = level === 0 && control !== 0x200c ? 4 : 5;
			const markCluster = level === 0 ? controlCluster : 6;
			for (const conjunct of [false, true]) {
				// ZWNJ blocks the conjunct substitution even when it does not
				// separate the virama from its base.
				if (conjunct && control === 0x200c) continue;
				const codepoints = [0x1141a, control, 0x11442];
				if (conjunct) codepoints.push(0x11410);
				const input = new UnicodeBuffer()
					.addCodepoints(codepoints, 4)
					.setClusterLevel(level);
				shapeInto(font, input, output);
				const base = conjunct ? "192=4+473" : "33=4+533";
				const offset = control === 0x200d ? "" : conjunct ? "@42,0" : "@-60,55";
				const mark = `${conjunct ? 165 : 73}=${markCluster}${offset}+0`;
				expect(output.serialize()).toBe(
					`[${base}|3=${controlCluster}+0|${mark}]`,
				);
				expect(output.serialize()).toBe(shape(font, input).serialize());
				expect(input.codepoints).toEqual(codepoints);
				input.setFlags(BufferFlags.DoNotInsertDottedCircle);
				shapeInto(font, input, output);
				expect(output.serialize()).toBe(
					`[${base}|3=${controlCluster}+0|${mark}]`,
				);
			}
		}
	}
	for (const level of [0, 1, 2] as const) {
		const input = new UnicodeBuffer()
			.addCodepoints([0x1141a, 0x11442, 0x034f, 0x11410], 4)
			.setClusterLevel(level);
		shapeInto(font, input, output);
		expect(output.serialize()).toBe(
			`[192=4+473|165=${level === 0 ? 4 : 5}@42,0+0|3=${4 + level}+0]`,
		);
		expect(output.serialize()).toBe(shape(font, input).serialize());
	}
});

test("a leading invisible control does not serve as the base of a USE mark", async () => {
	const output = new GlyphBuffer();
	for (const [file, codepoints, withCircle, withoutCircle] of [
		[
			"NotoSansLepcha-Regular.ttf",
			[0x034f, 0x1c24, 0x1c00],
			[3, 127, 105, 46],
			[3, 105, 46],
		],
		[
			"NotoSansNewa-Regular.ttf",
			[0x200c, 0x11442, 0x11410],
			[3, 6, 73, 23],
			[3, 73, 23],
		],
	] as const) {
		const font = await Font.fromFile(`tests/fixtures/${file}`);
		for (const level of [0, 1, 2] as const) {
			const input = new UnicodeBuffer()
				.addCodepoints([...codepoints], 4)
				.setScript(file.includes("Lepcha") ? "Lepc" : "Newa")
				.setClusterLevel(level);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([...withCircle]);
			expect(output.clusters()).toEqual([
				4,
				level === 0 ? 4 : 5,
				level === 0 ? 4 : 5,
				6,
			]);
			expect(output.serialize()).toBe(shape(font, input).serialize());
			input.setFlags(BufferFlags.DoNotInsertDottedCircle);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([...withoutCircle]);
			expect(output.clusters()).toEqual([4, level === 0 ? 4 : 5, 6]);
			expect(output.serialize()).toBe(shape(font, input).serialize());
		}
	}
});

test("a mark stays with its base across ZWJ then ZWNJ", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansNewa-Regular.ttf");
	const output = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		const input = new UnicodeBuffer()
			.addCodepoints([0x11415, 0x200d, 0x200c, 0x1143b])
			.setClusterLevel(level);
		shapeInto(font, input, output);
		expect(output.serialize()).toBe(
			`[28=0+717|3=${level === 0 ? 0 : 1}+0|3=2+0|66=${level === 0 ? 2 : 3}+0]`,
		);
		expect(output.serialize()).toBe(shape(font, input).serialize());
		const doubleZwnj = new UnicodeBuffer()
			.addCodepoints([0x11410, 0x200c, 0x200c, 0x11446])
			.setClusterLevel(level);
		shapeInto(font, doubleZwnj, output);
		expect(output.glyphIds()).toEqual([23, 3, 3, 6, 77]);
	}
});

test("a consonant modifier after an orphan final starts its own broken syllable", async () => {
	const output = new GlyphBuffer();
	for (const [file, codepoints, glyphs, xOffset] of [
		[
			"NotoSansNewa-Regular.ttf",
			[0x1145e, 0x034f, 0x11446],
			[6, 99, 3, 6, 77],
			-113,
		],
		[
			"NotoSansLepcha-Regular.ttf",
			[0x1c32, 0x034f, 0x1c24],
			[127, 133, 3, 127, 105],
			-257,
		],
	] as const) {
		const font = await Font.fromFile(`tests/fixtures/${file}`);
		for (const level of [0, 1, 2] as const) {
			const input = new UnicodeBuffer()
				.addCodepoints([...codepoints])
				.setClusterLevel(level);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([...glyphs]);
			expect(output.clusters()).toEqual(
				level === 0 ? [0, 0, 0, 0, 0] : [0, 0, 1, 2, 2],
			);
			expect(output.positions[1]!.xOffset).toBe(xOffset);
			expect(output.serialize()).toBe(shape(font, input).serialize());
			input.setFlags(BufferFlags.DoNotInsertDottedCircle);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([glyphs[1], glyphs[2], glyphs[4]]);
		}
	}
});

test("a leading invisible control leaves a Sinhala mark without a base in USE", () => {
	const font = nominal();
	const output = new GlyphBuffer();
	for (const control of [0x034f, 0x200c, 0x200d, 0xfe0f]) {
		for (const level of [0, 1, 2] as const) {
			const input = new UnicodeBuffer()
				.addCodepoints([control, 0x0d82])
				.setClusterLevel(level);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([0x20, 0x25cc, 0x0d82]);
			expect(output.clusters()).toEqual(level === 0 ? [0, 0, 0] : [0, 1, 1]);
			expect(output.serialize()).toBe(shape(font, input).serialize());
		}
	}
});

test("Sinhala al-lakuna follows a vowel across controls in USE", () => {
	const font = nominal();
	const output = new GlyphBuffer();
	for (const [sign, control, glyphs] of [
		[0x0d83, 0x034f, [0x25cc, 0x0d83, 0x20, 0x25cc, 0x0dca]],
		[0x0dd0, 0x034f, [0x25cc, 0x0dd0, 0x20, 0x0dca]],
		[0x0dcf, 0x200c, [0x25cc, 0x0dcf, 0x20, 0x0dca]],
	] as const) {
		for (const level of [0, 1, 2] as const) {
			const input = new UnicodeBuffer()
				.addCodepoints([sign, control, 0x0dca])
				.setClusterLevel(level);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([...glyphs]);
			expect(output.serialize()).toBe(shape(font, input).serialize());
		}
	}
});

test("Sundanese mark advances are independent of mark attachment", () => {
	const glyphs = [0x1b8a, 0x1ba1, 0x1ba7, 0x1b94];
	const widths = [0, 793, 212, 375, 721];
	const markCoverage = Coverage.format1(Uint16Array.of(2));
	const digest = new SetDigest();
	digest.addCoverage(markCoverage);
	const data = {
		glyphId: (cp: number) => glyphs.indexOf(cp) + 1,
		advanceWidth: (id: number) => widths[id]!,
		gdef: {
			glyphClassDef: ClassDef.format1(
				1,
				Uint16Array.of(
					GlyphClass.Base,
					GlyphClass.Mark,
					GlyphClass.Base,
					GlyphClass.Base,
				),
			),
		},
	};
	const font = {
		...data,
		gpos: layout(
			["mark"],
			[
				{
					type: GposLookupType.MarkToBase,
					flag: 0,
					digest,
					subtables: [
						{
							markCoverage,
							baseCoverage: Coverage.format1(Uint16Array.of(1)),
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
								{ baseAnchors: [{ xCoordinate: 810, yCoordinate: 0 }] },
							],
						},
					],
				},
			],
		),
	} as unknown as Font;
	const aat = { ...data, morx: { chains: [] } } as unknown as Font;
	const output = new GlyphBuffer();
	const start = 2 ** 32 + 1;
	const disabled = { features: [feature("mark", false)] };
	for (const level of [0, 1, 2] as const) {
		const input = new UnicodeBuffer()
			.addCodepoints(glyphs, start)
			.setClusterLevel(level);
		const attached = shape(font, input);
		expect(attached.positions.map((p) => p.xAdvance)).toEqual([
			793, 0, 375, 721,
		]);
		expect(attached.positions[1]!.xOffset).toBe(17);

		shapeInto(font, input, output, disabled);
		expect(output.glyphIds()).toEqual([1, 2, 3, 4]);
		expect(output.clusters()).toEqual(
			level === ClusterLevel.MonotoneGraphemes
				? [start, start, start, start + 3]
				: [start, start + 1, start + 2, start + 3],
		);
		expect(output.positions.map((p) => p.xOffset)).toEqual([0, 0, 0, 0]);
		expect(output.positions.map((p) => p.xAdvance)).toEqual([793, 0, 375, 721]);
		expect(output.serialize()).toBe(shape(font, input, disabled).serialize());
		expect(
			shape(aat, input, disabled).positions.map((p) => p.xAdvance),
		).toEqual([793, 212, 375, 721]);
		shapeInto(font, input, output);
		expect(output.serialize()).toBe(attached.serialize());
	}
});

test("Tai Tham GDEF marks keep zero advance when attachments change", () => {
	const glyphs = [0x1a22, 0x1a58, 0x1a6b, 0x1a57, 0x1a53];
	const widths = [0, 1072, 790, 2, 580, 1881];
	const markCoverage = Coverage.format1(Uint16Array.of(3));
	const digest = new SetDigest();
	digest.addCoverage(markCoverage);
	const data = {
		glyphId: (cp: number) => glyphs.indexOf(cp) + 1,
		advanceWidth: (id: number) => widths[id]!,
		gdef: {
			glyphClassDef: ClassDef.format1(
				1,
				Uint16Array.of(
					GlyphClass.Base,
					GlyphClass.Mark,
					GlyphClass.Mark,
					GlyphClass.Base,
					GlyphClass.Base,
				),
			),
		},
	};
	const font = {
		...data,
		gpos: layout(
			["mark"],
			[
				{
					type: GposLookupType.MarkToBase,
					flag: 0,
					digest,
					subtables: [
						{
							markCoverage,
							baseCoverage: Coverage.format1(Uint16Array.of(1)),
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
								{ baseAnchors: [{ xCoordinate: 1180, yCoordinate: 740 }] },
							],
						},
					],
				},
			],
		),
	} as unknown as Font;
	const aat = { ...data, morx: { chains: [] } } as unknown as Font;
	const output = new GlyphBuffer();
	const origin = 2 ** 32 + 17;
	const disabled = { features: [feature("mark", false)] };
	for (const level of [0, 1, 2] as const) {
		const input = new UnicodeBuffer()
			.addCodepoints([0x1a22, 0x1a58, 0x1a53], origin)
			.setClusterLevel(level);
		const result = shape(font, input);
		expect(result.glyphIds()).toEqual([1, 2, 5]);
		expect(result.positions.map((p) => p.xAdvance)).toEqual([1072, 0, 1881]);
		shapeInto(font, input, output, disabled);
		expect(output.positions.map((p) => p.xAdvance)).toEqual([1072, 0, 1881]);
		expect(output.clusters()).toEqual(
			level === ClusterLevel.MonotoneGraphemes
				? [origin, origin, origin + 2]
				: [origin, origin + 1, origin + 2],
		);
		expect(
			shape(aat, input, disabled).positions.map((p) => p.xAdvance),
		).toEqual([1072, 790, 1881]);

		input.clear().addCodepoints([0x1a22, 0x1a6b, 0x1a53], origin);
		shapeInto(font, input, output);
		expect(output.positions[1]).toEqual({
			xAdvance: 0,
			yAdvance: 0,
			xOffset: 108,
			yOffset: 740,
		});
		expect(result.positions[1]!.xAdvance).toBe(0);
		shapeInto(font, input, output, disabled);
		expect(output.positions[1]).toEqual({
			xAdvance: 0,
			yAdvance: 0,
			xOffset: 0,
			yOffset: 0,
		});

		input.clear().addCodepoints([0x1a22, 0x1a57], origin);
		shapeInto(font, input, output, disabled);
		expect(output.positions.map((p) => p.xAdvance)).toEqual([1072, 580]);
	}
});

test("Tai Tham right vowels join their consonant and keep orphan circles", () => {
	const font = nominal();
	const start = 2 ** 32 + 19;
	const base = 0x1a20;
	const circle = 0x25cc;
	const vowels = [0x1a61, 0x1a63, 0x1a64];
	const output = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		for (const vowel of vowels) {
			const input = new UnicodeBuffer()
				.addCodepoints([base, vowel, base], start)
				.setClusterLevel(level);
			const fresh = shape(font, input);
			expect(fresh.glyphIds()).toEqual([base, vowel, base]);
			expect(fresh.clusters()).toEqual([
				start,
				level === ClusterLevel.MonotoneGraphemes ? start : start + 1,
				start + 2,
			]);

			input.setFlags(BufferFlags.DoNotInsertDottedCircle);
			shapeInto(font, input, output);
			expect(output.serialize()).toBe(fresh.serialize());

			input.clear().addCodepoint(vowel, start).setFlags(BufferFlags.Default);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([circle, vowel]);
			expect(output.clusters()).toEqual([start, start]);
			input.setFlags(BufferFlags.DoNotInsertDottedCircle);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([vowel]);
			expect(output.clusters()).toEqual([start]);
		}
	}
});

test("a terminal Sundanese virama cannot extend into a second virama across CGJ", () => {
	const font = nominal();
	const input = new UnicodeBuffer().addCodepoints([
		0x1b87, 0x1bab, 0x034f, 0x1bab, 0x1b87,
	]);
	for (const level of [0, 1, 2] as const) {
		input.setClusterLevel(level);
		const output = shape(font, input);
		expect(output.glyphIds()).toEqual([
			0x1b87, 0x1bab, 0x20, 0x25cc, 0x1bab, 0x1b87,
		]);
		expect(output.clusters()).toEqual(
			level === 0 ? [0, 0, 0, 0, 0, 4] : [0, 1, 2, 3, 3, 4],
		);
	}
});

test("a Lepcha nukta follows its visual base after BTT grapheme reversal", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansLepcha-Regular.ttf");
	const input = new UnicodeBuffer()
		.addCodepoints([0x1c35, 0x200c, 0x1c37, 0x1c08])
		.setClusterLevel(ClusterLevel.Characters)
		.setDirection(Direction.BTT);
	const output = new GlyphBuffer();
	shapeInto(font, input, output);
	expect(output.serialize()).toBe(
		"[94=0@-90,-1034+0,-1519|44=3@-356,-1057+0,-1519|3=1+0|135=2@40,462+0]",
	);
	expect(output.serialize()).toBe(shape(font, input).serialize());
});

test("a Newa sandhi mark ends the vowel sequence after its base", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansNewa-Regular.ttf");
	const output = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		const input = new UnicodeBuffer()
			.addCodepoints([0x11400, 0x1145e, 0x11436])
			.setClusterLevel(level);
		shapeInto(font, input, output);
		const sandhi = level === 0 ? 0 : 1;
		const vowel = level === 0 ? 0 : 2;
		expect(output.serialize()).toBe(
			`[7=0+638|99=${sandhi}@-7,44+0|61=${vowel}+585|6=${vowel}@-328,0+266]`,
		);
		expect(shape(font, input).serialize()).toBe(output.serialize());

		for (const control of [0x034f, 0x200c, 0x200d]) {
			const continued = new UnicodeBuffer()
				.addCodepoints([0x11400, 0x1145e, control, 0x11435])
				.setClusterLevel(level);
			shapeInto(font, continued, output);
			const join = level === 0 && control !== 0x200c ? 0 : 2;
			expect(output.serialize()).toBe(
				`[7=0+638|99=${sandhi}@-7,44+0|3=${join}+0|6=${level === 0 ? join : 3}+594|60=${level === 0 ? join : 3}+211]`,
			);
			expect(shape(font, continued).serialize()).toBe(output.serialize());
		}

		const valid = new UnicodeBuffer()
			.addCodepoints([0x11400, 0x11436, 0x1145e])
			.setClusterLevel(level);
		expect(shape(font, valid).glyphIds()).toEqual([61, 7, 99]);
	}
});

test("Sharada fricative signs attach to the following consonant as a reph", () => {
	const font = nominal();
	const output = new GlyphBuffer();
	for (const [sign, base] of [
		[0x111c2, 0x11191],
		[0x111c3, 0x111aa],
	]) {
		for (const level of [0, 1, 2] as const) {
			const input = new UnicodeBuffer()
				.addCodepoints([sign, base, 0x111b4])
				.setClusterLevel(level);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([0x111b4, base, sign]);
			expect(output.clusters()).toEqual(level === 2 ? [2, 1, 0] : [0, 0, 0]);
			expect(shape(font, input).serialize()).toBe(output.serialize());

			input.clear().addCodepoint(sign);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([0x25cc, sign]);
			expect(output.clusters()).toEqual([0, 0]);
			input.setFlags(BufferFlags.DoNotInsertDottedCircle);
			expect(shape(font, input).glyphIds()).toEqual([sign]);
		}
	}
});

test("Sharada reph reordering preserves the consonant's vowel cluster", () => {
	const font = nominal();
	const output = new GlyphBuffer();
	const [sign, base, vowel, next] = [0x111c3, 0x111a5, 0x111b5, 0x11191];
	for (const level of [0, 1, 2] as const) {
		const input = new UnicodeBuffer()
			.addCodepoints([sign, base, vowel, next], 5)
			.setClusterLevel(level);
		shapeInto(font, input, output);
		expect(output.glyphIds()).toEqual([base, sign, vowel, next]);
		expect(output.clusters()).toEqual(
			level === 2 ? [6, 5, 7, 8] : level === 1 ? [5, 5, 7, 8] : [5, 5, 5, 8],
		);
		expect(shape(font, input).serialize()).toBe(output.serialize());
	}
});

test("Newa moves a substituted reph before vowel presentation lookups", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansNewa-Regular.ttf");
	const output = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		const input = new UnicodeBuffer()
			.addCodepoints([0x1142c, 0x11442, 0x1140e, 0x11435])
			.setClusterLevel(level);
		shapeInto(font, input, output);
		const base = level === 2 ? 2 : 0;
		const vowel = level === 0 ? 0 : 3;
		expect(output.serialize()).toBe(
			`[21=${base}+680|400=0+0|60=${vowel}+211|265=${vowel}@-296,284+0]`,
		);
		expect(shape(font, input).serialize()).toBe(output.serialize());
	}
	const input = new UnicodeBuffer()
		.addCodepoints([0x1142c, 0x11442, 0x1140e, 0x11436])
		.setClusterLevel(ClusterLevel.Characters);
	expect(shape(font, input).serialize()).toBe(
		"[414=3+586|21=2@-375,0+305|400=0+0]",
	);
	expect(shape(font, input, { features: [feature("rphf", false)] }).glyphIds())
		.toEqual([51, 73, 61, 21]);
});

test("Pahawh Hmong tone marks need a base after a zero-width space", () => {
	const base = 0x16b06;
	const mark = 0x16b34;
	const circle = 0x25cc;
	const origin = 0x100000005;
	const font = nominal();
	const output = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		for (const boundary of [0x200b, 0x2060, 0xfeff]) {
			const input = new UnicodeBuffer()
				.addCodepoints([base, boundary, mark], origin)
				.setClusterLevel(level);
			const fresh = shape(font, input);
			expect(fresh.glyphIds()).toEqual([base, 0x20, circle, mark]);
			const markCluster =
				origin + (level === ClusterLevel.MonotoneGraphemes ? 1 : 2);
			expect(fresh.clusters()).toEqual([
				origin,
				origin + 1,
				markCluster,
				markCluster,
			]);
			shapeInto(font, input, output);
			expect(output.infos).toEqual(fresh.infos);
			expect(output.positions).toEqual(fresh.positions);
			expect(input.clusters).toEqual([origin, origin + 1, origin + 2]);

			input.setFlags(BufferFlags.RemoveDefaultIgnorables);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([base, circle, mark]);
			expect(output.clusters()).toEqual([origin, markCluster, markCluster]);

			input.setFlags(BufferFlags.PreserveDefaultIgnorables);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([base, boundary, circle, mark]);

			input.setFlags(BufferFlags.DoNotInsertDottedCircle);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([base, 0x20, mark]);
			input.setFlags(BufferFlags.Default);
			expect(shape(nominal(circle), input).glyphIds()).toEqual([
				base,
				0x20,
				mark,
			]);
		}
	}

	for (const separator of [0x20, 0xa0, 0x034f, 0x200c, 0x200d]) {
		const input = new UnicodeBuffer().addCodepoints([base, separator, mark]);
		expect(shape(font, input).infos.map((info) => info.codepoint)).toEqual([
			base,
			separator,
			mark,
		]);
	}

	const orphan = new UnicodeBuffer().addCodepoints([mark, 0x16b30, base]);
	expect(shape(font, orphan).glyphIds()).toEqual([circle, mark, 0x16b30, base]);
});

const pahawhHmongFont = supplemental + "NotoSansPahawhHmong-Regular.ttf";

test.skipIf(!(await Bun.file(pahawhHmongFont).exists()))(
	"Noto Sans Pahawh Hmong attaches a broken tone mark to the added circle",
	async () => {
		const font = await Font.fromFile(pahawhHmongFont);
		const input = new UnicodeBuffer()
			.addCodepoints([0x16b06, 0x200b, 0x16b34])
			.setClusterLevel(ClusterLevel.Characters);
		expect(shape(font, input).serialize()).toBe(
			"[14=0+764|3=1+0|7=2+594|60=2@-297,-175+0]",
		);
	},
);

test("USE starts a new syllable after zero-width word boundaries", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansNewa-Regular.ttf");
	const output = new GlyphBuffer();
	for (const boundary of [0x200b, 0x2060, 0xfeff]) {
		const input = new UnicodeBuffer()
			.addCodepoints([0x11415, boundary, 0x11436], 17)
			.setClusterLevel(ClusterLevel.Characters);
		const fresh = shape(font, input);
		expect(fresh.serialize()).toBe(
			"[28=17+717|3=18+0|61=19+585|6=19@-328,0+266]",
		);
		shapeInto(font, input, output);
		expect(output.infos).toEqual(fresh.infos);
		expect(output.positions).toEqual(fresh.positions);

		input.setFlags(BufferFlags.RemoveDefaultIgnorables);
		shapeInto(font, input, output);
		expect(output.serialize()).toBe(
			"[28=17+717|61=19+585|6=19@-328,0+266]",
		);

		input.setFlags(BufferFlags.DoNotInsertDottedCircle);
		expect(shape(font, input).glyphIds()).toEqual([28, 3, 61]);
	}
});

test("Batak starts another syllable when an above vowel follows a right vowel", () => {
	const [base, right, above, boundary, circle] = [
		0x1bc0, 0x1be7, 0x1be8, 0x200b, 0x25cc,
	];
	const font = nominal();
	const output = new GlyphBuffer();
	const origin = 0x100000005;
	for (const level of [0, 1, 2] as const) {
		const graphemes = level === ClusterLevel.MonotoneGraphemes;
		const input = new UnicodeBuffer()
			.addCodepoints([base, boundary, right, above], origin)
			.setClusterLevel(level);
		const fresh = shape(font, input);
		const rightCluster = origin + (graphemes ? 1 : 2);
		const aboveCluster = origin + (graphemes ? 1 : 3);
		expect(fresh.glyphIds()).toEqual([base, 0x20, circle, right, circle, above]);
		expect(fresh.clusters()).toEqual([
			origin,
			origin + 1,
			rightCluster,
			rightCluster,
			aboveCluster,
			aboveCluster,
		]);
		shapeInto(font, input, output);
		expect(output.infos).toEqual(fresh.infos);
		expect(output.positions).toEqual(fresh.positions);
		expect(input.clusters).toEqual([origin, origin + 1, origin + 2, origin + 3]);

		input.setFlags(BufferFlags.RemoveDefaultIgnorables);
		shapeInto(font, input, output);
		expect(output.glyphIds()).toEqual([base, circle, right, circle, above]);
		expect(output.clusters()).toEqual([
			origin,
			rightCluster,
			rightCluster,
			aboveCluster,
			aboveCluster,
		]);

		input.setFlags(BufferFlags.DoNotInsertDottedCircle);
		expect(shape(font, input).glyphIds()).toEqual([base, 0x20, right, above]);

		expect(
			shape(font, new UnicodeBuffer().addCodepoints([base, right, above])).glyphIds(),
		).toEqual([base, right, circle, above]);
		expect(
			shape(font, new UnicodeBuffer().addCodepoints([base, above, right])).glyphIds(),
		).toEqual([base, above, right]);
		expect(
			shape(font, new UnicodeBuffer().addCodepoints([above, right])).glyphIds(),
		).toEqual([circle, above, right]);
	}
});

const batakFont = supplemental + "NotoSansBatak-Regular.ttf";

test.skipIf(!(await Bun.file(batakFont).exists()))(
	"Noto Sans Batak positions the above vowel on its own dotted circle",
	async () => {
		const font = await Font.fromFile(batakFont);
		const input = new UnicodeBuffer()
			.addCodepoints([0x1bc0, 0x200b, 0x1be7, 0x1be8], 17)
			.setClusterLevel(ClusterLevel.Characters);
		expect(shape(font, input).serialize()).toBe(
			"[9=17+1126|3=18+0|8=19+594|71=19+318|8=20+594|72=20@166,49+0]",
		);
	},
);

for (const [name, base, above, below, attached] of [
	[
		"Hanunoo",
		0x1720,
		0x1732,
		0x1733,
		"[5=17+880|24=18+0|47=19+594|23=19@-14,-112+0]",
	],
	[
		"Buhid",
		0x1740,
		0x1752,
		0x1753,
		"[7=17+828|26=18+0|43=19+594|25=19@-93,0+0]",
	],
	[
		"Tagbanwa",
		0x1760,
		0x1772,
		0x1773,
		"[7=17+805|24=18+0|28=19+594|23=19@-112,-4+0]",
	],
] as const) {
	test(`${name} starts another syllable when an above vowel follows a below vowel`, () => {
		const font = nominal();
		const output = new GlyphBuffer();
		const origin = 0x100000005;
		const circle = 0x25cc;

		for (const level of [0, 1, 2] as const) {
			const input = new UnicodeBuffer()
				.addCodepoints([base, below, above], origin)
				.setClusterLevel(level);
			const third =
				level === ClusterLevel.MonotoneGraphemes ? origin : origin + 2;
			const fresh = shape(font, input);
			expect(fresh.glyphIds()).toEqual([base, below, circle, above]);
			expect(fresh.clusters()).toEqual([
				origin,
				level === ClusterLevel.MonotoneGraphemes ? origin : origin + 1,
				third,
				third,
			]);
			shapeInto(font, input, output);
			expect(output.infos).toEqual(fresh.infos);
			expect(output.positions).toEqual(fresh.positions);
			expect(input.clusters).toEqual([origin, origin + 1, origin + 2]);

			input.setFlags(BufferFlags.DoNotInsertDottedCircle);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([base, below, above]);

			input
				.clear()
				.addCodepoints([base, above, below], origin)
				.setFlags(BufferFlags.Default);
			expect(shape(font, input).glyphIds()).toEqual([base, above, below]);

			input.clear().addCodepoints([base, 0x200b, below, above], origin);
			expect(shape(font, input).glyphIds()).toEqual([
				base,
				0x20,
				circle,
				below,
				circle,
				above,
			]);

			input.setFlags(BufferFlags.RemoveDefaultIgnorables);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([base, circle, below, circle, above]);
		}
	});

	const fontPath = supplemental + `NotoSans${name}-Regular.ttf`;
	test.skipIf(!(await Bun.file(fontPath).exists()))(
		`Noto Sans ${name} attaches the above vowel to its own dotted circle`,
		async () => {
			const font = await Font.fromFile(fontPath);
			const input = new UnicodeBuffer()
				.addCodepoints([base, below, above], 17)
				.setClusterLevel(ClusterLevel.Characters);
			expect(shape(font, input).serialize()).toBe(attached);
		},
	);
}

for (const [script, iso, base, left, right, presentation] of [
	["ahom", "Ahom", 0x11702, 0x11726, 0x11720, "calt"],
	["marc", "Marc", 0x11c74, 0x11cb1, 0x11cb4, "calt"],
	["kawi", "Kawi", 0x11f12, 0x11f3e, 0x11f34, "calt"],
	["kawi", "Kawi", 0x11f12, 0x11f3f, 0x11f34, "calt"],
	["nand", "Nand", 0x119ae, 0x119d2, 0x119d1, "calt"],
	["nand", "Nand", 0x119ae, 0x119e4, 0x119d1, "calt"],
	["diak", "Diak", 0x1190c, 0x11935, 0x11930, "psts"],
	["diak", "Diak", 0x1190c, 0x11937, 0x11930, "psts"],
	["dogr", "Dogr", 0x1180a, 0x1182d, 0x1182c, "calt"],
	["maka", "Maka", 0x11ee0, 0x11ef5, 0x11ef6, "calt"],
	["tutg", "Tutg", 0x11392, 0x113c2, 0x113b8, "psts"],
] as const) {
	test(`${script} U+${left.toString(16)} moves its left vowel before its own consonant`, () => {
		const points = [base, left, right, 0x25cc];
		const digest = new SetDigest();
		digest.add(2);
		const font = {
			glyphId: (cp: number) => points.indexOf(cp) + 1,
			advanceWidth: (id: number) => 100 * id,
			gsub: layout(
				[presentation],
				[
					{
						type: GsubLookupType.Ligature,
						flag: 0,
						digest,
						subtables: [
							{
								coverage: Coverage.format1(Uint16Array.of(2)),
								ligatureSets: [
									{
										ligatures: [{ ligatureGlyph: 5, componentGlyphIds: [1] }],
									},
								],
							},
						],
					},
				],
			),
		} as unknown as Font;
		const origin = 2 ** 32 + 13;
		const output = new GlyphBuffer();
		const disabled = [feature(presentation, false)];
		for (const level of [0, 1, 2] as const) {
			const input = new UnicodeBuffer()
				.addCodepoints([base, base, left, right, base], origin)
				.setClusterLevel(level);
			const fresh = shape(font, input, { features: disabled });
			expect(fresh.glyphIds()).toEqual([1, 2, 1, 3, 1]);
			expect(fresh.clusters()).toEqual([
				origin,
				origin + (level === ClusterLevel.Characters ? 2 : 1),
				origin + 1,
				origin + (level === ClusterLevel.MonotoneGraphemes ? 1 : 3),
				origin + 4,
			]);
			expect(fresh.getTotalAdvance()).toEqual({ x: 800, y: 0 });
			for (const scriptTag of [script, iso]) {
				shapeInto(font, input, output, {
					script: scriptTag,
					features: disabled,
				});
				expect(output.serialize()).toBe(fresh.serialize());
				shapeInto(font, input, output, { script: scriptTag });
				expect(output.glyphIds()).toEqual([1, 5, 3, 1]);
				expect(output.getTotalAdvance()).toEqual({ x: 1000, y: 0 });
			}
			expect(input.codepoints).toEqual([base, base, left, right, base]);
			expect(input.clusters).toEqual([0, 1, 2, 3, 4].map((i) => origin + i));
			expect(fresh.glyphIds()).toEqual([1, 2, 1, 3, 1]);

			input.clear().addCodepoint(left, origin);
			shapeInto(font, input, output, { features: disabled });
			expect(output.glyphIds()).toEqual([2, 4]);
			expect(output.clusters()).toEqual([origin, origin]);
			input.setFlags(BufferFlags.DoNotInsertDottedCircle);
			shapeInto(font, input, output, { features: disabled });
			expect(output.glyphIds()).toEqual([2]);
		}
	});
}

test("Dives Akuru splits a two-part vowel before USE reordering", () => {
	const base = 0x1190c;
	const left = 0x11935;
	const right = 0x11930;
	const both = 0x11938;
	const origin = 2 ** 32 + 86;
	const font = nominal();
	const output = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		const input = new UnicodeBuffer()
			.addCodepoints([base, base, both, base], origin)
			.setClusterLevel(level);
		const fresh = shape(font, input);
		expect(fresh.glyphIds()).toEqual([base, left, base, right, base]);
		expect(shape(nominal(right), input).glyphIds()).toEqual([
			base,
			base,
			both,
			base,
		]);
		expect(fresh.clusters()).toEqual([
			origin,
			origin + (level === ClusterLevel.Characters ? 2 : 1),
			origin + 1,
			origin + (level === ClusterLevel.Characters ? 2 : 1),
			origin + 3,
		]);
		shapeInto(font, input, output, { script: "Diak" });
		expect(output.serialize()).toBe(fresh.serialize());
		expect(input.codepoints).toEqual([base, base, both, base]);

		input.clear().addCodepoints([base, left, right], origin);
		shapeInto(font, input, output, { script: "diak" });
		expect(output.glyphIds()).toEqual([left, base, right]);
	}
});

test("Tulu-Tigalari moves both parts of the AI vowel before the consonant", () => {
	const base = 0x11392;
	const ee = 0x113c2;
	const ai = 0x113c5;
	const origin = 2 ** 32 + 86;
	const font = nominal();
	const output = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		const input = new UnicodeBuffer()
			.addCodepoints([base, base, ai, base], origin)
			.setClusterLevel(level);
		const fresh = shape(font, input);
		expect(fresh.glyphIds()).toEqual([base, ee, ee, base, base]);
		const movingCluster = origin + (level === ClusterLevel.Characters ? 2 : 1);
		expect(fresh.clusters()).toEqual([
			origin,
			movingCluster,
			movingCluster,
			origin + 1,
			origin + 3,
		]);
		shapeInto(font, input, output, { script: "Tutg" });
		expect(output.serialize()).toBe(fresh.serialize());
		expect(input.codepoints).toEqual([base, base, ai, base]);
	}
});

test("a Tulu-Tigalari conjoiner still stops a left vowel after a single substitution", () => {
	const base = 0x113b4;
	const conjoiner = 0x113d0;
	const following = 0x113a1;
	const vowel = 0x113c2;
	const points = [base, conjoiner, following, vowel];
	const digest = new SetDigest();
	digest.add(2);
	const font = {
		glyphId: (cp: number) => points.indexOf(cp) + 1,
		advanceWidth: () => 100,
		gsub: layout(
			["ccmp"],
			[
				{
					type: GsubLookupType.Single,
					flag: 0,
					digest,
					subtables: [
						{
							format: 1,
							coverage: Coverage.format1(Uint16Array.of(2)),
							deltaGlyphId: 3,
						},
					],
				},
			],
		),
	} as unknown as Font;
	const origin = 2 ** 32 + 86;
	const output = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		const input = new UnicodeBuffer()
			.addCodepoints(points, origin)
			.setClusterLevel(level);
		const fresh = shape(font, input);
		expect(fresh.glyphIds()).toEqual([1, 5, 4, 3]);
		expect(fresh.clusters()).toEqual([
			origin,
			origin + (level === ClusterLevel.MonotoneGraphemes ? 0 : 1),
			origin + (level === ClusterLevel.Characters ? 3 : 2),
			origin + 2,
		]);
		shapeInto(font, input, output, {
			script: "tutg",
			features: [feature("ccmp", false)],
		});
		expect(output.glyphIds()).toEqual([1, 2, 4, 3]);
		expect(input.codepoints).toEqual(points);
		expect(fresh.glyphIds()).toEqual([1, 5, 4, 3]);
	}
});

for (const [script, text, nominalMark, adjustment, markType] of [
	["cham", [0xaa0c, 0xaa29, 0xaa0f], 0, -210, GposLookupType.MarkToBase],
	["sidd", [0x1158f, 0x115b3, 0x11590], 70, 120, GposLookupType.MarkToBase],
	["sidd", [0x1158f, 0x115b3, 0x11590], 0, 120, GposLookupType.MarkToLigature],
] as const) {
	test(`${script} preserves a mark's GPOS advance adjustment through attachment type ${markType}`, () => {
		const baseCoverage = Coverage.format1(Uint16Array.of(1));
		const markCoverage = Coverage.format1(Uint16Array.of(2));
		const pairDigest = new SetDigest();
		pairDigest.addCoverage(baseCoverage);
		const markDigest = new SetDigest();
		markDigest.addCoverage(markCoverage);
		const baseAnchor = { xCoordinate: 530, yCoordinate: 70 };
		const glyphs: readonly number[] = text;
		const data = {
			glyphId: (cp: number) => glyphs.indexOf(cp) + 1,
			advanceWidth: (id: number) => [500, nominalMark, 600][id - 1] ?? 0,
			gdef: {
				glyphClassDef: ClassDef.format1(
					1,
					Uint16Array.of(
						markType === GposLookupType.MarkToBase
							? GlyphClass.Base
							: GlyphClass.Ligature,
						GlyphClass.Mark,
						GlyphClass.Base,
					),
				),
			},
		};
		const font = {
			...data,
			gpos: layout(
				["kern", "mark"],
				[
					{
						type: GposLookupType.Pair,
						flag: 0,
						digest: pairDigest,
						subtables: [
							{
								format: 1,
								coverage: baseCoverage,
								valueFormat1: 0,
								valueFormat2: 4,
								pairSets: [
									{
										pairValueRecords: [
											{
												secondGlyph: 2,
												value1: {},
												value2: { xAdvance: adjustment },
											},
										],
									},
								],
							},
						],
					},
					{
						type: markType,
						flag: 0,
						digest: markDigest,
						subtables: [
							{
								markCoverage,
								markClassCount: 1,
								markArray: {
									markRecords: [
										{
											markClass: 0,
											markAnchor: { xCoordinate: 0, yCoordinate: 0 },
										},
									],
								},
								...(markType === GposLookupType.MarkToBase
									? { baseCoverage, baseArray: [{ baseAnchors: [baseAnchor] }] }
									: {
											ligatureCoverage: baseCoverage,
											ligatureArray: [
												{
													componentRecords: [{ ligatureAnchors: [baseAnchor] }],
												},
											],
										}),
							},
						],
					},
				],
			),
		} as unknown as Font;
		const aat = { ...data, morx: { chains: [] } } as unknown as Font;
		const output = new GlyphBuffer();
		const origin = 2 ** 32 + 88;
		for (const level of [0, 1, 2] as const) {
			const input = new UnicodeBuffer()
				.addCodepoints([...text], origin)
				.setClusterLevel(level);
			for (const [kern, mark] of [
				[false, false],
				[true, false],
				[true, true],
				[false, true],
			] as const) {
				const options = {
					features: [feature("kern", kern), feature("mark", mark)],
				};
				const fresh = shape(font, input, options);
				shapeInto(font, input, output, { ...options, script });
				expect(output.glyphIds()).toEqual([1, 2, 3]);
				expect(output.clusters()).toEqual([
					origin,
					level === ClusterLevel.MonotoneGraphemes ? origin : origin + 1,
					origin + 2,
				]);
				expect(output.positions.map((pos) => pos.xAdvance)).toEqual([
					500,
					kern ? adjustment : 0,
					600,
				]);
				expect(output.positions.map((pos) => pos.xOffset)).toEqual([
					0,
					mark ? 30 : 0,
					0,
				]);
				expect(output.positions.map((pos) => pos.yOffset)).toEqual([
					0,
					mark ? 70 : 0,
					0,
				]);
				expect(output.infos).toEqual(fresh.infos);
				expect(output.positions).toEqual(fresh.positions);
			}
			const aatRun = shape(aat, input, { features: [feature("mark", false)] });
			expect(aatRun.positions.map((pos) => pos.xAdvance)).toEqual([
				500,
				nominalMark,
				600,
			]);
		}
	});
}
