import { expect, test } from "bun:test";
import {
	Direction,
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";
import {
	type AnyGsubLookup,
	GsubLookupType,
} from "../../src/font/tables/gsub.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";
import { feature } from "../../src/shaper/features.ts";
import { tag } from "../../src/types.ts";

function coveredGlyphs(ids: number[]) {
	const coverage = Coverage.format1(Uint16Array.from(ids));
	const digest = new SetDigest();
	digest.addCoverage(coverage);
	return { coverage, digest };
}

function single(ids: number[], next: number[]): AnyGsubLookup {
	const { coverage, digest } = coveredGlyphs(ids);
	return {
		type: GsubLookupType.Single,
		flag: 0,
		digest,
		subtables: [{ format: 2, coverage, substituteGlyphIds: next }],
	};
}

function ligature(first: number, second: number, next: number): AnyGsubLookup {
	const { coverage, digest } = coveredGlyphs([first]);
	return {
		type: GsubLookupType.Ligature,
		flag: 0,
		digest,
		subtables: [
			{
				coverage,
				ligatureSets: [
					{ ligatures: [{ ligatureGlyph: next, componentGlyphIds: [second] }] },
				],
			},
		],
	};
}

async function fakeFont(
	features: Record<string, number[]>,
	lookups: AnyGsubLookup[],
	variation = false,
): Promise<Font> {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const mapped = new Map([
		[0x28, 1],
		[0x29, 2],
		[0x5b, 3],
		[0x221a, 4],
		[0x61, 2],
		[0x41, 7],
		[0x627, 8],
	]);
	const featureRecords = Object.entries(features).map(([name, indices]) => ({
		featureTag: tag(name),
		feature: { lookupListIndices: indices },
	}));
	Object.defineProperties(font, {
		glyphId: { value: (cp: number) => mapped.get(cp) ?? 0 },
		gpos: { value: null },
		gsub: {
			value: {
				scriptList: {
					scripts: [
						{
							scriptTag: tag("arab"),
							script: {
								defaultLangSys: {
									requiredFeatureIndex: 0xffff,
									featureIndices: featureRecords.map((_, i) => i),
								},
								langSysRecords: [],
							},
						},
					],
				},
				featureList: { features: featureRecords },
				lookups,
			},
		},
	});
	if (variation) {
		Object.defineProperty(font, "cmap", {
			value: {
				subtables: new Map([
					[
						"0-5",
						{
							format: 14,
							lookupVariation: (cp: number, vs: number) =>
								vs === 0xfe00
									? ({ 40: 5, 41: 6 } as Record<number, number>)[cp]
									: undefined,
						},
					],
				]),
			},
		});
	}
	return font;
}

test("Naskh Arabic uses the font mirror for square root in RTL", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoNaskhArabic[wght].ttf");
	const reused = new GlyphBuffer();
	const input = new UnicodeBuffer().addStr("(√");
	for (const [direction, expected] of [
		[Direction.RTL, [233, 1420]],
		[Direction.LTR, [1419, 232]],
		[Direction.BTT, [232, 1420]],
		[Direction.TTB, [1419, 232]],
		[Direction.RTL, [233, 1420]],
	] as const) {
		input.setDirection(direction);
		for (const enabled of [undefined, false, true, undefined]) {
			const features = enabled === undefined ? [] : [feature("rtlm", enabled)];
			const options = { script: "arab", features };
			shapeInto(font, input, reused, options);
			const ids = [...expected];
			const root =
				direction === Direction.RTL || direction === Direction.BTT ? 0 : 1;
			if (enabled !== undefined) ids[root] = enabled ? 233 : 232;
			expect(reused.glyphIds()).toEqual(ids);
			expect(reused.infos).toEqual(shape(font, input, options).infos);
		}
	}
});

test("default rtlm distinguishes an encoded mirror from other occurrences of the same glyph", async () => {
	const font = await fakeFont({ rtlm: [0] }, [single([2, 3, 4], [6, 6, 6])]);
	const input = new UnicodeBuffer().addStr("](a√[");
	const out = new GlyphBuffer();
	const enabled = feature("rtlm");
	const disabled = feature("rtlm", false);
	for (const [features, glyphs] of [
		[[], [6, 6, 6, 2, 3]],
		[[enabled], [6, 6, 6, 6, 6]],
		[
			[enabled, disabled],
			[3, 4, 2, 2, 3],
		],
		[
			[disabled, enabled],
			[6, 6, 6, 6, 6],
		],
		[[], [6, 6, 6, 2, 3]],
	] as const) {
		shapeInto(font, input, out, {
			script: "arab",
			direction: "rtl",
			features: [...features],
		});
		expect(out.glyphIds()).toEqual([...glyphs]);
		expect(out.clusters()).toEqual([4, 3, 2, 1, 0]);
	}
});

test("a lookup shared with ccmp still applies to an encoded mirror", async () => {
	const font = await fakeFont({ rtlm: [0], ccmp: [0] }, [
		single([2, 4], [6, 6]),
	]);
	const input = new UnicodeBuffer().addStr("√(");
	expect(
		shape(font, input, { script: "arab", direction: "rtl" }).glyphIds(),
	).toEqual([6, 6]);
});

test("a default rtlm ligature only consumes glyphs eligible for rtlm", async () => {
	const font = await fakeFont({ rtlm: [0] }, [ligature(4, 2, 6)]);
	for (const [text, features, expected] of [
		["√(", [], [2, 4]],
		["√a", [], [6]],
		["√(", [feature("rtlm")], [6]],
	] as const) {
		const input = new UnicodeBuffer().addStr(text);
		expect(
			shape(font, input, {
				script: "arab",
				direction: "rtl",
				features: [...features],
			}).glyphIds(),
		).toEqual([...expected]);
	}
});

test("directional alternates are automatic in their horizontal directions", async () => {
	const font = await fakeFont({ rtla: [0], ltrm: [1], ltra: [2] }, [
		single([7], [9]),
		single([7], [10]),
		single([8], [10]),
	]);
	const input = new UnicodeBuffer().addStr("Aا");
	for (const [direction, features, expected] of [
		[Direction.RTL, [], [8, 9]],
		[Direction.RTL, [feature("rtla", false)], [8, 7]],
		[Direction.LTR, [], [10, 10]],
		[Direction.LTR, [feature("ltrm", false)], [7, 10]],
		[Direction.LTR, [feature("ltra", false)], [10, 8]],
		[Direction.BTT, [], [8, 7]],
		[Direction.TTB, [], [7, 8]],
		[Direction.TTB, [feature("ltra")], [7, 10]],
	] as const) {
		input.setDirection(direction);
		expect(
			shape(font, input, {
				script: "arab",
				features: [...features],
			}).glyphIds(),
		).toEqual([...expected]);
	}
});

test("mirroring selects the UVS of the mapped code point", async () => {
	const font = await fakeFont({}, [], true);
	const input = new UnicodeBuffer().addStr("(\ufe00");
	for (const [direction, expected] of [
		[Direction.RTL, 6],
		[Direction.LTR, 5],
		[Direction.BTT, 6],
		[Direction.TTB, 5],
	] as const) {
		input.setDirection(direction);
		const result = shape(font, input, { script: "arab" });
		expect(result.glyphIds()).toEqual([expected]);
		expect(result.infos[0]?.codepoint).toBe(0x28);
		expect(result.clusters()).toEqual([0]);
	}
});

test("Arabic selects a font mirror before script and presentation substitutions", async () => {
	const font = await fakeFont({ calt: [0], ccmp: [1], rtlm: [2] }, [
		single([6], [5]),
		single([4], [7]),
		single([4], [6]),
	]);
	const input = new UnicodeBuffer().addStr("√");
	expect(
		shape(font, input, { script: "arab", direction: "rtl" }).glyphIds(),
	).toEqual([5]);
	expect(
		shape(font, input, {
			script: "arab",
			direction: "rtl",
			features: [feature("rtlm", false)],
		}).glyphIds(),
	).toEqual([7]);
	expect(
		shape(font, input, {
			script: "arab",
			direction: "ltr",
			features: [feature("rtlm")],
		}).glyphIds(),
	).toEqual([7]);
});

test("default rtlm tests each input of a contextual substitution", async () => {
	const first = coveredGlyphs([4]);
	const second = coveredGlyphs([2]);
	const font = await fakeFont({ rtlm: [0] }, [
		{
			type: GsubLookupType.Context,
			flag: 0,
			digest: first.digest,
			subtables: [
				{
					format: 3,
					coverages: [first.coverage, second.coverage],
					lookupRecords: [{ sequenceIndex: 0, lookupListIndex: 1 }],
				},
			],
		},
		single([4], [6]),
	]);
	for (const [text, features, expected] of [
		["√(", [], [2, 4]],
		["√a", [], [2, 6]],
		["√(", [feature("rtlm")], [2, 6]],
	] as const) {
		const input = new UnicodeBuffer().addStr(text);
		expect(
			shape(font, input, {
				script: "arab",
				direction: "rtl",
				features: [...features],
			}).glyphIds(),
		).toEqual([...expected]);
	}
});

test("a lookup shared by directional and script stages runs in both", async () => {
	for (const name of ["rtla", "rtlm"]) {
		const font = await fakeFont({ ccmp: [0, 1], [name]: [1] }, [
			single([2, 8], [4, 4]),
			single([4], [6]),
		]);
		const input = new UnicodeBuffer().addStr("ا(");
		for (const enabled of [undefined, false, true, undefined]) {
			const features = enabled === undefined ? [] : [feature(name, enabled)];
			expect(
				shape(font, input, {
					script: "arab",
					direction: "rtl",
					features,
				}).glyphIds(),
			).toEqual([6, 6]);
		}
	}
});

test("directional features in one stage share a single lookup application", async () => {
	const font = await fakeFont({ rtla: [0], rtlm: [0] }, [
		single([4, 5], [5, 6]),
	]);
	const input = new UnicodeBuffer().addStr("√");
	expect(
		shape(font, input, { script: "arab", direction: "rtl" }).glyphIds(),
	).toEqual([5]);
});
