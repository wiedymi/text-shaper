import { expect, test } from "bun:test";
import {
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";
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

test("an explicit default language overrides the input buffer's language", async () => {
	const font = await Font.fromFile("docs/public/fonts/Inter-Variable.ttf");
	const input = new UnicodeBuffer().addStr("Şş").setLanguage("ROM ");
	const output = new GlyphBuffer();
	const localized = [402, 878];
	const defaults = [400, 876];
	for (const [options, language, glyphs] of [
		[{}, "ROM ", localized],
		[{ language: null }, null, defaults],
		[{ language: "CAT " }, "CAT ", defaults],
		[{ language: undefined }, "ROM ", localized],
		[{ language: null }, null, defaults],
	] as const) {
		const fresh = shape(font, input, options);
		shapeInto(font, input, output, options);
		expect(fresh.glyphIds()).toEqual(glyphs);
		expect(fresh.language).toBe(language);
		expect(output.infos).toEqual(fresh.infos);
		expect(output.positions).toEqual(fresh.positions);
		expect(output.language).toBe(language);
	}
	expect(input.language).toBe("ROM ");
});

const contextualCases = [
	{
		key: "gsubLookupMap",
		script: "latn",
		text: "j\u0301",
		target: 4,
		expected: "[1769=0+258|2665=0@143,0+0]",
		withoutTarget: "[77=0+258|2665=0@143,201+0]",
	},
	{
		key: "gposLookupMap",
		script: "deva",
		text: "\u091d\u0957",
		target: 7,
		expected: "[3930=0+756|3994=0@0,-71+0]",
		withoutTarget: "[3930=0+756|3994=0+0]",
	},
] as const;

for (const item of contextualCases) {
	test(`freezing a cached plan prevents replacement of ${item.key}`, async () => {
		const fontPath = "reference/rustybuzz/benches/fonts/NotoSans-Regular.ttf";
		const input = new UnicodeBuffer().addStr(item.text).setScript(item.script);
		const output = new GlyphBuffer();
		for (const warm of [false, true]) {
			const font = await Font.fromFile(fontPath);
			const plan = createShapePlan(font, item.script, null, "ltr");
			const previous = warm ? plan[item.key] : undefined;
			Object.freeze(plan);
			const replacement = new Map();
			for (const receiver of [plan, Object.create(plan)]) {
				expect(() => Reflect.set(receiver, item.key, replacement)).toThrow(
					TypeError,
				);
			}
			const retained = plan[item.key];
			if (previous) expect(retained).toBe(previous);
			expect(retained.has(item.target)).toBe(true);
			expect(createShapePlan(font, item.script, null, "ltr")).toBe(plan);
			expect(shape(font, input).serialize()).toBe(item.expected);
			shapeInto(font, input, output);
			expect(output.serialize()).toBe(item.expected);

			// Freezing the plan keeps its map property. The map is still editable.
			expect(retained.delete(item.target)).toBe(true);
			shapeInto(font, input, output);
			expect(output.serialize()).toBe(item.withoutTarget);
		}

		const font = await Font.fromFile(fontPath);
		const plan = Object.seal(createShapePlan(font, item.script, null, "ltr"));
		const replacement = new Map();
		const receiver = Object.freeze(Object.create(plan));
		expect(() => Reflect.set(receiver, item.key, replacement)).toThrow(
			TypeError,
		);
		expect(Reflect.set(plan, item.key, replacement)).toBe(true);
		expect(plan[item.key]).toBe(replacement);
		shapeInto(font, input, output);
		expect(output.serialize()).toBe(item.withoutTarget);
	});
}

for (const item of contextualCases) {
	test(`replacing inherited ${item.key} keeps the cached plan intact`, async () => {
		const fontPath = "reference/rustybuzz/benches/fonts/NotoSans-Regular.ttf";
		const input = new UnicodeBuffer().addStr(item.text).setScript(item.script);
		const output = new GlyphBuffer();
		for (const warm of [false, true]) {
			const font = await Font.fromFile(fontPath);
			const plan = createShapePlan(font, item.script, null, "ltr");
			const previous = warm ? plan[item.key] : undefined;
			if (warm) Object.seal(plan);
			const receiver = Object.create(plan) as typeof plan;
			const replacement = new Map();
			receiver[item.key] = replacement;
			expect(shape(font, input).serialize()).toBe(item.expected);
			shapeInto(font, input, output);
			expect(output.serialize()).toBe(item.expected);
			expect(plan[item.key].has(item.target)).toBe(true);
			if (previous) expect(plan[item.key]).toBe(previous);
			expect(Object.hasOwn(receiver, item.key)).toBe(true);
			expect(receiver[item.key]).toBe(replacement);
			expect(Object.hasOwn(Object.create(plan), item.key)).toBe(false);
			const nonextensible = Object.preventExtensions(Object.create(plan, {
				local: { value: true, writable: true },
			}));
			expect(() => Reflect.set(nonextensible, item.key, new Map())).toThrow(TypeError);

			const directReplacement = new Map();
			Object.seal(receiver);
			expect(Reflect.set(plan, item.key, directReplacement, receiver)).toBe(true);
			expect(receiver[item.key]).toBe(directReplacement);
			expect(plan[item.key].has(item.target)).toBe(true);
			expect(Reflect.set(receiver, item.key, replacement)).toBe(true);
			plan[item.key] = directReplacement;
			expect(receiver[item.key]).toBe(replacement);
			shapeInto(font, input, output);
			expect(output.serialize()).toBe(item.withoutTarget);
		}
	});
}

for (const [item, kind] of [
	[contextualCases[0]!, "scripts"],
	[contextualCases[1]!, "features"],
] as const) {
	test(`shaping uses local ${kind} over a cold directory`, async () => {
		const fontPath = "reference/rustybuzz/benches/fonts/NotoSans-Regular.ttf";
		const input = new UnicodeBuffer().addStr(item.text).setScript(item.script);
		const original = await Font.fromFile(fontPath);
		const local = await Font.fromFile(fontPath);
		const direct = await Font.fromFile(fontPath);
		if (kind === "scripts") {
			const directory = original.gsub!.scriptList;
			const child = Object.create(directory, { scripts: { value: [] } });
			local.gsub!.scriptList = child;
			direct.gsub!.scriptList = { scripts: [] };
		} else {
			const directory = original.gpos!.featureList;
			const child = Object.create(directory, { features: { value: [] } });
			local.gpos!.featureList = child;
			direct.gpos!.featureList = { features: [] };
		}
		const expected = shape(direct, input).serialize();
		expect(expected).not.toBe(item.expected);
		expect(shape(local, input).serialize()).toBe(expected);

		const output = new GlyphBuffer();
		shapeInto(local, input, output);
		expect(output.serialize()).toBe(expected);
		expect(shape(original, input).serialize()).toBe(item.expected);
	});
}

for (const [item, tableKey] of [
	[contextualCases[0]!, "gsub"],
	[contextualCases[1]!, "gpos"],
] as const) {
	test(`shaping uses the edited ${tableKey} lookup list on a parsed table`, async () => {
		const fontPath = "reference/rustybuzz/benches/fonts/NotoSans-Regular.ttf";
		const input = new UnicodeBuffer().addStr(item.text).setScript(item.script);
		const direct = await Font.fromFile(fontPath);
		direct[tableKey]!.lookups = [];
		const expected = shape(direct, input).serialize();
		expect(expected).toBe(item.withoutTarget);

		const output = new GlyphBuffer();
		for (const warm of [false, true]) {
			for (const useGetter of [false, true]) {
				const font = await Font.fromFile(fontPath);
				const table = font[tableKey]!;
				if (warm) expect(table.lookups.length).toBeGreaterThan(0);
				const lookups: typeof table.lookups = [];
				Object.defineProperty(
					table,
					"lookups",
					useGetter ? { get: () => lookups } : { value: lookups },
				);
				expect(table.lookups).toBe(lookups);
				expect(shape(font, input).serialize()).toBe(expected);
				shapeInto(font, input, output);
				expect(output.serialize()).toBe(expected);
			}
		}
	});
}

for (const item of contextualCases) {
	test(`a descriptor replacement changes cached ${item.key} resolution`, async () => {
		const fontPath = "reference/rustybuzz/benches/fonts/NotoSans-Regular.ttf";
		const input = new UnicodeBuffer().addStr(item.text).setScript(item.script);
		const output = new GlyphBuffer();
		const sibling =
			item.key === "gsubLookupMap" ? "gposLookupMap" : "gsubLookupMap";

		const direct = await Font.fromFile(fontPath);
		const directPlan = createShapePlan(direct, item.script, null, "ltr");
		directPlan[item.key] = new Map();
		expect(shape(direct, input).serialize()).toBe(item.withoutTarget);

		for (const warm of [false, true]) {
			for (const useGetter of [false, true]) {
				const font = await Font.fromFile(fontPath);
				const plan = createShapePlan(font, item.script, null, "ltr");
				const descriptor = Object.getOwnPropertyDescriptor(plan, item.key)!;
				const original = warm ? plan[item.key] : undefined;
				const siblingMap = plan[sibling];
				const replacement = new Map();
				const override = useGetter
					? { get: () => replacement }
					: { value: replacement };
				const child = Object.create(plan, { [item.key]: override });
				expect(child[item.key]).toBe(replacement);
				expect(shape(font, input).serialize()).toBe(item.expected);

				Object.defineProperty(plan, item.key, override);
				expect(createShapePlan(font, item.script, null, "ltr")).toBe(plan);
				expect(plan[item.key]).toBe(replacement);
				expect(plan[sibling]).toBe(siblingMap);
				expect(shape(font, input).serialize()).toBe(item.withoutTarget);
				shapeInto(font, input, output);
				expect(output.serialize()).toBe(item.withoutTarget);

				Object.defineProperty(plan, item.key, descriptor);
				if (original) expect(plan[item.key]).toBe(original);
				expect(shape(font, input).serialize()).toBe(item.expected);

				const sameMap = plan[item.key];
				Object.defineProperty(plan, item.key, { value: sameMap });
				expect(shape(font, input).serialize()).toBe(item.expected);
				expect(sameMap.delete(item.target)).toBe(true);
				expect(shape(font, input).serialize()).toBe(item.withoutTarget);
			}
		}
	});
}
