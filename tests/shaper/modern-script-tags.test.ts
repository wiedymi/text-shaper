import { expect, test } from "bun:test";
import {
	createShapePlan,
	Direction,
	Font,
	feature,
	GlyphBuffer,
	getOrCreateShapePlan,
	shape,
	shapeInto,
	tag,
	UnicodeBuffer,
} from "../../src/index.ts";

const fonts = "reference/rustybuzz/benches/fonts";
for (const [name, text, classic, modern, native] of [
	[
		"Devanagari",
		"किंतु",
		"deva",
		"dev2",
		"[613=0+259|25=0+762|646=0+0|40=3+570|69=3+0]",
	],
	[
		"Myanmar",
		"ကျောင်း",
		"mymr",
		"mym2",
		"[372=0+618|4=0+1124|382=0+257|368=0+455|8=4+650|381=4@-7,0+0|379=4+346]",
	],
] as const) {
	test(`${modern} runs the ${name} shaper with the font's modern script record`, async () => {
		const font = await Font.fromFile(`${fonts}/NotoSans${name}-Regular.ttf`);
		const output = new GlyphBuffer();
		const nominal = new UnicodeBuffer().addStr(text);
		expect(shape(font, nominal).serialize()).toBe(native);
		expect(shape(font, nominal, { script: modern }).serialize()).toBe(native);

		const origin = 2 ** 32 + 13;
		for (const level of [0, 1, 2] as const) {
			for (const direction of [
				Direction.LTR,
				Direction.RTL,
				Direction.TTB,
				Direction.BTT,
			]) {
				const input = new UnicodeBuffer()
					.addStr(text, origin)
					.setClusterLevel(level)
					.setDirection(direction);
				for (const enabled of [true, false]) {
					const options = { features: [feature("ccmp", enabled)] };
					const expected = shape(font, input, { ...options, script: classic });
					const explicit = shape(font, input, { ...options, script: modern });
					input.setScript(modern);
					shapeInto(font, input, output, options);
					expect(output.infos).toEqual(expected.infos);
					expect(output.positions).toEqual(expected.positions);
					expect(explicit.infos).toEqual(expected.infos);
					expect(explicit.positions).toEqual(expected.positions);
					expect(output.direction).toBe(direction);
					expect(output.script).toBe(modern);
					expect(explicit.script).toBe(modern);
					expect(input.codepoints).toEqual(
						[...text].map((char) => char.codePointAt(0)!),
					);
					expect(input.clusters).toEqual([...text].map((_, i) => origin + i));
				}
			}
		}
	});
}

function layoutFont(scriptNames: readonly string[], featureName: string) {
	return {
		gsub: {
			scriptList: {
				scripts: scriptNames.map((name, index) => ({
					scriptTag: tag(name),
					script: {
						defaultLangSys: {
							requiredFeatureIndex: 0xffff,
							featureIndices: [index],
						},
						langSysRecords: [],
					},
				})),
			},
			featureList: {
				features: scriptNames.map((_, index) => ({
					featureTag: tag(featureName),
					feature: { lookupListIndices: [index] },
				})),
			},
			lookups: scriptNames.map(() => ({})),
		},
	} as unknown as Font;
}

for (const [classic, modern] of [
	["deva", "dev2"],
	["beng", "bng2"],
	["guru", "gur2"],
	["gujr", "gjr2"],
	["orya", "ory2"],
	["taml", "tml2"],
	["telu", "tel2"],
	["knda", "knd2"],
	["mlym", "mlm2"],
	["mymr", "mym2"],
]) {
	test(`${modern} uses script feature masks and preserves plan routing`, () => {
		const featureName = classic === "mymr" ? "blwf" : "rphf";
		const font = layoutFont([classic, modern, "DFLT", "latn"], featureName);
		const legacyPlan = createShapePlan(font, classic, null, "ltr");
		const modernPlan = createShapePlan(font, modern, null, "ltr");
		expect(legacyPlan.gsubLookups.map(({ index }) => index)).toEqual([1]);
		expect(legacyPlan.gsubLookups[0]?.featureMask).toBeGreaterThan(0);
		expect(modernPlan.gsubLookups).toEqual(legacyPlan.gsubLookups);
		expect(modernPlan).not.toBe(legacyPlan);
		expect(modernPlan.script).toBe(tag(modern));
		expect(legacyPlan.script).toBe(tag(classic));
		expect(getOrCreateShapePlan(font, modern, null, "ltr")).toBe(modernPlan);
		expect(getOrCreateShapePlan(font, classic, null, "ltr")).toBe(legacyPlan);

		const overrides = [feature(featureName)];
		for (const available of [
			[classic, "DFLT", "latn"],
			[classic, "latn"],
			[classic],
		]) {
			const classicOnly = layoutFont(available, featureName);
			const fallback = createShapePlan(
				classicOnly,
				modern,
				null,
				"ltr",
				overrides,
			);
			expect(fallback.gsubLookups.map(({ index }) => index)).toEqual(
				available.length > 1 ? [1] : [],
			);
			const sameScript = createShapePlan(
				classicOnly,
				classic,
				null,
				"ltr",
				overrides,
			);
			expect(sameScript.gsubLookups.map(({ index }) => index)).toEqual([0]);
		}
	});
}
