import { expect, test } from "bun:test";
import { GposLookupType } from "../../src/font/tables/gpos.ts";
import {
	BufferFlags,
	ClusterLevel,
	Direction,
	Face,
	Font,
	feature,
	GlyphBuffer,
	shape,
	shapeInto,
	tag,
	UnicodeBuffer,
} from "../../src/index.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";

const inter = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");

test("TTB uses vertical advances, origins and no horizontal kerning", () => {
	const input = new UnicodeBuffer().addStr("AV").setDirection(Direction.TTB);
	const output = new GlyphBuffer();
	for (const direction of [Direction.TTB, Direction.LTR, Direction.TTB]) {
		input.setDirection(direction);
		shapeInto(inter, input, output);
		expect(output.serialize()).toBe(
			direction === Direction.TTB
				? "[2=0@-706,-1984+0,-2478|456=1@-706,-1984+0,-2478]"
				: "[2=0+1273|456=1+1413]",
		);
		expect(shape(inter, input).positions).toEqual(output.positions);
	}
	const horizontal = shape(inter, input, { direction: "ltr" });
	expect(horizontal.direction).toBe(Direction.LTR);
	expect(horizontal.getTotalAdvance()).toEqual({ x: 2686, y: 0 });
});

test("TTB reads a shared advance height and trailing top bearings from vmtx", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansCoptic-Regular.ttf");
	const topSideBearings = new Array(font.numGlyphs - 1).fill(0);
	topSideBearings[32] = 61;
	Object.defineProperty(font, "vmtx", {
		value: {
			vMetrics: [{ advanceHeight: 1100, topSideBearing: 0 }],
			topSideBearings,
		},
	});
	const input = new UnicodeBuffer().addStr("Ⲁ").setDirection(Direction.TTB);
	// Glyph 33 has x advance 633 and yMax 714.
	expect(shape(font, input).serialize()).toBe("[33=0@-316,-775+0,-1100]");
});

test("the vertical origin of a CFF2 glyph uses VORG when present", async () => {
	const font = await Font.fromFile("tests/fixtures/AdobeVFPrototype.otf");
	Object.defineProperties(font, {
		vmtx: {
			value: {
				vMetrics: [{ advanceHeight: 1050, topSideBearing: 12 }],
				topSideBearings: new Array(font.numGlyphs - 1).fill(12),
			},
		},
		vorg: {
			value: {
				defaultVertOriginY: 830,
				vertOriginYMetrics: [{ glyphIndex: 34, vertOriginY: 920 }],
			},
		},
	});
	const input = new UnicodeBuffer().addStr("AV").setDirection(Direction.TTB);
	expect(shape(font, input).serialize()).toBe(
		"[34=0@-331,-920+0,-1050|55=1@-337,-830+0,-1050]",
	);
});

test("without VORG the vertical origin uses the varied CFF2 outline", async () => {
	const font = await Font.fromFile("tests/fixtures/AdobeVFPrototype.otf");
	Object.defineProperty(font, "vmtx", {
		value: {
			vMetrics: [{ advanceHeight: 1050, topSideBearing: 12 }],
			topSideBearings: new Array(font.numGlyphs - 1).fill(12),
		},
	});
	const face = new Face(font);
	const defaultWeight = face.getAxisValue("wght")!;
	const input = new UnicodeBuffer().addStr("Aa").setDirection(Direction.TTB);
	const output = new GlyphBuffer();
	for (const weight of [defaultWeight, 900, defaultWeight, 900]) {
		face.setVariations({ wght: weight });
		shapeInto(face, input, output);
		// FontTools ymax for A/a is 675/487 by default and 652/503 at 900.
		expect(output.serialize()).toBe(
			weight === defaultWeight
				? "[34=0@-331,-687+0,-1050|66=1@-254,-499+0,-1050]"
				: "[34=0@-340,-664+0,-1050|66=1@-270,-515+0,-1050]",
		);
	}
});

test("BTT reverses graphemes without detaching the accent or moving the input", () => {
	const input = new UnicodeBuffer()
		.addStr("q\u0301A")
		.setDirection(Direction.BTT);
	const output = shape(inter, input);
	expect(output.clusters()).toEqual([2, 0, 0]);
	expect(output.serialize()).toBe(
		"[2=2@-706,-1984+0,-2478|849=0@-627,-1596+0,-2478|1770=0@-251,882+0]",
	);
	expect(input.clusters).toEqual([0, 1, 2]);
});

test("a mark follows a vertically advancing parent", () => {
	const input = new UnicodeBuffer()
		.addStr("q\u0301")
		.setDirection(Direction.TTB);
	expect(shape(inter, input).positions[1]).toEqual({
		xAdvance: 0,
		yAdvance: 0,
		xOffset: -251,
		yOffset: 882,
	});
});

test("vertical runs select vert, respect overrides and leave horizontal plans alone", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	// Reuse the test font's slashed zero lookup as a vertical alternate.
	const zero = font.gsub!.featureList.features.find(
		(f) => f.featureTag === tag("zero"),
	)!;
	zero.featureTag = tag("vert");
	const input = new UnicodeBuffer().addStr("0").setDirection(Direction.TTB);
	expect(shape(font, input).glyphIds()).toEqual([1353]);
	expect(
		shape(font, input, { features: [feature("vert", false)] }).glyphIds(),
	).toEqual([1341]);
	expect(shape(font, input, { direction: "ltr" }).glyphIds()).toEqual([1341]);
});

test("vertical shaping does not enable horizontal ligatures by default", async () => {
	const font = await Font.fromFile("tests/fixtures/AdobeVFPrototype.otf");
	const input = new UnicodeBuffer().addStr("fi").setDirection(Direction.TTB);
	expect(shape(font, input).glyphIds()).toEqual([71, 74]);
	expect(
		shape(font, input, { features: [feature("liga")] }).glyphIds(),
	).toEqual([249]);
});

test("hidden controls do not consume a row of vertical text", () => {
	const input = new UnicodeBuffer()
		.addStr("A\u200bV")
		.setDirection(Direction.TTB);
	expect(shape(inter, input).getTotalAdvance()).toEqual({ x: 0, y: -4956 });
	input.setFlags(BufferFlags.RemoveDefaultIgnorables);
	expect(shape(inter, input).clusters()).toEqual([0, 2]);
	expect(shape(inter, input).getTotalAdvance()).toEqual({ x: 0, y: -4956 });
});

test("a preserved combining grapheme joiner keeps its glyph and takes no row", () => {
	const input = new UnicodeBuffer()
		.addStr("A\u034fV")
		.setFlags(BufferFlags.PreserveDefaultIgnorables);
	const out = new GlyphBuffer();
	for (const direction of [Direction.TTB, Direction.BTT]) {
		input.setDirection(direction);
		shapeInto(inter, input, out);
		const mark = direction === Direction.TTB ? 1 : 2;
		expect(out.glyphIds()[mark]).toBe(inter.glyphId(0x34f));
		expect(out.positions[mark]!.yAdvance).toBe(0);
		expect(out.getTotalAdvance().y).toBe(-4956);
		expect(shape(inter, input).positions).toEqual(out.positions);
	}
});

test("BTT mirrors a bracket even when it is the only glyph", () => {
	const input = new UnicodeBuffer().addStr("<").setDirection(Direction.BTT);
	expect(shape(inter, input).glyphIds()).toEqual([inter.glyphId(0x3e)]);
});

test("CJK punctuation falls back to an encoded vertical form when GSUB is absent", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	Object.defineProperty(font, "gsub", { value: null });
	const lookup = font.glyphId.bind(font);
	font.glyphId = (cp) => lookup(cp === 0x3002 ? 65 : cp === 0xfe12 ? 66 : cp);
	const input = new UnicodeBuffer().addStr("。").setDirection(Direction.TTB);
	expect(shape(font, input).glyphIds()).toEqual([lookup(66)]);
	expect(
		shape(font, input, { features: [feature("vert", false)] }).glyphIds(),
	).toEqual([lookup(65)]);
});

test("vertical centering uses the color bounds of an empty base outline", async () => {
	const font = await Font.fromFile("tests/fixtures/noto-cff2_colr_1.otf");
	const input = new UnicodeBuffer().addStr("1").setDirection(Direction.TTB);
	// The COLR clip extends from -32 to 736 and the line height is 1,200.
	expect(shape(font, input).positions[0]?.yOffset).toBe(-952);
});

test("vert is available even outside the selected language system", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const table = font.gsub!;
	const records = table.featureList.features;
	const index = records.findIndex((f) => f.featureTag === tag("zero"));
	// The font has a vertical alternate, but no language lists the feature.
	records[index]!.featureTag = tag("vert");
	for (const { script } of table.scriptList.scripts) {
		const langs = script.langSysRecords.map((r) => r.langSys);
		if (script.defaultLangSys) langs.push(script.defaultLangSys);
		for (const lang of langs)
			lang.featureIndices = lang.featureIndices.filter((i) => i !== index);
	}
	const input = new UnicodeBuffer().addStr("0").setDirection(Direction.TTB);
	expect(shape(font, input).glyphIds()).toEqual([1353]);
	expect(
		shape(font, input, { features: [feature("vert", false)] }).glyphIds(),
	).toEqual([1341]);
	expect(shape(font, input, { direction: "ltr" }).glyphIds()).toEqual([1341]);
});

test("vertical centering rounds the two variable CFF2 ink edges first", async () => {
	const font = await Font.fromFile("tests/fixtures/AdobeVFPrototype.otf");
	const face = new Face(font, { wght: 287.5, CNTR: 12.5 });
	const input = new UnicodeBuffer().addStr("1").setDirection(Direction.TTB);
	// The top is 660.79 and the bottom is zero. The line height is 1,253.
	expect(shape(face, input).serialize()).toBe("[18=0@-246,-957+0,-1253]");
});

for (const kind of ["single", "pair"] as const) {
	test(`a ${kind} GPOS record adjusts placement on both axes and advance only along the run`, () => {
		const coverage = Coverage.format1(Uint16Array.of(65));
		const digest = new SetDigest();
		digest.addCoverage(coverage);
		const value = { xAdvance: 11, yAdvance: 31, xPlacement: 7, yPlacement: -3 };
		const lookup =
			kind === "single"
				? {
						type: GposLookupType.Single,
						digest,
						flag: 0,
						subtables: [{ format: 1, coverage, valueFormat: 15, value }],
					}
				: {
						type: GposLookupType.Pair,
						digest,
						flag: 0,
						subtables: [
							{
								format: 1,
								coverage,
								valueFormat1: 15,
								valueFormat2: 15,
								pairSets: [
									{
										pairValueRecords: [
											{ secondGlyph: 65, value1: value, value2: value },
										],
									},
								],
							},
						],
					};
		const font = {
			glyphId: (cp: number) => cp,
			advanceWidth: () => 600,
			ascender: 800,
			descender: -200,
			getGlyphBounds: () => null,
			gpos: {
				scriptList: {
					scripts: [
						{
							scriptTag: tag("latn"),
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
						{ featureTag: tag("vpal"), feature: { lookupListIndices: [0] } },
					],
				},
				lookups: [lookup],
			},
		} as unknown as Font;
		const input = new UnicodeBuffer().addStr("AA");
		const out = new GlyphBuffer();
		const options = { features: [feature("vpal")] };
		for (const direction of [
			Direction.TTB,
			Direction.LTR,
			Direction.BTT,
			Direction.RTL,
		]) {
			input.setDirection(direction);
			shapeInto(font, input, out, options);
			expect(out.positions).toEqual(shape(font, input, options).positions);
			const vertical =
				direction === Direction.TTB || direction === Direction.BTT;
			const expected = vertical
				? { xAdvance: 0, yAdvance: -1031, xOffset: -293, yOffset: -503 }
				: { xAdvance: 611, yAdvance: 0, xOffset: 7, yOffset: -3 };
			expect(out.positions).toEqual([expected, expected]);
		}
	});
}

test("vertical Khmer keeps clig by default and honors the user override", async () => {
	const font = await Font.fromFile("tests/fixtures/khmer-sinhala.ttf");
	// Exercise the fixture's contextual substitutions through the clig feature.
	font.gsub!.featureList.features.find(
		(f) => f.featureTag === tag("blws"),
	)!.featureTag = tag("clig");
	const input = new UnicodeBuffer().addStr("ញ្ញ");
	for (const direction of [Direction.TTB, Direction.BTT]) {
		input.setDirection(direction);
		expect(shape(font, input).glyphIds()).toEqual([4, 5]);
		expect(
			shape(font, input, { features: [feature("clig", false)] }).glyphIds(),
		).toEqual([1, 3]);
	}
});

test("vertical Khmer keeps the subscript's advance after attachment", async () => {
	const font = await Font.fromFile("tests/fixtures/khmer-sinhala.ttf");
	const input = new UnicodeBuffer().addStr("ញ្ញ").setDirection(Direction.TTB);
	const output = shape(font, input);
	expect(output.serialize()).toBe(
		"[4=0@-300,-500+0,-1000|5=0@270,465+0,-1000]",
	);
});

const kannadaPath = "/System/Library/Fonts/NotoSansKannada.ttc";
test.skipIf(!(await Bun.file(kannadaPath).exists()))(
	"vertical Kannada preserves space for two positive-width vowel forms",
	async () => {
		const font = await Font.fromFile(kannadaPath);
		const input = new UnicodeBuffer().addStr("ಕೋ").setDirection(Direction.TTB);
		const output = new GlyphBuffer();
		shapeInto(font, input, output);
		expect(output.glyphIds()).toEqual([239, 63, 73]);
		expect(output.positions.map((p) => p.yAdvance)).toEqual([
			-1349, -1349, -1349,
		]);
		expect(output.positions).toEqual(shape(font, input).positions);
	},
);

for (const [script, points] of [
	["latn", [0x41, 0x200c, 0x42]],
	["hang", [0xae00, 0x11a8, 0xac00]],
	["beng", [0x9a6, 0x9cd, 0x9b2, 0x995]],
] as const) {
	test(`BTT keeps the ${script} grapheme in one monotone cluster`, () => {
		const font = {
			glyphId: (cp: number) => cp,
			advanceWidth: () => 500,
			ascender: 800,
			descender: -200,
			getGlyphBounds: () => null,
		} as unknown as Font;
		const input = new UnicodeBuffer()
			.addCodepoints([...points], 4)
			.setDirection(Direction.BTT)
			.setScript(script);
		const out = new GlyphBuffer();
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			input.setClusterLevel(level);
			shapeInto(font, input, out);
			const last = points.length - 1;
			expect(out.infos.map((g) => g.codepoint)).toEqual([
				points[last],
				...points.slice(0, last),
			]);
			expect(out.clusters()).toEqual([
				4 + last,
				...points
					.slice(0, last)
					.map((_, i) => (level === ClusterLevel.Characters ? 4 + i : 4)),
			]);
			expect(shape(font, input).infos).toEqual(out.infos);
		}
	});
}

test("nonspacing marks take no vertical advance when mark positioning is disabled", () => {
	const output = new GlyphBuffer();
	const input = new UnicodeBuffer().addStr("q\u0301\u0307V", 19);
	const features = [feature("mark", false), feature("mkmk", false)];
	for (const direction of [Direction.TTB, Direction.BTT]) {
		input.setDirection(direction);
		const topDown = direction === Direction.TTB;
		const advances = topDown ? [-2478, 0, 0, -2478] : [-2478, -2478, 0, 0];
		const clusters = topDown ? [19, 19, 19, 22] : [22, 19, 19, 19];
		for (const options of [{}, { features }]) {
			shapeInto(inter, input, output, options);
			expect(output.clusters()).toEqual(clusters);
			expect(output.positions.map(({ yAdvance }) => yAdvance)).toEqual(advances);
			expect(output.getTotalAdvance()).toEqual({ x: 0, y: -4956 });
			expect(shape(inter, input, options).positions).toEqual(output.positions);
		}
	}
	input.setDirection(Direction.LTR);
	expect(shape(inter, input, { features }).getTotalAdvance()).toEqual({
		x: 2667,
		y: 0,
	});

	// The preserved CGJ is a nonspacing mark. The spacing acute keeps its height.
	input.clear().addStr("q\u0301\u034f\u00b4V");
	input.setFlags(BufferFlags.PreserveDefaultIgnorables);
	for (const direction of [Direction.TTB, Direction.BTT]) {
		input.setDirection(direction);
		const topDown = direction === Direction.TTB;
		const advances = topDown
			? [-2478, 0, 0, -2478, -2478]
			: [-2478, -2478, -2478, 0, 0];
		for (const settings of [features, [...features, feature("kern")]]) {
			shapeInto(inter, input, output, { features: settings });
			expect(output.positions.map(({ yAdvance }) => yAdvance)).toEqual(advances);
			expect(output.glyphIds()).toContain(inter.glyphId(0x34f));
			expect(output.glyphIds()).toContain(inter.glyphId(0xb4));
		}
	}
});
