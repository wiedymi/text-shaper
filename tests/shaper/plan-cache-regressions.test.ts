import { expect, test } from "bun:test";
import type { Font } from "../../src/font/font.ts";
import { feature } from "../../src/shaper/features.ts";
import { createShapePlan } from "../../src/shaper/shape-plan.ts";
import { tag } from "../../src/types.ts";

// A single ligature lookup, disabled at and above the variation threshold.
function fixture(minimum = 0.125): Font {
	const defaultLangSys = { requiredFeatureIndex: 0xffff, featureIndices: [0] };
	const script = { defaultLangSys, langSysRecords: [] };
	const condition = {
		axisIndex: 0,
		filterRangeMinValue: minimum,
		filterRangeMaxValue: 1,
	};
	const variation = {
		conditionSet: { conditions: [condition] },
		featureTableSubstitution: {
			substitutions: [{ featureIndex: 0, alternateFeature: { lookupListIndices: [] } }],
		},
	};
	return {
		gsub: {
			scriptList: { scripts: [{ scriptTag: tag("latn"), script }] },
			featureList: {
				features: [{ featureTag: tag("liga"), feature: { lookupListIndices: [0] } }],
			},
			lookups: [{}],
			featureVariations: { featureVariationRecords: [variation] },
		},
		gpos: null,
	} as unknown as Font;
}

test("cached plans respect the last setting for a repeated feature", () => {
	const settings = [true, false].flatMap(first =>
		[true, false].map(last => [feature("liga", first), feature("liga", last)]),
	);
	for (const before of settings) {
		for (const after of settings) {
			const font = fixture();
			createShapePlan(font, "latn", null, "ltr", before);
			const plan = createShapePlan(font, "latn", null, "ltr", after);
			expect(plan.gsubLookups).toHaveLength(Number(after[1]!.enabled));
		}
	}
});

test("nearby coordinates on opposite sides of a condition use distinct plans", () => {
	for (const coords of [[0.12499, 0.125], [0.125, 0.12499]]) {
		const font = fixture();
		for (const x of coords) {
			const plan = createShapePlan(font, "latn", null, "ltr", [], [x]);
			expect(plan.gsubLookups).toHaveLength(x < 0.125 ? 1 : 0);
		}
	}
});

test("feature overrides do not leak into the next font or script", () => {
	for (const script of ["latn", "arab", "deva", "khmr", "mymr", "thai"]) {
		const defaultLiga = !["deva", "khmr", "mymr"].includes(script);
		const changed = createShapePlan(fixture(), script, null, "ltr", [
			feature("liga", !defaultLiga),
		]);
		const fresh = createShapePlan(fixture(), script, null, "ltr");
		expect(changed.gsubLookups).toHaveLength(Number(!defaultLiga));
		expect(fresh.gsubLookups).toHaveLength(Number(defaultLiga));
	}
});

test("script and language tags can contain the cache separator", () => {
	const pairs = [["a|b", "c"], ["a", "b|c"]] as const;
	for (const order of [pairs, [...pairs].reverse()]) {
		for (const features of [[], [feature("liga", false)]]) {
			const font = fixture();
			for (const [script, language] of order) {
				const plan = createShapePlan(font, script, language, "ltr", features);
				expect(plan.script).toBe(tag(script.padEnd(4)));
				expect(plan.language).toBe(tag(language.padEnd(4)));
				expect(createShapePlan(font, script, language, "ltr", features)).toBe(plan);
			}
		}
	}
});

test("an empty coordinate list evaluates default axes even after an unvaried plan", () => {
	for (const order of [[null, []], [[], null]]) {
		for (const features of [[], [feature("liga", true)]]) {
			const font = fixture(0);
			for (const coords of order) {
				const plan = createShapePlan(font, "latn", null, "ltr", features, coords);
				expect(plan.gsubLookups).toHaveLength(coords === null ? 1 : 0);
			}
		}
	}
});

test("numeric feature tags are compared without truncating their high bits", () => {
	const font = fixture();
	const other = { tag: tag("liga") + 2 ** 32, enabled: false };
	expect(createShapePlan(font, "latn", null, "ltr", [other]).gsubLookups).toHaveLength(1);
	expect(createShapePlan(font, "latn", null, "ltr", [feature("liga", false)]).gsubLookups).toHaveLength(0);
});
