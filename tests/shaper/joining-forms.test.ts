import { expect, test } from "bun:test";
import { Font, shape, tag, UnicodeBuffer } from "../../src/index.ts";
import {
	ArabicFeatureMask as Form,
	ArabicJoiningType,
	getJoiningType,
} from "../../src/shaper/complex/arabic.ts";
import { createShapePlan } from "../../src/shaper/shape-plan.ts";

const font = await Font.fromFile("tests/fixtures/NotoNaskhArabic[wght].ttf");

test("ZWJ requests a joining form without receiving one", () => {
	function ids(...cps: number[]) {
		return shape(font, new UnicodeBuffer().addCodepoints(cps), {
			script: "arab",
			direction: "rtl",
		}).infos.map((g) => g.glyphId);
	}
	expect(ids(0x628)).toEqual([321, 14]);
	expect(ids(0x628, 0x200d)).toEqual([3, 321, 19]);
	expect(ids(0x200d, 0x628)).toEqual([321, 15, 3]);
	expect(getJoiningType(0x200d)).toBe(ArabicJoiningType.JoinCausing);
	expect(getJoiningType(0x200c)).toBe(ArabicJoiningType.NonJoining);
});

test("Phags-pa positional lookups require the corresponding form", () => {
	const features = ["isol", "init", "medi", "fina"].map((name, i) => ({
		featureTag: tag(name),
		feature: { lookupListIndices: [i] },
	}));
	const gsub = {
		scriptList: {
			scripts: [
				{
					scriptTag: tag("phag"),
					script: {
						defaultLangSys: {
							requiredFeatureIndex: 0xffff,
							featureIndices: [0, 1, 2, 3],
						},
						langSysRecords: [],
					},
				},
			],
		},
		featureList: { features },
		lookups: [{}, {}, {}, {}],
	};
	const plan = createShapePlan(
		{ gsub, gpos: null } as unknown as Font,
		"phag",
		null,
		"ltr",
	);
	expect(plan.gsubLookups.map((l) => l.featureMask)).toEqual([
		Form.Isol,
		Form.Init,
		Form.Medi,
		Form.Fina,
	]);
});

test("Phags-pa superfixed ra joins only the next letter", () => {
	// Form selection is independent of whether the font has these glyphs.
	const input = new UnicodeBuffer().addCodepoints([
		0xa840, 0xa872, 0xa841, 0xa871, 0xa873,
	]);
	for (const options of [{}, { script: "phag" }, { script: "Phag" }]) {
		const result = shape(font, input, options);
		expect(result.infos.map((g) => g.mask & 15)).toEqual([
			Form.Isol,
			Form.Init,
			Form.Medi,
			Form.Fina,
			0,
		]);
	}
});

test("Phags-pa join controls preserve clusters and break only at ZWNJ", () => {
	const input = new UnicodeBuffer().addCodepoints([
		0xa840, 0x200d, 0xa841, 0x200c, 0xa842,
	]);
	const result = shape(font, input, { script: "phag" });
	expect(result.infos.map((g) => [g.cluster, g.mask & 15])).toEqual([
		[0, Form.Init],
		[0, 0],
		[2, Form.Fina],
		[3, 0],
		[4, Form.Isol],
	]);
});
