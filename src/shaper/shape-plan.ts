import type { Font } from "../font/font.ts";
import type {
	AnyGposLookup,
	GposTable,
	VariationDelta,
} from "../font/tables/gpos.ts";
import {
	type AnyGsubLookup,
	GsubLookupType,
	type GsubTable,
} from "../font/tables/gsub.ts";
import { rawVariationDelta } from "../font/tables/hvar.ts";
import { isVariationIndexTable } from "../layout/structures/device.ts";
import { findMatchingFeatureVariation } from "../layout/structures/feature-variations.ts";
import {
	findLangSys,
	layoutLookups,
	preferredScript,
	selectedFeature,
} from "../layout/structures/layout-common.ts";
import type { Tag, uint16 } from "../types.ts";
import { FeatureTags, tag } from "../types.ts";
import { ArabicFeatureMask, getArabicFeatures } from "./complex/arabic.ts";
import { getEthiopicFeatures, usesEthiopic } from "./complex/ethiopic.ts";
import { getGeorgianFeatures, usesGeorgian } from "./complex/georgian.ts";
import { IndicFeatureMask } from "./complex/indic.ts";
import { getMongolianFeatures, usesMongolian } from "./complex/mongolian.ts";
import { MyanmarFeatureMask } from "./complex/myanmar.ts";
import { getSyriacFeatures, usesSyriac } from "./complex/syriac.ts";
import { getTibetanFeatures, usesTibetan } from "./complex/tibetan.ts";

// Keep one plan inline until the font needs another combination of settings.
type PlanCache = { key: string; plan: ShapePlan } | Map<string, ShapePlan>;
const shapePlanCache = new WeakMap<Font, PlanCache>();

/** Maximum cache size per font */
const MAX_CACHE_SIZE = 64;

/** Feature with optional value */
export interface ShapeFeature {
	tag: Tag;
	enabled: boolean;
}

// Automatic substitutions can skip implicit joiners. Standard mark attachment stops at ZWJ.
export enum JoinerPolicy {
	Skip,
	Block,
	ContextOnly,
}

/** Lookup entry with index */
export interface LookupEntry<T> {
	index: number;
	lookup: T;
	/** Required script feature bits. Omitted for unconditional lookups. */
	featureMask?: number;
	joinerPolicy?: JoinerPolicy;
	perSyllable?: boolean;
}

// Context records address the original lookup list. Resolve only the
// referenced entry until a caller asks for the full mutable map.
export const nestedLookups = Symbol("nestedLookups");

/** Collected lookups for shaping */
export interface ShapePlan {
	[nestedLookups]?: {
		gsub: GsubTable | null;
		gpos: GposTable | null;
		delta?: VariationDelta;
		rawDelta?: VariationDelta;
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
const rvrnTag = tag("rvrn");
const commonFeatures = [
	"rvrn",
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
const {
	clig: cligTag,
	liga: ligaTag,
	rlig: rligTag,
	mark: markTag,
	mkmk: mkmkTag,
} = FeatureTags;

function featureSet(extra: string[], ligatures = true): ReadonlySet<Tag> {
	const features = new Set(
		[...commonFeatures, ...extra].map((name) => tag(name)),
	);
	if (!ligatures) features.delete(ligaTag);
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
	// With a fixed-width script, the language needs no length field.
	// These keys have at least six characters and start with a sign.
	// Script-only keys have four or five. Framed keys start with a digit.
	if (script.length === 4 && !userFeatures.length && !axisCoords) {
		if (!language) return direction === "ltr" ? script : `${script}|`;
		return direction === "ltr"
			? `+${script}${language}`
			: `-${script}${language}`;
	}

	// Tags can contain separators. Frame the two strings by length, then
	// keep feature tags numeric and in order because the last setting wins.
	const lang = language ?? "";
	let key = `${script.length}:${lang.length}:${script}${lang}${direction}|`;
	for (const feature of userFeatures)
		key += `${feature.tag}:${feature.enabled ? 1 : 0},`;

	// An empty list evaluates variation conditions at zero. A missing list
	// bypasses them. Preserve exact values near condition boundaries.
	return axisCoords ? `${key}|${axisCoords.join(",")}` : key;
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
	// Without variation rules an empty coordinate list is equivalent
	// to omitting it and should reuse the same plan.
	if (
		axisCoords?.length === 0 &&
		!font.gsub?.featureVariations &&
		!font.gpos?.featureVariations
	)
		axisCoords = null;
	const cacheKey = getCacheKey(
		script,
		language,
		direction,
		userFeatures,
		axisCoords,
	);

	const cache = shapePlanCache.get(font);
	if (cache instanceof Map) {
		const hit = cache.get(cacheKey);
		if (hit) return hit;
	} else if (cache?.key === cacheKey) return cache.plan;

	const plan = createShapePlanInternal(
		font,
		script,
		language,
		direction,
		userFeatures,
		axisCoords,
	);

	if (!cache) {
		shapePlanCache.set(font, { key: cacheKey, plan });
	} else if (cache instanceof Map) {
		if (cache.size >= MAX_CACHE_SIZE) {
			const oldest = cache.keys().next().value;
			if (oldest !== undefined) cache.delete(oldest);
		}
		cache.set(cacheKey, plan);
	} else {
		// Preserve the original insertion order for eviction.
		const plans = new Map<string, ShapePlan>();
		plans.set(cache.key, cache.plan);
		plans.set(cacheKey, plan);
		shapePlanCache.set(font, plans);
	}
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
		font,
		font.gsub,
		scriptTag,
		languageTag,
		enabledFeatures,
		axisCoords,
		script === "deva" || script === "mymr" ? indicStages : undefined,
	) as LookupEntry<AnyGsubLookup>[];

	// Collect GPOS lookups (with feature variations support)
	const gposLookups = collectLookups(
		font,
		font.gpos,
		scriptTag,
		languageTag,
		enabledFeatures,
		axisCoords,
	) as LookupEntry<AnyGposLookup>[];

	// Nested contextual lookups reference the global lookup list, not just the
	// top-level feature-selected subset collected above.
	const nested: NonNullable<ShapePlan[typeof nestedLookups]> = {
		gsub: font.gsub,
		gpos: font.gpos,
	};
	if (axisCoords?.length && gposLookups.length) {
		// A face can be retuned after its plan is cached. Keep this plan's
		// coordinates and resolve only the variation indices actually used.
		const coords = axisCoords.slice();
		const rawDelta: VariationDelta = (index) => {
			if (!isVariationIndexTable(index)) return 0;
			const store = font.gdef?.itemVariationStore;
			return store
				? rawVariationDelta(
						store,
						index.deltaSetOuterIndex,
						index.deltaSetInnerIndex,
						coords,
					)
				: 0;
		};
		nested.rawDelta = rawDelta;
		nested.delta = (index) => Math.round(rawDelta(index));
	}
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
		set gsubLookupMap(value: ShapePlan["gsubLookupMap"]) {
			gsubLookupMap = value;
			nested.gsub = null;
		},
		get gposLookupMap() {
			gposLookupMap ??= buildLookupMap(font.gpos);
			nested.gpos = null;
			return gposLookupMap;
		},
		set gposLookupMap(value: ShapePlan["gposLookupMap"]) {
			gposLookupMap = value;
			nested.gpos = null;
		},
	};
}

const devaTag = tag("deva");
const mymrTag = tag("mymr");
const arabTag = tag("arab");
const phagTag = tag("phag");
const ccmpTag = tag("ccmp");
const loclTag = tag("locl");
const dev2Tag = tag("dev2");
const mym2Tag = tag("mym2");
const defaultTag = tag("DFLT");
const latnTag = tag("latn");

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
function collectLookups(
	font: Font,
	gsub: GsubTable | GposTable | null,
	scriptTag: Tag,
	languageTag: Tag | null,
	enabledFeatures: ReadonlySet<Tag>,
	axisCoords: number[] | null,
	stages?: Tag[],
): LookupEntry<unknown>[] {
	if (!gsub) return [];
	const forms =
		scriptTag === devaTag
			? indicForms
			: stages && scriptTag === mymrTag
				? myanmarForms
				: scriptTag === arabTag || scriptTag === phagTag
					? joiningForms
					: undefined;

	// Find script
	const modernTag =
		scriptTag === devaTag ? dev2Tag : scriptTag === mymrTag ? mym2Tag : null;
	const script = preferredScript(
		gsub.scriptList,
		modernTag ?? scriptTag,
		modernTag ? scriptTag : undefined,
		defaultTag,
		latnTag,
	);
	if (!script) return [];

	// Find language system
	const langSys = findLangSys(script, languageTag);
	if (!langSys) return [];
	if (langSys.requiredFeatureIndex === 0xffff && !langSys.featureIndices.length)
		return [];

	// Get feature variations substitutions if applicable
	const featureVariations = axisCoords && gsub.featureVariations;
	const matchingVariation =
		featureVariations && axisCoords
			? findMatchingFeatureVariation(
					featureVariations,
					axisCoords,
					font.fvar === null ? 0 : font.fvar?.axes.length,
				)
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
	let order = stages ? new Uint8Array(indexed.length) : undefined;
	// Keep one entry per selected lookup, even when several features share it.
	const entries: LookupEntry<unknown>[] = new Array(indexed.length);
	const result: LookupEntry<unknown>[] = [];
	// Process required lookups with the same joiner policy and stage ordering.
	const featureIndices = langSys.featureIndices;
	const required = langSys.requiredFeatureIndex;
	for (let f = required === 0xffff ? 0 : -1; f < featureIndices.length; f++) {
		const featureIndex = f < 0 ? required : featureIndices[f]!;
		const featureRecord = selectedFeature(
			gsub.featureList,
			featureIndex,
			f < 0 ? undefined : enabledFeatures,
		);
		if (!featureRecord) continue;
		// Check if this feature has a substitution
		const substitutedLookups = featureSubstitutions?.get(featureIndex);
		const lookups =
			substitutedLookups ?? featureRecord.feature.lookupListIndices;
		const mask = f < 0 ? 0 : (forms?.get(featureRecord.featureTag) ?? 0);
		const feature = featureRecord.featureTag;
		// USE applies composition and localization within a syllable.
		const perSyllable =
			scriptTag === phagTag && (feature === ccmpTag || feature === loclTag);
		const policy =
			feature === markTag || feature === mkmkTag
				? JoinerPolicy.Block
				: feature === cligTag || feature === ligaTag || feature === rligTag
					? JoinerPolicy.Skip
					: feature === ccmpTag || feature === loclTag
						? JoinerPolicy.ContextOnly
						: undefined;
		// Required variations run before the script stages, even when
		// their lookup indices follow the standard lookups in the font.
		let stage = 0;
		if (feature === rvrnTag) {
			order ??= new Uint8Array(indexed.length);
			stage = 1;
		} else if (stages) {
			const index = stages.indexOf(feature);
			if (index >= 0) stage = index + 2;
		}
		for (const index of lookups) {
			if (index >= indexed.length) continue;
			let entry = entries[index];
			if (!entry) {
				const lookup = indexed.get(index);
				if (!lookup) continue;
				entry = { index, lookup };
				if (mask) entry.featureMask = mask;
				if (perSyllable) entry.perSyllable = true;
				entries[index] = entry;
				result.push(entry);
			} else if (entry.featureMask) {
				// An unconditional feature overrides any form restriction.
				if (mask) entry.featureMask |= mask;
				else delete entry.featureMask;
			}
			if (!perSyllable && entry.perSyllable) delete entry.perSyllable;
			// Arabic ligatures must match a ZWJ explicitly. Contextual
			// lookups under the same features still inspect either side of it.
			if (policy !== undefined)
				entry.joinerPolicy =
					policy === JoinerPolicy.Skip &&
					scriptTag === arabTag &&
					(entry.lookup as AnyGsubLookup).type === GsubLookupType.Ligature
						? JoinerPolicy.ContextOnly
						: policy;
			if (order && stage && (!order[index] || stage < order[index]!))
				order[index] = stage;
		}
	}

	if (result.length < 2) return result;
	// The index already has file order. Scan it when that costs at most
	// eight slots per selected lookup. Sort sparse and staged plans below.
	if (!order && entries.length <= 8 * result.length) {
		let n = 0;
		for (let i = 0; i < entries.length; i++) {
			const item = entries[i];
			if (item) result[n++] = item;
		}
		return result;
	}
	const last = (stages?.length ?? 0) + 2;
	result.sort(
		order
			? (a, b) =>
					(order[a.index] || last) - (order[b.index] || last) ||
					a.index - b.index
			: (a, b) => a.index - b.index,
	);

	return result;
}
