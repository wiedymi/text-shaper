import { expect, test } from "bun:test";
import {
	BufferFlags,
	Font,
	shape,
	tag,
	UnicodeBuffer,
} from "../../src/index.ts";
import {
	ArabicFeatureMask as Form,
	ArabicJoiningType,
	getJoiningType,
} from "../../src/shaper/complex/arabic.ts";
import { createShapePlan } from "../../src/shaper/shape-plan.ts";

const font = await Font.fromFile("tests/fixtures/NotoNaskhArabic[wght].ttf");

test("direction isolates interrupt Arabic joining while a word joiner is transparent", () => {
	const forms = (cp: number) =>
		shape(font, new UnicodeBuffer().addCodepoints([0x628, cp, 0x628]), {
			script: "arab",
			direction: "rtl",
		}).glyphIds();
	expect(forms(0x2060)).toEqual([321, 15, 3, 321, 19]);
	for (const cp of [0x2066, 0x2067, 0x2068, 0x2069]) {
		expect(forms(cp)).toEqual([321, 14, 3, 321, 14]);
	}
});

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

function arabic(...cps: number[]) {
	return shape(font, new UnicodeBuffer().addCodepoints(cps), {
		script: "arab",
		direction: "rtl",
	});
}

test("visible tatweel can take an initial form before an invisible joiner", () => {
	const result = arabic(0x621, 0x640, 0x200d);
	expect(result.infos.map((g) => g.glyphId)).toEqual([3, 108, 4]);
	expect(result.positions[1]!.xAdvance).toBe(250);
	expect(getJoiningType(0x640)).toBe(ArabicJoiningType.JoinCausing);
});

test("a ZWJ blocks Arabic mark stacking while a ZWNJ permits it", () => {
	const offset = (cp: number) => {
		const { xOffset, yOffset } = arabic(0x622, cp, 0x64b).positions[0]!;
		return [xOffset, yOffset];
	};
	expect(offset(0x200d)).toEqual([0, 0]);
	expect(offset(0x200c)).toEqual([2, 96]);
});

test("a ZWNJ breaks Arabic joining but allows contextual backtracking", () => {
	expect(arabic(0x62e, 0x200c, 0x647).infos[0]!.glyphId).toBe(88);
});

test("a Phags-pa ZWNJ without a base gets its own dotted circle", () => {
	const input = new UnicodeBuffer().addCodepoints([
		0x200d, 0x200c, 0xa840, 0x200c, 0x200c,
	]);
	const run = () =>
		shape(font, input, { script: "phag" }).infos.map((g) => [
			g.codepoint,
			g.cluster,
		]);
	expect(run()).toEqual([
		[0x200d, 0],
		[0x25cc, 1],
		[0x200c, 1],
		[0xa840, 2],
		[0x200c, 3],
		[0x25cc, 4],
		[0x200c, 4],
	]);
	input.setFlags(BufferFlags.DoNotInsertDottedCircle);
	expect(run()).toEqual(input.codepoints.map((cp, i) => [cp, i]));
});

test("a joiner between Arabic marks prevents a composition ligature", async () => {
	const sans = await Font.fromFile("docs/public/fonts/NotoSansArabic-Variable.ttf");
	const input = new UnicodeBuffer().addCodepoints([0x651, 0x200d, 0x64d]);
	const out = shape(sans, input, { script: "arab", direction: "rtl" });
	expect(out.glyphIds()).toEqual([427, 3, 367]);
});
