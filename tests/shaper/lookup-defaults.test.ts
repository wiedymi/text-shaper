import { expect, test } from "bun:test";
import {
	Direction,
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";
import { GposLookupType } from "../../src/font/tables/gpos.ts";
import { GsubLookupType } from "../../src/font/tables/gsub.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";
import { feature } from "../../src/shaper/features.ts";
import { createShapePlan } from "../../src/shaper/shape-plan.ts";
import { tag } from "../../src/types.ts";

test("Arabic cursive attachment is on by default and respects the last override", () => {
	const font = {
		gpos: {
			scriptList: {
				scripts: [
					{
						scriptTag: tag("arab"),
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
					{ featureTag: tag("curs"), feature: { lookupListIndices: [0] } },
				],
			},
			lookups: [{}],
		},
	} as unknown as Font;
	const enabled = feature("curs");
	const disabled = feature("curs", false);
	for (const overrides of [[], [disabled], [disabled, enabled], []]) {
		const plan = createShapePlan(font, "arab", null, "rtl", overrides);
		expect(plan.gposLookups).toHaveLength(
			overrides.at(-1) === disabled ? 0 : 1,
		);
	}
});

const amiri = "reference/rustybuzz/benches/fonts/Amiri-Regular.ttf";
test.skipIf(!(await Bun.file(amiri).exists()))(
	"Amiri connects Arabic letters horizontally and vertically by default",
	async () => {
		const font = await Font.fromFile(amiri);
		const input = new UnicodeBuffer().addStr("مجلس");
		const result = new GlyphBuffer();
		// hb-shape --script=arab --direction=rtl --no-glyph-names
		shapeInto(font, input, result, { direction: "rtl" });
		expect(result.positions.at(-1)?.yOffset).toBe(-40);
		shapeInto(font, input, result, {
			direction: "rtl",
			features: [feature("curs", false)],
		});
		expect(result.positions.at(-1)?.yOffset).toBe(0);
		const word = shape(font, new UnicodeBuffer().addStr("الكلمات"), {
			script: "arab",
			direction: "rtl",
		});
		expect(word.positions[3]).toMatchObject({ xOffset: -85, xAdvance: 474 });
	},
);

for (const name of ["clig", "dist", "abvm", "blwm"]) {
	test(`the default plan selects ${name} and honors direction and overrides`, () => {
		const coverage = Coverage.format1(Uint16Array.of(1));
		const digest = new SetDigest();
		digest.addCoverage(coverage);
		const layout = {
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
					{ featureTag: tag(name), feature: { lookupListIndices: [0] } },
				],
			},
		};
		const substitution = name === "clig";
		const font = {
			glyphId: (cp: number) => (cp === 65 ? 1 : cp === 66 ? 2 : 0),
			advanceWidth: () => 100,
			ascender: 80,
			descender: -20,
			getGlyphBounds: () => null,
			gsub: substitution
				? {
						...layout,
						lookups: [
							{
								type: GsubLookupType.Ligature,
								flag: 0,
								digest,
								subtables: [
									{
										coverage,
										ligatureSets: [
											{
												ligatures: [
													{ ligatureGlyph: 3, componentGlyphIds: [2] },
												],
											},
										],
									},
								],
							},
						],
					}
				: null,
			gpos: substitution
				? null
				: {
						...layout,
						lookups: [
							{
								type: GposLookupType.Single,
								flag: 0,
								digest,
								subtables: [
									{
										format: 1,
										coverage,
										valueFormat: 2,
										value: { yPlacement: 20 },
									},
								],
							},
						],
					},
		} as unknown as Font;
		const out = new GlyphBuffer();
		for (const direction of [Direction.LTR, Direction.RTL, Direction.TTB]) {
			const input = new UnicodeBuffer().addStr("AB").setDirection(direction);
			for (const enabled of [undefined, false, true, undefined]) {
				const features = enabled === undefined ? [] : [feature(name, enabled)];
				const selected =
					enabled ??
					(direction !== Direction.TTB || name === "abvm" || name === "blwm");
				shapeInto(font, input, out, { features });
				if (substitution) expect(out.length).toBe(selected ? 1 : 2);
				else {
					const first = out.positions[direction === Direction.RTL ? 1 : 0]!;
					const origin = direction === Direction.TTB ? -50 : 0;
					expect(first.yOffset).toBe(origin + (selected ? 20 : 0));
				}
			}
		}
	});
}
