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

// Plans only query these sets. A caller's overrides get their own copy.
const commonFeatures = [
	"ccmp",
	"locl",
	"rlig",
	"rclt",
	"calt",
	"liga",
	"kern",
	"mark",
	"mkmk",
];
function featureSet(extra: string[], ligatures = true): ReadonlySet<Tag> {
	const features = new Set(
		[...commonFeatures, ...extra].map((name) => tag(name)),
	);
	if (!ligatures) features.delete(tag("liga"));
	return features;
}
const defaults = featureSet([]);
const syriac = featureSet(getSyriacFeatures());
const arabic = featureSet(getArabicFeatures());
const mongolian = featureSet(getMongolianFeatures());
const tibetan = featureSet(getTibetanFeatures());
const ethiopic = featureSet(getEthiopicFeatures());
const georgian = featureSet(getGeorgianFeatures());
const thaiLao = featureSet(["dist"]);
const khmer = featureSet(
	[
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
	],
	false,
);
const basicIndic = [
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
];
const myanmar = featureSet(basicIndic, false);
const devanagari = featureSet(
	[...basicIndic, "nukt", "akhn", "rkrf", "half", "vatu", "cjct", "haln"],
	false,
);
function defaultFeatures(script: string): ReadonlySet<Tag> {
	switch (script) {
		case "deva":
			return devanagari;
		case "khmr":
			return khmer;
		case "mymr":
			return myanmar;
		case "thai":
		case "lao ":
			return thaiLao;
	}
	const scriptTag = script.padEnd(4, " ");
	if (usesSyriac(scriptTag)) return syriac;
	switch (scriptTag.toLowerCase()) {
		case "arab":
		case "mand":
		case "nko ":
		case "nkoo":
			return arabic;
	}
	if (usesMongolian(scriptTag)) return mongolian;
	if (usesTibetan(scriptTag)) return tibetan;
	if (usesEthiopic(scriptTag)) return ethiopic;
	if (usesGeorgian(scriptTag)) return georgian;
	return defaults;
}

function withOverrides(base: ReadonlySet<Tag>, overrides: ShapeFeature[]) {
	const enabled = new Set(base);
	for (const feature of overrides) {
		if (feature.enabled) enabled.add(feature.tag);
		else enabled.delete(feature.tag);
	}
	return enabled;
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

	const base = defaultFeatures(script);
	const enabledFeatures = userFeatures.length
		? withOverrides(base, userFeatures)
		: base;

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
	enabledFeatures: ReadonlySet<Tag>,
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
	let featureSubstitutions: Map<uint16, uint16[]> | undefined;
	if (matchingVariation) {
		featureSubstitutions = new Map();
		const subs = matchingVariation.featureTableSubstitution.substitutions;
		for (let i = 0; i < subs.length; i++) {
			const subst = subs[i]!;
			featureSubstitutions.set(
				subst.featureIndex,
				subst.alternateFeature.lookupListIndices,
			);
		}
	}

	const indexed = layoutLookups<unknown>(gsub);
	// Stage numbers start at one. Zero sorts after all ordered stages.
	// Use one byte per lookup in the font, including unsupported lookups.
	const order = stages ? new Uint8Array(indexed.length) : undefined;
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
			const substitutedLookups = featureSubstitutions?.get(featureIndex);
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
			const stage = stages?.indexOf(feature) ?? -1;
			for (const index of lookups) {
				if (index >= indexed.length) continue;
				if (policy !== undefined) {
					joiners ??= new Map();
					joiners.set(index, policy);
				}
				if (order && stage >= 0 && (!order[index] || stage + 1 < order[index]!))
					order[index] = stage + 1;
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
	const sortedIndices = [...lookupIndices.keys()];
	const last = (stages?.length ?? 0) + 1;
	sortedIndices.sort(
		order
			? (a, b) => (order[a] || last) - (order[b] || last) || a - b
			: (a, b) => a - b,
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
