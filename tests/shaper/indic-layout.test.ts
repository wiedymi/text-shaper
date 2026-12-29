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
import { ClassDef } from "../../src/layout/structures/class-def.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";
import { feature } from "../../src/shaper/features.ts";
import { createShapePlan } from "../../src/shaper/shape-plan.ts";
import { tag } from "../../src/types.ts";

function layout(script: string, modern: string, features: string[]) {
	return {
		scriptList: {
			scripts: [script, modern].map((name, i) => ({
				scriptTag: tag(name),
				script: {
					defaultLangSys: {
						requiredFeatureIndex: 0xffff,
						featureIndices: i ? [1, 2] : [0],
					},
					langSysRecords: [],
				},
			})),
		},
		featureList: {
			features: features.map((name, i) => ({
				featureTag: tag(name),
				feature: { lookupListIndices: [i] },
			})),
		},
		lookups: [{}, {}, {}],
	};
}

for (const [script, modern] of [
	["beng", "bng2"],
	["guru", "gur2"],
	["gujr", "gjr2"],
	["orya", "ory2"],
	["taml", "tml2"],
	["telu", "tel2"],
	["knda", "knd2"],
	["mlym", "mlm2"],
] as const) {
	test(`${script} prefers ${modern} and uses Indic features in script order`, () => {
		const gsub = layout(script, modern, ["pres", "psts", "akhn"]);
		const gpos = layout(script, modern, ["dist", "abvm", "blwm"]);
		const font = { gsub, gpos } as unknown as Font;
		const plan = createShapePlan(font, script, null, "ltr");
		expect(plan.gsubLookups.map((item) => item.index)).toEqual([2, 1]);
		expect(plan.gposLookups.map((item) => item.index)).toEqual([1, 2]);

		const custom = createShapePlan(font, script, null, "ltr", [
			feature("akhn", false),
			feature("abvm", false),
		]);
		expect(custom.gsubLookups.map((item) => item.index)).toEqual([1]);
		expect(custom.gposLookups.map((item) => item.index)).toEqual([2]);

		gsub.scriptList.scripts.pop();
		gpos.scriptList.scripts.pop();
		const classic = createShapePlan(
			{ gsub, gpos } as unknown as Font,
			script,
			null,
			"ltr",
		);
		expect(classic.gsubLookups.map((item) => item.index)).toEqual([0]);
		expect(classic.gposLookups.map((item) => item.index)).toEqual([0]);
	});
}

const tamil = "/System/Library/Fonts/Supplemental/Tamil Sangam MN.ttc";
test.skipIf(!(await Bun.file(tamil).exists()))(
	"Tamil Sangam applies post-base substitutions in a reused buffer",
	async () => {
		const font = await Font.fromFile(tamil);
		const input = new UnicodeBuffer().addStr("கி");
		const output = new GlyphBuffer();
		// hb-shape --script=taml --no-glyph-names, with and without psts
		shapeInto(font, input, output);
		expect(output.glyphIds()).toEqual([495]);
		shapeInto(font, input, output, { features: [feature("psts", false)] });
		expect(output.glyphIds()).toEqual([445, 1226]);
		shapeInto(font, input, output, { script: "taml" });
		expect(output.glyphIds()).toEqual([495]);
	},
);

const gujarati = "/System/Library/Fonts/KohinoorGujarati.ttc";
test.skipIf(!(await Bun.file(gujarati).exists()))(
	"Kohinoor Gujarati attaches u below ka",
	async () => {
		const font = await Font.fromFile(gujarati);
		const output = shape(font, new UnicodeBuffer().addStr("કુ"));
		expect(output.positions[1]).toMatchObject({
			xAdvance: 0,
			xOffset: -139,
			yOffset: -46,
		});
	},
);

function nominalFont(missing?: number) {
	return {
		glyphId: (cp: number) => (cp === missing ? 0 : cp),
		advanceWidth: () => 100,
	} as unknown as Font;
}

function indicRephFont(
	script: string,
	modern: string,
	ra: number,
	components: number[],
): Font {
	const font = nominalFont();
	const gsub = layout(script, modern, ["rphf", "rphf"]);
	const coverage = Coverage.format1(Uint16Array.of(ra));
	const digest = new SetDigest();
	digest.addCoverage(coverage);
	const lookup = {
		type: GsubLookupType.Ligature,
		flag: 0,
		digest,
		subtables: [
			{
				coverage,
				ligatureSets: [
					{ ligatures: [{ ligatureGlyph: 9, componentGlyphIds: components }] },
				],
			},
		],
	};
	gsub.lookups[0] = gsub.lookups[1] = lookup;
	return Object.assign(font, { gsub });
}

test("Gujarati reph uses the selected ligature and preserves source indices", () => {
	const font = indicRephFont("gujr", "gjr2", 0xab0, [0xacd]);
	const unmatched = indicRephFont("gujr", "gjr2", 0xab0, [0x94d]);
	const origin = 2 ** 32 + 7;
	const output = new GlyphBuffer();
	for (const script of [undefined, "gujr", "gjr2"]) {
		for (const level of [0, 1, 2] as const) {
			const input = new UnicodeBuffer()
				.addStr("ર્ક", origin)
				.setClusterLevel(level);
			const enabled = shape(font, input, { script });
			shapeInto(font, input, output, { script });
			expect(output.infos).toEqual(enabled.infos);
			expect(output.positions).toEqual(enabled.positions);
			expect(enabled.glyphIds()).toEqual([0xa95, 9]);
			expect(enabled.clusters()).toEqual([
				origin + (level === 2 ? 2 : 0),
				origin,
			]);

			const disabled = shape(font, input, {
				script,
				features: [feature("rphf", false)],
			});
			for (const run of [disabled, shape(unmatched, input, { script })]) {
				expect(run.glyphIds()).toEqual([0xab0, 0xacd, 0xa95]);
				expect(run.clusters()).toEqual([
					origin,
					origin + Number(level !== 0),
					origin + 2,
				]);
			}

			for (const joiner of [0x200c, 0x200d]) {
				const joined = new UnicodeBuffer().addStr(
					String.fromCodePoint(0xab0, 0xacd, joiner, 0xa95),
				);
				expect(shape(font, joined, { script }).glyphIds()).toEqual([
					0xab0, 0xacd, 0x20, 0xa95,
				]);
			}
			expect(
				shape(font, new UnicodeBuffer().addStr("ર્"), { script }).glyphIds(),
			).toEqual([0xab0, 0xacd]);
			expect(input.codepoints).toEqual([0xab0, 0xacd, 0xa95]);
			expect(input.clusters).toEqual([origin, origin + 1, origin + 2]);
		}
	}
});

test.skipIf(!(await Bun.file(gujarati).exists()))(
	"Kohinoor Gujarati shapes reph and its vowel forms",
	async () => {
		const font = await Font.fromFile(gujarati);
		// HarfBuzz 15.0.0, face 0, glyphs with clusters, advances and offsets.
		const cases: [string, number[][]][] = [
			[
				"પ્રાર્થના",
				[
					[140, 0, 606, 0, 0],
					[20, 0, 295, 0, 0],
					[51, 4, 703, 0, 0],
					[98, 4, 0, 0, 0],
					[54, 7, 590, 0, 0],
					[20, 7, 295, 0, 0],
				],
			],
			[
				"કર્મ",
				[
					[35, 0, 605, 0, 0],
					[59, 1, 634, 0, 0],
					[98, 1, 0, 0, 0],
				],
			],
			[
				"ર્કિ",
				[
					[458, 0, 295, 0, 0],
					[35, 0, 605, 0, 0],
					[492, 0, 0, -233, 0],
				],
			],
			[
				"ર્કુ",
				[
					[35, 0, 605, 0, 0],
					[23, 0, 0, -139, -46],
					[98, 0, 0, -135, 0],
				],
			],
			[
				"ર્કં",
				[
					[35, 0, 605, 0, 0],
					[490, 0, 0, -135, 0],
				],
			],
		];
		for (const [text, rows] of cases) {
			for (const script of [undefined, "gujr", "gjr2"]) {
				const input = new UnicodeBuffer().addStr(text);
				const run = shape(font, input, { script });
				expect(
					run.infos.map((info, i) => {
						const { xAdvance, xOffset, yOffset } = run.positions[i]!;
						return [info.glyphId, info.cluster, xAdvance, xOffset, yOffset];
					}),
				).toEqual(rows);
			}
		}
	},
);

test("Odia i follows the base and e moves before it", () => {
	const input = new UnicodeBuffer().addStr("କିକେ");
	const run = shape(nominalFont(), input);
	expect(run.glyphIds()).toEqual([0xb15, 0xb3f, 0xb47, 0xb15]);
	expect(run.clusters()).toEqual([0, 0, 2, 2]);
});

const odia = "/System/Library/Fonts/NotoSansOriya.ttc";
test.skipIf(!(await Bun.file(odia).exists()))(
	"Noto Sans Oriya anchors the i sign over the base",
	async () => {
		const font = await Font.fromFile(odia);
		const output = shape(font, new UnicodeBuffer().addStr("କି"));
		expect(output.glyphIds()).toEqual([19, 56]);
		expect(output.positions[1]).toMatchObject({ xAdvance: 0, xOffset: -15 });
	},
);

for (const [text, expected] of [
	["কো", [0x9c7, 0x995, 0x9be]],
	["কৌ", [0x9c7, 0x995, 0x9d7]],
	["କୈ", [0xb47, 0xb15, 0xb56]],
	["କୋ", [0xb47, 0xb15, 0xb3e]],
	["କୌ", [0xb47, 0xb15, 0xb57]],
	["கொ", [0xbc6, 0xb95, 0xbbe]],
	["கோ", [0xbc7, 0xb95, 0xbbe]],
	["கௌ", [0xbc6, 0xb95, 0xbd7]],
	["కై", [0xc15, 0xc46, 0xc56]],
	["ಕೀ", [0xc95, 0xcbf, 0xcd5]],
	["ಕೇ", [0xc95, 0xcc6, 0xcd5]],
	["ಕೈ", [0xc95, 0xcc6, 0xcd6]],
	["ಕೊ", [0xc95, 0xcc6, 0xcc2]],
	["ಕೋ", [0xc95, 0xcc6, 0xcc2, 0xcd5]],
	["കൊ", [0xd46, 0xd15, 0xd3e]],
	["കോ", [0xd47, 0xd15, 0xd3e]],
	["കൌ", [0xd46, 0xd15, 0xd57]],
] as const) {
	test(`Indic vowel components in ${text} keep the source sign's index`, () => {
		const font = nominalFont();
		const output = new GlyphBuffer();
		const left = expected[0] !== text.charCodeAt(0);
		for (const level of [0, 1, 2] as const) {
			const input = new UnicodeBuffer().addStr(text, 7).setClusterLevel(level);
			const run = shape(font, input);
			shapeInto(font, input, output);
			expect(run.glyphIds()).toEqual([...expected]);
			expect(run.clusters()).toEqual(
				expected.map((_, i) =>
					!level || (left && level === 1 && i === 0) || i === Number(left)
						? 7
						: 8,
				),
			);
			expect(output.infos).toEqual(run.infos);
			expect(output.positions).toEqual(run.positions);
			expect(input.clusters).toEqual([7, 8]);
		}
	});
}

test("split vowels need all components and leave independent Tamil au intact", () => {
	const font = nominalFont(0xbbe);
	const input = new UnicodeBuffer().addStr("கொஔகௌ");
	expect(shape(font, input).glyphIds()).toEqual([
		0xb95, 0xbca, 0xb94, 0xbc6, 0xb95, 0xbd7,
	]);
});

test.skipIf(!(await Bun.file(tamil).exists()))(
	"Tamil Sangam uses the same forms for both spellings of ko",
	async () => {
		const font = await Font.fromFile(tamil);
		for (const text of ["கொ", "கொ"]) {
			const run = shape(font, new UnicodeBuffer().addStr(text));
			expect(run.glyphIds()).toEqual([1229, 445, 1225]);
			expect(run.positions.map((p) => p.xAdvance)).toEqual([1524, 1459, 1029]);
		}
	},
);

const bengali = "/System/Library/Fonts/KohinoorBangla.ttc";
test.skipIf(!(await Bun.file(bengali).exists()))(
	"Bengali uses init only on a word's first left vowel",
	async () => {
		const font = await Font.fromFile(bengali);
		const input = new UnicodeBuffer().addStr("কেকে কে ককে।কে");
		const output = new GlyphBuffer();
		for (const enabled of [true, false, true]) {
			shapeInto(font, input, output, {
				features: enabled ? [] : [feature("init", false)],
			});
			const initial = enabled ? 499 : 27;
			expect(output.glyphIds()).toEqual([
				initial,
				32,
				27,
				32,
				3,
				initial,
				32,
				3,
				32,
				27,
				32,
				99,
				initial,
				32,
			]);
		}
	},
);

test.skipIf(!(await Bun.file(bengali).exists()))(
	"Bengali post-base ya keeps the preceding consonant whole",
	async () => {
		const font = await Font.fromFile(bengali);
		const input = new UnicodeBuffer().addStr("হ্যালো");
		const run = shape(font, input);
		expect(run.glyphIds()).toEqual([63, 108, 18, 27, 59, 18]);
		expect(run.clusters()).toEqual([0, 0, 0, 4, 4, 4]);
		const disabled = shape(font, input, { features: [feature("pstf", false)] });
		expect(disabled.glyphIds().slice(0, 3)).toEqual([141, 57, 18]);
	},
);

test("Tamil places the left vowel after a visible virama", () => {
	const input = new UnicodeBuffer().addStr("ன்னை");
	const run = shape(nominalFont(), input);
	expect(run.glyphIds()).toEqual([0xba9, 0xbcd, 0xbc8, 0xba9]);
	expect(run.clusters()).toEqual([0, 0, 2, 2]);
});

test.skipIf(!(await Bun.file(tamil).exists()))(
	"Tamil Sangam keeps a joined ksha together but places ai after a visible virama",
	async () => {
		const font = await Font.fromFile(tamil);
		const run = shape(font, new UnicodeBuffer().addStr("சென்னை"));
		expect(run.glyphIds()).toEqual([1229, 447, 480, 1231, 454]);
		expect(run.clusters()).toEqual([0, 0, 2, 4, 4]);
		const ksha = new UnicodeBuffer().addStr("க்ஷெ");
		expect(shape(font, ksha).glyphIds()).toEqual([1229, 490]);
		expect(
			shape(font, ksha, { features: [feature("akhn", false)] }).glyphIds(),
		).toEqual([488, 1229, 465]);
	},
);

for (const [path, text, glyphs] of [
	[bengali, "ক্কো", [499, 149, 18]],
	[tamil, "க்ஷொ", [1229, 490, 1225]],
] as const) {
	test.skipIf(!(await Bun.file(path).exists()))(
		`split vowel in ${text} merges both halves only at grapheme level`,
		async () => {
			const font = await Font.fromFile(path);
			const input = new UnicodeBuffer().addStr(text);
			for (const [level, indices] of [
				[0, [0, 0, 0]],
				[1, [0, 0, 3]],
				[2, [3, 0, 3]],
			] as const) {
				const run = shape(font, input.setClusterLevel(level));
				expect(run.glyphIds()).toEqual([...glyphs]);
				expect(run.clusters()).toEqual([...indices]);
			}
		},
	);
}

const telugu = "/System/Library/Fonts/KohinoorTelugu.ttc";
test.skipIf(!(await Bun.file(telugu).exists()))(
	"Telugu vowels reach their base before subscript ra",
	async () => {
		const font = await Font.fromFile(telugu);
		const input = new UnicodeBuffer().addStr("ప్రే");
		const run = shape(font, input);
		expect(run.glyphIds()).toEqual([426, 134]);
		expect(run.positions[1]).toMatchObject({ xOffset: -389, yOffset: 32 });
		const disabled = shape(font, input, { features: [feature("blwf", false)] });
		expect(disabled.glyphIds()).toEqual([167, 432]);
	},
);

test.skipIf(!(await Bun.file(telugu).exists()))(
	"the Telugu subscript ka keeps its spacing after replacing a virama",
	async () => {
		const font = await Font.fromFile(telugu);
		const output = shape(font, new UnicodeBuffer().addStr("క్క"));
		expect(output.glyphIds()).toEqual([37, 108]);
		expect(output.positions.map((p) => p.xAdvance)).toEqual([516, 304]);
	},
);

const kannada = "/System/Library/Fonts/NotoSansKannada.ttc";
test.skipIf(!(await Bun.file(kannada).exists()))(
	"Kannada positions the long o length mark after the subscript consonant",
	async () => {
		const font = await Font.fromFile(kannada);
		const input = new UnicodeBuffer().addStr("ಕ್ಕೋ");
		const out = new GlyphBuffer();
		shapeInto(font, input, out);
		expect(out.glyphIds()).toEqual([239, 63, 95, 73]);
		expect(out.clusters()).toEqual([0, 0, 0, 0]);
		expect(out.positions.map((p) => p.xAdvance)).toEqual([526, 680, 102, 368]);
	},
);

test.skipIf(!(await Bun.file(bengali).exists()))(
	"Bengali moves below-base u before post-base ya and keeps split o together",
	async () => {
		const font = await Font.fromFile(bengali);
		const u = shape(font, new UnicodeBuffer().addStr("ক্যু"));
		expect(u.glyphIds()).toEqual([32, 494, 108]);
		expect(u.positions[1]).toMatchObject({ xOffset: -292, yOffset: -10 });
		const o = shape(font, new UnicodeBuffer().addStr("ক্যো"));
		expect(o.clusters()).toEqual([0, 0, 0, 0]);
	},
);

// One below-base or post-base form, with a positive advance like Telugu ka.
for (const [script, text, ids] of [
	["beng", "ক্যু", [0x995, 0x9c1, 9]],
	["telu", "క్కా", [0xc15, 0xc3e, 9]],
	["knda", "ಕ್ಕೋ", [0xc95, 0xcc6, 0xcc2, 9, 0xcd5]],
] as const) {
	test(`${script} puts a dependent vowel before a supported consonant form`, () => {
		const font = nominalFont();
		Object.defineProperty(font, "gdef", {
			value: {
				glyphClassDef: ClassDef.format1(9, Uint16Array.of(GlyphClass.Mark)),
			},
		});
		const plan = createShapePlan(font, script, null, "ltr");
		const coverage = Coverage.format1(Uint16Array.of(text.charCodeAt(1)));
		const digest = new SetDigest();
		digest.addCoverage(coverage);
		const ligature = {
			ligatureGlyph: 9,
			componentGlyphIds: [text.charCodeAt(2)],
		};
		plan.gsubLookups = [
			{
				index: 0,
				lookup: {
					type: GsubLookupType.Ligature,
					flag: 0,
					digest,
					subtables: [{ coverage, ligatureSets: [{ ligatures: [ligature] }] }],
				},
			},
		];
		plan.gposLookups = [
			{
				index: 0,
				lookup: {
					type: GposLookupType.Single,
					flag: 0,
					digest,
					subtables: [
						{ format: 1, coverage, valueFormat: 4, value: { xAdvance: 10 } },
					],
				},
			},
		];
		const input = new UnicodeBuffer().addStr(text);
		const run = shape(font, input);
		expect(run.glyphIds()).toEqual([...ids]);
		expect(run.clusters()).toEqual(ids.map(() => 0));
		expect(run.positions[run.glyphIds().indexOf(9)]!.xAdvance).toBe(100);
	});
}

for (const { script, modern, ra, halant, base, vowel, rephFirst } of [
	{
		script: "orya",
		modern: "ory2",
		ra: 0xb30,
		halant: 0xb4d,
		base: 0xb15,
		vowel: 0xb3e,
		rephFirst: true,
	},
	{
		script: "knda",
		modern: "knd2",
		ra: 0xcb0,
		halant: 0xccd,
		base: 0xc95,
		vowel: 0xcbf,
		rephFirst: false,
	},
	{
		script: "telu",
		modern: "tel2",
		ra: 0xc30,
		halant: 0xc4d,
		base: 0xc15,
		vowel: 0xc3f,
		rephFirst: false,
	},
]) {
	test(`${script} uses the selected reph form and its script's order`, () => {
		const prefix = script === "telu" ? [ra, halant, 0x200d] : [ra, halant];
		const text = String.fromCodePoint(...prefix, base, vowel);
		const font = indicRephFont(script, modern, ra, prefix.slice(1));
		const unmatched = indicRephFont(script, modern, ra, [0x94d]);
		const origin = 2 ** 32 + 7;
		const output = new GlyphBuffer();
		for (const request of [undefined, script, modern]) {
			for (const level of [0, 1, 2] as const) {
				const input = new UnicodeBuffer()
					.addStr(text, origin)
					.setClusterLevel(level);
				const run = shape(font, input, { script: request });
				expect(run.glyphIds()).toEqual(
					rephFirst ? [base, 9, vowel] : [base, vowel, 9],
				);
				const baseSource = origin + (level === 2 ? prefix.length : 0);
				const vowelSource =
					origin +
					(level === 2 || (level === 1 && rephFirst) ? prefix.length + 1 : 0);
				expect(run.clusters()).toEqual(
					rephFirst
						? [baseSource, origin, vowelSource]
						: [baseSource, vowelSource, origin],
				);
				shapeInto(font, input, output, { script: request });
				expect(output.infos).toEqual(run.infos);
				expect(output.positions).toEqual(run.positions);
				expect(input.codepoints).toEqual([...prefix, base, vowel]);
				expect(input.clusters).toEqual([...text].map((_, i) => origin + i));

				const disabled = shape(font, input, {
					script: request,
					features: [feature("rphf", false)],
				});
				expect(disabled.infos).toEqual(
					shape(unmatched, input, { script: request }).infos,
				);
			}

			for (const joiner of script === "telu" ? [0, 0x200c] : [0x200c, 0x200d]) {
				const controls = [ra, halant, ...(joiner ? [joiner] : []), base];
				const input = new UnicodeBuffer().addStr(
					String.fromCodePoint(...controls),
				);
				expect(shape(font, input, { script: request }).glyphIds()).toEqual([
					ra,
					halant,
					...(joiner ? [0x20] : []),
					base,
				]);
			}
			const terminal = new UnicodeBuffer().addStr(
				String.fromCodePoint(...prefix),
			);
			expect(shape(font, terminal, { script: request }).glyphIds()).toEqual(
				script === "telu" ? [9] : prefix,
			);
		}
	});
}

for (const { path, script, modern, cases } of [
	{
		path: "/System/Library/Fonts/NotoSansOriya.ttc",
		script: "orya",
		modern: "ory2",
		cases: [
			[
				"କର୍ମ",
				[
					[19, 0, 1354, 0, 0],
					[43, 1, 1327, 0, 0],
					[128, 1, 0, 0, 0],
				],
			],
			[
				"ର୍କି",
				[
					[19, 0, 1354, 0, 0],
					[253, 0, 0, -15, 0],
				],
			],
			[
				"ର୍କୋ",
				[
					[62, 0, 924, 0, 0],
					[19, 0, 1354, 0, 0],
					[128, 0, 0, 0, 0],
					[55, 0, 387, 0, 0],
				],
			],
			[
				"ର୍କ୍",
				[
					[292, 0, 1354, 0, 0],
					[128, 0, 0, 0, 0],
				],
			],
			[
				"ର୍କ୍ମ",
				[
					[19, 0, 1354, 0, 0],
					[128, 0, 0, 0, 0],
					[152, 0, 0, -225, 0],
				],
			],
			[
				"ର୍କ୍ମି",
				[
					[19, 0, 1354, 0, 0],
					[253, 0, 0, -15, 0],
					[152, 0, 0, -225, 0],
				],
			],
			[
				"ର୍କା",
				[
					[19, 0, 1354, 0, 0],
					[128, 0, 0, 0, 0],
					[55, 0, 387, 0, 0],
				],
			],
			[
				"ର୍କୁ",
				[
					[19, 0, 1354, 0, 0],
					[128, 0, 0, 0, 0],
					[58, 0, 0, -225, 0],
				],
			],
		],
	},
	{
		path: "/System/Library/Fonts/NotoSansKannada.ttc",
		script: "knda",
		modern: "knd2",
		cases: [
			[
				"ಕರ್ಮ",
				[
					[22, 0, 526, 0, 0],
					[46, 1, 1103, 0, 0],
					[92, 1, 546, 0, 0],
				],
			],
			[
				"ರ್ಕಿ",
				[
					[205, 0, 522, 0, 0],
					[92, 0, 546, 0, 0],
				],
			],
			[
				"ರ್ಕೋ",
				[
					[239, 0, 526, 0, 0],
					[63, 0, 680, 0, 0],
					[73, 0, 368, 0, 0],
					[92, 0, 546, 0, 0],
				],
			],
		],
	},
	{
		path: "/System/Library/Fonts/KohinoorTelugu.ttc",
		script: "telu",
		modern: "tel2",
		cases: [
			[
				"ర్‍కి",
				[
					[221, 0, 516, 0, 0],
					[107, 0, 568, 0, 0],
				],
			],
			[
				"ర్‍క",
				[
					[37, 0, 516, 0, 0],
					[107, 0, 568, 0, 0],
				],
			],
			["ర్‍", [[107, 0, 568, 0, 0]]],
			[
				"ర్క",
				[
					[63, 0, 621, 0, 0],
					[108, 0, 304, 0, 0],
				],
			],
			[
				"ర్‌కి",
				[
					[173, 0, 621, 0, 0],
					[3, 2, 0, 0, 0],
					[221, 3, 516, 0, 0],
				],
			],
		],
	},
] satisfies {
	path: string;
	script: string;
	modern: string;
	cases: [string, number[][]][];
}[]) {
	test.skipIf(!(await Bun.file(path).exists()))(
		`${script} reph matches native glyphs, advances and placement`,
		async () => {
			const font = await Font.fromFile(path);
			for (const [text, rows] of cases) {
				for (const request of [undefined, script, modern]) {
					const run = shape(font, new UnicodeBuffer().addStr(text), {
						script: request,
					});
					expect(
						run.infos.map((info, i) => {
							const { xAdvance, xOffset, yOffset } = run.positions[i]!;
							return [info.glyphId, info.cluster, xAdvance, xOffset, yOffset];
						}),
					).toEqual(rows);
				}
			}
		},
	);
}
