import type { Font } from "../font/font.ts";
import type { AnyGposLookup, GposTable } from "../font/tables/gpos.ts";
import type { AnyGsubLookup, GsubTable } from "../font/tables/gsub.ts";
import {
	type FeatureVariations,
	findMatchingFeatureVariation,
} from "../layout/structures/feature-variations.ts";
import {
	findLangSys,
	findScript,
	getFeature,
	layoutLookups,
} from "../layout/structures/layout-common.ts";
import type { Tag, uint16 } from "../types.ts";
import { tag, tagToString } from "../types.ts";
import { ArabicFeatureMask, getArabicFeatures } from "./complex/arabic.ts";
import { getEthiopicFeatures, usesEthiopic } from "./complex/ethiopic.ts";
import { getGeorgianFeatures, usesGeorgian } from "./complex/georgian.ts";
import { IndicFeatureMask } from "./complex/indic.ts";
import { getMongolianFeatures, usesMongolian } from "./complex/mongolian.ts";
import { MyanmarFeatureMask } from "./complex/myanmar.ts";
import { getSyriacFeatures, usesSyriac } from "./complex/syriac.ts";
import { getTibetanFeatures, usesTibetan } from "./complex/tibetan.ts";

/** Shape plan cache for reusing computed plans */
const shapePlanCache = new WeakMap<Font, Map<string, ShapePlan>>();

/** Maximum cache size per font */
const MAX_CACHE_SIZE = 64;

/** Feature with optional value */
export interface ShapeFeature {
	tag: Tag;
	enabled: boolean;
}

// Ligatures can skip an implicit ZWJ. Standard mark attachment stops at it.
export enum JoinerPolicy {
	Skip,
	Block,
}

/** Lookup entry with index */
export interface LookupEntry<T> {
	index: number;
	lookup: T;
	/** Required script feature bits. Omitted for unconditional lookups. */
	featureMask?: number;
	joinerPolicy?: JoinerPolicy;
}

// Context records address the original lookup list. Resolve only the
// referenced entry until a caller asks for the full mutable map.
export const nestedLookups = Symbol("nestedLookups");

/** Collected lookups for shaping */
export interface ShapePlan {
	[nestedLookups]?: {
		gsub: GsubTable | null;
		gpos: GposTable | null;
	};
	script: Tag;
	language: Tag | null;
	direction: "ltr" | "rtl";

	/** GSUB lookups to apply, in order */
	gsubLookups: LookupEntry<AnyGsubLookup>[];

	/** GPOS lookups to apply, in order */
	gposLookups: LookupEntry<AnyGposLookup>[];

	/** Fast O(1) lookup by index for nested GSUB lookups */
	gsubLookupMap: Map<number, LookupEntry<AnyGsubLookup>>;

	/** Fast O(1) lookup by index for nested GPOS lookups */
	gposLookupMap: Map<number, LookupEntry<AnyGposLookup>>;
}

function buildLookupMap<T>(
	table: { lookups: T[] } | null,
): Map<number, LookupEntry<T>> {
	const lookupMap = new Map<number, LookupEntry<T>>();
	if (!table) return lookupMap;
	const lookups = layoutLookups(table);

	for (let i = 0; i < lookups.length; i++) {
		const lookup = lookups.get(i);
		if (!lookup) continue;
		lookupMap.set(i, { index: i, lookup });
	}

	return lookupMap;
}

/** Baseline GSUB features (always enabled) */
const DEFAULT_GSUB_FEATURES = [
	"ccmp", // Glyph composition/decomposition
	"locl", // Localized forms
	"rlig", // Required ligatures
	"rclt", // Required contextual alternates
	"calt", // Contextual alternates
	"liga", // Standard ligatures
];

/** Default GPOS features (always enabled) */
const DEFAULT_GPOS_FEATURES = [
	"kern", // Kerning
	"mark", // Mark positioning
	"mkmk", // Mark-to-mark positioning
];

/** Script-specific default GSUB features */
function getDefaultGsubFeatures(script: string): string[] {
	const features = new Set<string>(DEFAULT_GSUB_FEATURES);
	const scriptTag = script.padEnd(4, " ");
	const scriptLower = scriptTag.toLowerCase();

	if (usesSyriac(scriptTag)) {
		for (const feature of getSyriacFeatures()) {
			features.add(feature);
		}
	} else if (
		scriptLower === "arab" ||
		scriptLower === "mand" ||
		scriptLower === "nko " ||
		scriptLower === "nkoo"
	) {
		for (const feature of getArabicFeatures()) {
			features.add(feature);
		}
	} else if (usesMongolian(scriptTag)) {
		for (const feature of getMongolianFeatures()) {
			features.add(feature);
		}
	} else if (usesTibetan(scriptTag)) {
		for (const feature of getTibetanFeatures()) {
			features.add(feature);
		}
	} else if (usesEthiopic(scriptTag)) {
		for (const feature of getEthiopicFeatures()) {
			features.add(feature);
		}
	} else if (usesGeorgian(scriptTag)) {
		for (const feature of getGeorgianFeatures()) {
			features.add(feature);
		}
	}

	return [...features];
}

/** Generate cache key for shape plan */
function getCacheKey(
	script: string,
	language: string | null,
	direction: "ltr" | "rtl",
	userFeatures: ShapeFeature[],
	axisCoords: number[] | null,
): string {
	// A bare four-character tag is unique to a default LTR plan. RTL adds
	// one character. Composite keys need at least four separators and a
	// three-character direction, even when the script string is empty.
	if (userFeatures.length === 0 && !axisCoords?.length) {
		if (!language && script.length === 4)
			return direction === "ltr" ? script : `${script}|`;
		return `${script}|${language ?? ""}|${direction}||`;
	}

	// The last setting wins for repeated tags. Sorting would erase that order.
	const featuresKey = userFeatures
		.map((f) => `${tagToString(f.tag)}:${f.enabled ? "1" : "0"}`)
		.join(",");
	// Even a small rounding error can move an axis across a condition boundary.
	const coordsKey = axisCoords?.join(",") ?? "";
	return `${script}|${language || ""}|${direction}|${featuresKey}|${coordsKey}`;
}

/** Get or create a cached shape plan */
export function getOrCreateShapePlan(
	font: Font,
	script: string,
	language: string | null,
	direction: "ltr" | "rtl",
	userFeatures: ShapeFeature[] = [],
	axisCoords: number[] | null = null,
): ShapePlan {
	const cacheKey = getCacheKey(
		script,
		language,
		direction,
		userFeatures,
		axisCoords,
	);

	// Get or create font's cache map
	let fontCache = shapePlanCache.get(font);
	if (!fontCache) {
		fontCache = new Map();
		shapePlanCache.set(font, fontCache);
	}

	// Check cache
	const cached = fontCache.get(cacheKey);
	if (cached) {
		return cached;
	}

	// Create new plan
	const plan = createShapePlanInternal(
		font,
		script,
		language,
		direction,
		userFeatures,
		axisCoords,
	);

	// Evict if cache is too large
	if (fontCache.size >= MAX_CACHE_SIZE) {
		const firstKey = fontCache.keys().next().value;
		if (firstKey !== undefined) {
			fontCache.delete(firstKey);
		}
	}

	fontCache.set(cacheKey, plan);
	return plan;
}

/** Create a shape plan for the given font and settings */
export function createShapePlan(
	font: Font,
	script: string,
	language: string | null,
	direction: "ltr" | "rtl",
	userFeatures: ShapeFeature[] = [],
	axisCoords: number[] | null = null,
): ShapePlan {
	// Use caching by default
	return getOrCreateShapePlan(
		font,
		script,
		language,
		direction,
		userFeatures,
		axisCoords,
	);
}

/** Create a shape plan without caching */
function createShapePlanInternal(
	font: Font,
	script: string,
	language: string | null,
	direction: "ltr" | "rtl",
	userFeatures: ShapeFeature[] = [],
	axisCoords: number[] | null = null,
): ShapePlan {
	const scriptTag = tag(script.padEnd(4, " "));
	const languageTag = language ? tag(language.padEnd(4, " ")) : null;

	// Collect enabled features
	const enabledFeatures = new Set<Tag>();

	// Add default features
	const gsubDefaults = getDefaultGsubFeatures(script);
	for (let i = 0; i < gsubDefaults.length; i++) {
		enabledFeatures.add(tag(gsubDefaults[i]!));
	}
	for (let i = 0; i < DEFAULT_GPOS_FEATURES.length; i++) {
		enabledFeatures.add(tag(DEFAULT_GPOS_FEATURES[i]!));
	}

	// COENG pairs can form pre-, below- or post-base glyphs. Select
	// contextual forms and attachment lookups before applying user overrides.
	if (script === "khmr") {
		enabledFeatures.delete(tag("liga"));
		for (const feature of [
			"pref",
			"abvf",
			"abvs",
			"abvm",
			"blwf",
			"pstf",
			"pres",
			"blws",
			"psts",
			"clig",
			"dist",
			"blwm",
		]) {
			enabledFeatures.add(tag(feature));
		}
	}

	if (script === "thai" || script === "lao ") enabledFeatures.add(tag("dist"));
	if (script === "deva" || script === "mymr") {
		enabledFeatures.delete(tag("liga"));
		for (const feature of [
			"rphf",
			"pref",
			"blwf",
			"pstf",
			"pres",
			"abvs",
			"blws",
			"psts",
			"dist",
			"abvm",
			"blwm",
		])
			enabledFeatures.add(tag(feature));
		if (script === "deva")
			for (const feature of [
				"nukt",
				"akhn",
				"rkrf",
				"half",
				"vatu",
				"cjct",
				"haln",
			])
				enabledFeatures.add(tag(feature));
	}
	// Apply user features
	for (let i = 0; i < userFeatures.length; i++) {
		const feat = userFeatures[i]!;
		if (feat.enabled) {
			enabledFeatures.add(feat.tag);
		} else {
			enabledFeatures.delete(feat.tag);
		}
	}

	// Collect GSUB lookups (with feature variations support)
	const gsubLookups = collectLookups(
		font.gsub,
		scriptTag,
		languageTag,
		enabledFeatures,
		axisCoords,
		script === "deva" || script === "mymr" ? indicStages : undefined,
	) as LookupEntry<AnyGsubLookup>[];

	// Collect GPOS lookups (with feature variations support)
	const gposLookups = collectLookups(
		font.gpos,
		scriptTag,
		languageTag,
		enabledFeatures,
		axisCoords,
	) as LookupEntry<AnyGposLookup>[];

	// Nested contextual lookups reference the global lookup list, not just the
	// top-level feature-selected subset collected above.
	const nested = {
		gsub: font.gsub,
		gpos: font.gpos,
	};
	let gsubLookupMap: ShapePlan["gsubLookupMap"] | undefined;
	let gposLookupMap: ShapePlan["gposLookupMap"] | undefined;

	return {
		script: scriptTag,
		language: languageTag,
		direction,
		gsubLookups,
		gposLookups,
		[nestedLookups]: nested,
		get gsubLookupMap() {
			gsubLookupMap ??= buildLookupMap(font.gsub);
			nested.gsub = null;
			return gsubLookupMap;
		},
		get gposLookupMap() {
			gposLookupMap ??= buildLookupMap(font.gpos);
			nested.gpos = null;
			return gposLookupMap;
		},
	};
}

// Low four bits assigned by setupArabicMasks.
const joiningForms = new Map([
	[tag("isol"), ArabicFeatureMask.Isol],
	[tag("fina"), ArabicFeatureMask.Fina],
	[tag("medi"), ArabicFeatureMask.Medi],
	[tag("init"), ArabicFeatureMask.Init],
]);

const myanmarForms = new Map([[tag("blwf"), MyanmarFeatureMask.blwf]]);

const indicForms = new Map([
	[tag("half"), IndicFeatureMask.half],
	[tag("rphf"), IndicFeatureMask.rphf],
]);

// Basic shaping features run in script order. Presentation features
// share a final stage and run in font lookup order.
const indicStages = [
	"locl",
	"ccmp",
	"nukt",
	"akhn",
	"rphf",
	"rkrf",
	"pref",
	"blwf",
	"half",
	"abvf",
	"pstf",
	"vatu",
	"cjct",
].map((f) => tag(f));
function collectLookups<T extends { lookups: unknown[] }>(
	table: T | null,
	scriptTag: Tag,
	languageTag: Tag | null,
	enabledFeatures: Set<Tag>,
	axisCoords: number[] | null,
	stages?: Tag[],
): LookupEntry<unknown>[] {
	if (!table) return [];

	const gsub = table as unknown as GsubTable | GposTable;
	// Zero means unconditional. A lookup can belong to more than one feature.
	const lookupIndices = new Map<number, number>();
	const forms =
		scriptTag === tag("deva")
			? indicForms
			: stages && scriptTag === tag("mymr")
				? myanmarForms
				: scriptTag === tag("arab")
					? joiningForms
					: undefined;
	const order = stages ? new Map<number, number>() : undefined;

	// Find script
	const modernTag =
		scriptTag === tag("deva")
			? tag("dev2")
			: scriptTag === tag("mymr")
				? tag("mym2")
				: null;
	let script =
		(modernTag && findScript(gsub.scriptList, modernTag)) ||
		findScript(gsub.scriptList, scriptTag);
	if (!script) {
		// Try DFLT script
		script = findScript(gsub.scriptList, tag("DFLT"));
	}
	if (!script) {
		// Try latn as fallback
		script = findScript(gsub.scriptList, tag("latn"));
	}
	if (!script) return [];

	// Find language system
	const langSys = findLangSys(script, languageTag);
	if (!langSys) return [];

	// Get feature variations substitutions if applicable
	const featureVariations = (gsub as { featureVariations?: FeatureVariations })
		.featureVariations;
	const matchingVariation =
		featureVariations && axisCoords
			? findMatchingFeatureVariation(featureVariations, axisCoords)
			: null;

	// Build a map of feature indices to their substituted lookup lists
	const featureSubstitutions = new Map<uint16, uint16[]>();
	if (matchingVariation) {
		const subs = matchingVariation.featureTableSubstitution.substitutions;
		for (let i = 0; i < subs.length; i++) {
			const subst = subs[i]!;
			featureSubstitutions.set(
				subst.featureIndex,
				subst.alternateFeature.lookupListIndices,
			);
		}
	}

	let joiners: Map<number, JoinerPolicy> | undefined;
	// Process required lookups with the same joiner policy and stage ordering.
	const featureIndices = langSys.featureIndices;
	const required = langSys.requiredFeatureIndex;
	for (let f = required === 0xffff ? 0 : -1; f < featureIndices.length; f++) {
		const featureIndex = f < 0 ? required : featureIndices[f]!;
		const featureRecord = getFeature(gsub.featureList, featureIndex);
		if (!featureRecord) continue;

		if (f < 0 || enabledFeatures.has(featureRecord.featureTag)) {
			// Check if this feature has a substitution
			const substitutedLookups = featureSubstitutions.get(featureIndex);
			const lookups =
				substitutedLookups ?? featureRecord.feature.lookupListIndices;
			const mask = f < 0 ? 0 : (forms?.get(featureRecord.featureTag) ?? 0);
			const feature = featureRecord.featureTag;
			const policy =
				feature === tag("mark") || feature === tag("mkmk")
					? JoinerPolicy.Block
					: feature === tag("clig") ||
							feature === tag("liga") ||
							feature === tag("rlig")
						? JoinerPolicy.Skip
						: undefined;
			for (const index of lookups) {
				if (policy !== undefined) {
					joiners ??= new Map();
					joiners.set(index, policy);
				}
				if (stages && order) {
					const stage = stages.indexOf(featureRecord.featureTag);
					if (stage >= 0)
						order.set(index, Math.min(stage, order.get(index) ?? Infinity));
				}
				const previous = lookupIndices.get(index);
				lookupIndices.set(
					index,
					previous === 0 || mask === 0 ? 0 : (previous ?? 0) | mask,
				);
			}
		}
	}

	// Convert to sorted array with lookup objects
	const result: LookupEntry<unknown>[] = [];
	const indexed = layoutLookups<unknown>(gsub);
	const sortedIndices = [...lookupIndices.keys()].sort(
		(a, b) =>
			(order?.get(a) ?? indicStages.length) -
				(order?.get(b) ?? indicStages.length) || a - b,
	);

	for (let i = 0; i < sortedIndices.length; i++) {
		const index = sortedIndices[i]!;
		const lookup = indexed.get(index);
		if (lookup) {
			const featureMask = lookupIndices.get(index);
			const entry: LookupEntry<unknown> = { index, lookup };
			if (featureMask) entry.featureMask = featureMask;
			const policy = joiners?.get(index);
			if (policy !== undefined) entry.joinerPolicy = policy;
			result.push(entry);
		}
	}

	return result;
}
