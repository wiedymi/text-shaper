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
	defineInheritedLayoutValue,
	findFeatureIndex,
	findLangSys,
	findScript,
	hasFeatureTag,
	layoutLookups,
	preferredScript,
	selectedFeature,
} from "../layout/structures/layout-common.ts";
import type { Tag, uint16 } from "../types.ts";
import { FeatureTags, tag, tagToString } from "../types.ts";
import { joiningUseScripts, usesUSE } from "../unicode/script.ts";
import { ArabicFeatureMask, getArabicFeatures } from "./complex/arabic.ts";
import { getEthiopicFeatures, usesEthiopic } from "./complex/ethiopic.ts";
import { getGeorgianFeatures, usesGeorgian } from "./complex/georgian.ts";
import { HangulFeatureMask } from "./complex/hangul.ts";
import { IndicFeatureMask } from "./complex/indic.ts";
import { KhmerFeatureMask } from "./complex/khmer.ts";
import { getMongolianFeatures, usesMongolian } from "./complex/mongolian.ts";
import { MyanmarFeatureMask } from "./complex/myanmar.ts";
import { getSyriacFeatures, usesSyriac } from "./complex/syriac.ts";
import { getTibetanFeatures, usesTibetan } from "./complex/tibetan.ts";
import { FractionMask, fractionFeatures } from "./fractions.ts";
import { isVerticalFeatureList } from "./vertical.ts";

// Keep one plan inline until the font needs another combination of settings.
type PlanCache = { key: string; plan: ShapePlan } | Map<string, ShapePlan>;
const shapePlanCache = new WeakMap<Font, PlanCache>();

/** Maximum cache size per font */
const MAX_CACHE_SIZE = 64;

/** OpenType feature tag with an on/off setting for the whole shaping run. */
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

const hebrewMarkFeature = Symbol("hebrewMarkFeature");

/** Lookup entry with index */
export interface LookupEntry<T> {
	index: number;
	lookup: T;
	/** Required feature bits. Omitted for unconditional lookups. */
	featureMask?: number;
	joinerPolicy?: JoinerPolicy;
	perSyllable?: boolean;
	beforeReorder?: boolean;
	usePref?: boolean;
	useReph?: boolean;
	[hebrewMarkFeature]?: true;
}

export function hasHebrewMarkAttachment(
	lookups: LookupEntry<unknown>[],
): boolean {
	return lookups.some((entry) => entry[hebrewMarkFeature]);
}

// Context records address the original lookup list. Resolve only the
// referenced entry until a caller asks for the full mutable map.
export const nestedLookups = Symbol("nestedLookups");

/** Collected lookups for shaping */
export interface ShapePlan {
	[nestedLookups]?: {
		gsub: GsubTable | null;
		gpos: GposTable | null;
		gsubMapGetter?: () => ShapePlan["gsubLookupMap"];
		gposMapGetter?: () => ShapePlan["gposLookupMap"];
		verticalFallback?: boolean;
		automaticFractions?: number;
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
const vertTag = tag("vert");
const rtlmTag = tag("rtlm");
const rtlFeatures = new Set([tag("rtla"), rtlmTag]);
const ltrFeatures = new Set([tag("ltra"), tag("ltrm")]);
// This bit belongs to a lookup's mask only. Glyphs use the high bits for
// syllable indices, so derive mirroring eligibility from their code points.
export const rtlmFallbackMask = 0x10000;
const commonFeatures = [
	"rvrn",
	"ccmp",
	"locl",
	"rlig",
	"rclt",
	"calt",
	"clig",
	"liga",
	"kern",
	"curs",
	"dist",
	"abvm",
	"blwm",
	"mark",
	"mkmk",
];
const {
	calt: caltTag,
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
const hangul = featureSet(["ljmo", "vjmo", "tjmo"]);
const syriac = featureSet([...getSyriacFeatures(), "fin2", "fin3", "med2"]);
const arabic = featureSet(getArabicFeatures());
const mongolian = featureSet(getMongolianFeatures());
const tibetan = featureSet(getTibetanFeatures());
const ethiopic = featureSet(getEthiopicFeatures());
const georgian = featureSet(getGeorgianFeatures());
const khmer = featureSet(
	["pref", "abvf", "abvs", "blwf", "pstf", "cfar", "pres", "blws", "psts"],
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
];
const myanmar = featureSet(basicIndic, false);
const syllableFeatures = [
	...basicIndic,
	"nukt",
	"akhn",
	"rkrf",
	"abvf",
	"half",
	"vatu",
	"cjct",
	"haln",
];
const indic = featureSet([...syllableFeatures, "init"], false);
const universal = featureSet(syllableFeatures);

function defaultFeatures(script: string): ReadonlySet<Tag> {
	switch (script) {
		case "hang":
			return hangul;
		case "khmr":
			return khmer;
		case "mymr":
			return myanmar;
	}
	const scriptTag = script.padEnd(4, " ");
	if (usesSyriac(scriptTag)) return syriac;
	if (usesMongolian(scriptTag)) return mongolian;
	const name = scriptTag.toLowerCase();
	if (
		name === "arab" ||
		name === "mand" ||
		name === "nko " ||
		name === "nkoo" ||
		joiningUseScripts.has(name)
	)
		return arabic;
	if (usesTibetan(scriptTag)) return tibetan;
	if (usesUSE(scriptTag)) return universal;
	if (usesEthiopic(scriptTag)) return ethiopic;
	if (usesGeorgian(scriptTag)) return georgian;
	return defaults;
}

function withOverrides(
	base: ReadonlySet<Tag>,
	overrides: ShapeFeature[],
	directional?: ReadonlySet<Tag>,
	includeFractions = false,
) {
	const enabled = new Set(base);
	if (directional) for (const feature of directional) enabled.add(feature);
	if (includeFractions)
		for (const feature of fractionFeatures.keys()) enabled.add(feature);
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
	vertical: boolean,
): string {
	// With a fixed-width script, the language needs no length field.
	// These keys have at least six characters and start with a sign.
	// Script-only keys have four or five. Framed keys start with a digit.
	if (!vertical && script.length === 4 && !userFeatures.length && !axisCoords) {
		if (!language) return direction === "ltr" ? script : `${script}|`;
		return direction === "ltr"
			? `+${script}${language}`
			: `-${script}${language}`;
	}

	// Tags can contain separators. Frame the two strings by length, then
	// keep feature tags numeric and in order because the last setting wins.
	const lang = language ?? "";
	let key = `${script.length}:${lang.length}:${script}${lang}${direction}${vertical ? "v" : ""}|`;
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
	const vertical =
		userFeatures.length > 0 && isVerticalFeatureList(userFeatures);
	const cacheKey = getCacheKey(
		script,
		language,
		direction,
		userFeatures,
		axisCoords,
		vertical,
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
		vertical,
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
	userFeatures: ShapeFeature[],
	axisCoords: number[] | null,
	vertical: boolean,
): ShapePlan {
	const scriptTag = tag(script.padEnd(4, " "));
	const languageTag = language ? tag(language.padEnd(4, " ")) : null;

	const familyTag = getShapingScriptTag(scriptTag);
	const base = modernIndicTags.has(familyTag)
		? indic
		: defaultFeatures(
				familyTag === scriptTag ? script : tagToString(familyTag),
			);
	const enabledFeatures = userFeatures.length
		? withOverrides(base, userFeatures)
		: base;
	const vert = enabledFeatures.has(vertTag);
	const gsub = font.gsub;
	const gpos = font.gpos;
	const globalGsubVert =
		vert && gsub ? findFeatureIndex(gsub.featureList, vertTag) : -1;
	const globalGposVert =
		vertical && vert && gpos ? findFeatureIndex(gpos.featureList, vertTag) : -1;
	const directional = vertical
		? undefined
		: direction === "rtl"
			? rtlFeatures
			: ltrFeatures;
	const cfarMask =
		base === khmer && userFeatures.every(({ tag }) => tag !== cfarTag)
			? KhmerFeatureMask.cfar
			: 0;
	const rtlmFallback =
		directional === rtlFeatures &&
		userFeatures.every(({ tag }) => tag !== rtlmTag);
	const fractions = { userFeatures, active: 0, automatic: 0 };
	const fractionEnabledFeatures =
		gsub || gpos
			? withOverrides(base, userFeatures, undefined, true)
			: enabledFeatures;

	// Collect GSUB lookups (with feature variations support)
	const gsubLookups = collectLookups(
		font,
		gsub,
		scriptTag,
		languageTag,
		gsub && directional
			? withOverrides(base, userFeatures, directional, true)
			: fractionEnabledFeatures,
		axisCoords,
		base === indic || familyTag === mymrTag
			? indicStages
			: base === universal
				? useStages
				: base === khmer
					? khmerStages
					: undefined,
		globalGsubVert,
		{ directional, rtlmFallback, cfarMask },
		fractions,
	) as LookupEntry<AnyGsubLookup>[];

	// Collect GPOS lookups (with feature variations support)
	const gposLookups = collectLookups(
		font,
		gpos,
		scriptTag,
		languageTag,
		fractionEnabledFeatures,
		axisCoords,
		undefined,
		globalGposVert,
		undefined,
		fractions,
	) as LookupEntry<AnyGposLookup>[];

	// Nested contextual lookups reference the global lookup list, not just the
	// top-level feature-selected subset collected above.
	const nested: NonNullable<ShapePlan[typeof nestedLookups]> = {
		gsub,
		gpos,
	};
	const active = fractions.active;
	if (
		active & FractionMask.Slash ||
		(active & FractionMask.Digits) === FractionMask.Digits
	)
		nested.automaticFractions = fractions.automatic;
	if (vert && globalGsubVert < 0 && globalGposVert < 0)
		nested.verticalFallback = true;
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

	const plan: ShapePlan = {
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
			if (Object.isFrozen(plan) || Object.isFrozen(this))
				throw new TypeError("Frozen shape plan");
			if (this !== plan) {
				defineInheritedLayoutValue(this, "gsubLookupMap", value);
			} else {
				gsubLookupMap = value;
				nested.gsub = null;
			}
		},
		get gposLookupMap() {
			gposLookupMap ??= buildLookupMap(font.gpos);
			nested.gpos = null;
			return gposLookupMap;
		},
		set gposLookupMap(value: ShapePlan["gposLookupMap"]) {
			if (Object.isFrozen(plan) || Object.isFrozen(this))
				throw new TypeError("Frozen shape plan");
			if (this !== plan) {
				defineInheritedLayoutValue(this, "gposLookupMap", value);
			} else {
				gposLookupMap = value;
				nested.gpos = null;
			}
		},
	};
	nested.gsubMapGetter = Object.getOwnPropertyDescriptor(
		plan,
		"gsubLookupMap",
	)!.get;
	nested.gposMapGetter = Object.getOwnPropertyDescriptor(
		plan,
		"gposLookupMap",
	)!.get;
	return plan;
}

const hangTag = tag("hang");
// The block order also identifies signs whose Script property is Inherited.
const modernIndicTags = new Map([
	[tag("deva"), tag("dev2")],
	[tag("beng"), tag("bng2")],
	[tag("guru"), tag("gur2")],
	[tag("gujr"), tag("gjr2")],
	[tag("orya"), tag("ory2")],
	[tag("taml"), tag("tml2")],
	[tag("telu"), tag("tel2")],
	[tag("knda"), tag("knd2")],
	[tag("mlym"), tag("mlm2")],
]);
export const indicScripts = Array.from(modernIndicTags.keys(), tagToString);
const mymrTag = tag("mymr");
const khmrTag = tag("khmr");
const cfarTag = tag("cfar");
const arabTag = tag("arab");
const hebrTag = tag("hebr");
const joiningUseTags = new Set(
	Array.from(joiningUseScripts, (name) => tag(name)),
);
const ccmpTag = tag("ccmp");
const loclTag = tag("locl");
const mym2Tag = tag("mym2");
const modernScriptFamilies = new Map<Tag, Tag>([
	[mym2Tag, mymrTag],
	...Array.from(
		modernIndicTags,
		([family, modern]) => [modern, family] as const,
	),
]);

// Both OpenType versions use the same script preprocessing. Keep the
// requested tag for layout record selection and public plan metadata.
export function getShapingScriptTag(scriptTag: Tag): Tag {
	return (scriptTag & 0xff) === 0x32
		? (modernScriptFamilies.get(scriptTag) ?? scriptTag)
		: scriptTag;
}
const defaultTag = tag("DFLT");
const latnTag = tag("latn");

// Low four bits assigned by setupArabicMasks.
const joiningForms = new Map([
	[tag("isol"), ArabicFeatureMask.Isol],
	[tag("fina"), ArabicFeatureMask.Fina],
	[tag("medi"), ArabicFeatureMask.Medi],
	[tag("init"), ArabicFeatureMask.Init],
]);

const syriacTag = tag("syrc");
const joiningScripts = new Set([
	arabTag,
	...joiningUseTags,
	tag("nko "),
	tag("mand"),
	tag("mong"),
]);
const syriacForms = new Map([
	...joiningForms,
	[tag("fin2"), ArabicFeatureMask.Fin2],
	[tag("fin3"), ArabicFeatureMask.Fin3],
	[tag("med2"), ArabicFeatureMask.Med2],
]);

const myanmarForms = new Map([[tag("blwf"), MyanmarFeatureMask.blwf]]);

// Joining substitutions run after composition and before ligatures.
const joiningFeatureStages = new Map([
	[ccmpTag, 3],
	[loclTag, 3],
	...["isol", "fina", "fin2", "fin3", "medi", "med2", "init"].map(
		(name, i) => [tag(name), i + 4] as const,
	),
]);
const requiredLigatureStage = 11;
const contextualStage = 12;
const rcltTag = tag("rclt");

const hangulForms = new Map([
	[tag("ljmo"), HangulFeatureMask.ljmo],
	[tag("vjmo"), HangulFeatureMask.vjmo],
	[tag("tjmo"), HangulFeatureMask.tjmo],
]);

const indicForms = new Map([
	[tag("init"), IndicFeatureMask.init],
	[tag("half"), IndicFeatureMask.half],
	[tag("rphf"), IndicFeatureMask.rphf],
]);

// Composition and localization share font lookup order. Other basic
// shaping features run in script order before presentation features.
const indicStages = new Map([
	[loclTag, 2],
	[ccmpTag, 2],
	...[
		"nukt",
		"akhn",
		"rphf",
		"rkrf",
		"pref",
		"blwf",
		"abvf",
		"half",
		"pstf",
		"vatu",
		"cjct",
	].map((f, i) => [tag(f), i + 3] as const),
]);
// Khmer basic forms share font order, before presentation forms.
const khmerStages = new Map(
	["locl", "ccmp", "pref", "blwf", "abvf", "pstf", "cfar"].map(
		(name) => [tag(name), 2] as const,
	),
);
// USE groups normalization and basic forms separately in font order.
// Reph and pre-base substitutions each have their own stage in between.
const prefTag = tag("pref");
const rphfTag = tag("rphf");
const useStages = new Map([
	[tag("locl"), 2],
	[tag("ccmp"), 2],
	[tag("nukt"), 2],
	[tag("akhn"), 2],
	[rphfTag, 3],
	[prefTag, 4],
	[tag("rkrf"), 5],
	[tag("abvf"), 5],
	[tag("blwf"), 5],
	[tag("half"), 5],
	[tag("pstf"), 5],
	[tag("vatu"), 5],
	[tag("cjct"), 5],
]);

function hasPositioningRclt(
	font: Font,
	scriptTag: Tag,
	languageTag: Tag | null,
): boolean {
	const gpos = font.gpos;
	if (!gpos) return false;
	const script = preferredScript(
		gpos.scriptList,
		scriptTag,
		undefined,
		defaultTag,
		latnTag,
	);
	const language = script && findLangSys(script, languageTag);
	return (
		language !== null &&
		hasFeatureTag(gpos.featureList, language.featureIndices, rcltTag)
	);
}

function collectLookups(
	font: Font,
	gsub: GsubTable | GposTable | null,
	requestedTag: Tag,
	languageTag: Tag | null,
	enabledFeatures: ReadonlySet<Tag>,
	axisCoords: number[] | null,
	stages?: ReadonlyMap<Tag, number>,
	globalVert = -1,
	options?: {
		directional?: ReadonlySet<Tag>;
		rtlmFallback: boolean;
		cfarMask: number;
	},
	fractions?: {
		userFeatures: ShapeFeature[];
		active: number;
		automatic: number;
	},
): LookupEntry<unknown>[] {
	if (!gsub) return [];
	const scriptTag = getShapingScriptTag(requestedTag);
	const modernIndic = modernIndicTags.get(scriptTag);
	const manualJoinerFeatures = modernIndic
		? indic
		: scriptTag === khmrTag
			? khmer
			: undefined;
	const forms =
		scriptTag === hangTag
			? hangulForms
			: modernIndic
				? indicForms
				: stages && scriptTag === mymrTag
					? myanmarForms
					: scriptTag === syriacTag
						? syriacForms
						: joiningScripts.has(scriptTag)
							? joiningForms
							: undefined;

	// Find script
	const modernTag = scriptTag === mymrTag ? mym2Tag : modernIndic;
	const script = preferredScript(
		gsub.scriptList,
		modernTag ?? scriptTag,
		modernTag && modernTag !== requestedTag ? scriptTag : undefined,
		defaultTag,
		latnTag,
	);
	// A font can provide vert outside the selected script and language.
	const langSys = script && findLangSys(script, languageTag);
	const featureIndices = langSys?.featureIndices ?? [];
	const required = langSys?.requiredFeatureIndex ?? 0xffff;
	if (required === 0xffff && !featureIndices.length && globalVert < 0)
		return [];

	const stageJoining =
		!!options?.directional &&
		(scriptTag === arabTag ||
			(scriptTag === syriacTag &&
				script !== findScript(gsub.scriptList, defaultTag)));
	// A language with rclt keeps calt and liga in the same stage,
	// even when the caller disables rclt or it only occurs in GPOS.
	const separateCalt =
		stageJoining &&
		!hasFeatureTag(gsub.featureList, featureIndices, rcltTag) &&
		!hasPositioningRclt(font, scriptTag, languageTag);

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
	// Features in one stage share a lookup application. Another stage may
	// see new inputs to the same lookup after substitutions have taken place.
	const ordered: Map<number, LookupEntry<unknown>>[] = [];
	// Most lookups belong to the final stage, which can use a dense index.
	const entries: LookupEntry<unknown>[] = new Array(indexed.length);
	const result: LookupEntry<unknown>[] = [];
	// Process required lookups with the same joiner policy and stage ordering.
	const count = featureIndices.length + (globalVert >= 0 ? 1 : 0);
	for (let f = required === 0xffff ? 0 : -1; f < count; f++) {
		const featureIndex = f < 0 ? required : (featureIndices[f] ?? globalVert);
		if (featureIndex < 0) continue;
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
		const feature = featureRecord.featureTag;
		const fraction = fractions && fractionFeatures.get(feature);
		if (fraction) fractions.active |= fraction;
		const automaticFraction =
			fraction &&
			f >= 0 &&
			!fractions.userFeatures.some(({ tag }) => tag === feature)
				? fraction
				: 0;
		if (automaticFraction) fractions!.automatic |= automaticFraction;
		const mask =
			f < 0
				? 0
				: automaticFraction
					? automaticFraction
					: feature === rtlmTag && options?.rtlmFallback
						? rtlmFallbackMask
						: feature === cfarTag
							? (options?.cfarMask ?? 0)
							: (forms?.get(feature) ?? 0);
		// Prefer a language-specific vertical form over the global one.
		if (feature === vertTag) globalVert = -1;
		// Variation substitutions precede script stages even if their
		// lookup indices follow the standard lookups in the font.
		const directional =
			options && (options.directional?.has(feature) || fraction);
		let stage =
			feature === rvrnTag
				? 1
				: directional &&
						(stages || joiningScripts.has(scriptTag) || scriptTag === syriacTag)
					? 2
					: (stages?.get(feature) ?? 0);
		if (!stage && stageJoining) {
			if (feature === rligTag && scriptTag === arabTag)
				stage = requiredLigatureStage;
			else if (separateCalt && (feature === caltTag || feature === rligTag))
				stage = contextualStage;
			else stage = joiningFeatureStages.get(feature) ?? 0;
		}
		// Khmer and USE confine basic substitutions to a single syllable.
		const perSyllable =
			(stages === khmerStages && stage === 2 && !directional) ||
			(stages === indicStages &&
				(feature === ccmpTag || feature === loclTag)) ||
			(stages === useStages && stage > 1 && !directional) ||
			(joiningUseTags.has(scriptTag) &&
				(feature === ccmpTag || feature === loclTag));
		const policy =
			feature === markTag ||
			feature === mkmkTag ||
			(feature === cfarTag && scriptTag === khmrTag)
				? JoinerPolicy.Block
				: feature === caltTag ||
						feature === cligTag ||
						feature === ligaTag ||
						feature === rligTag ||
						feature === ccmpTag ||
						feature === loclTag
					? JoinerPolicy.Skip
					: undefined;
		// Fraction features precede the complex script's syllable stages.
		const groupIndex =
			stages && stage >= 2 ? (fraction ? 2 : stage + 1) : stage;
		if (groupIndex) ordered[groupIndex] ??= new Map();
		const group = ordered[groupIndex];
		for (const index of lookups) {
			if (index >= indexed.length) continue;
			let entry = group ? group.get(index) : entries[index];
			if (!entry) {
				const lookup = indexed.get(index);
				if (!lookup) continue;
				entry = { index, lookup };
				if (mask) entry.featureMask = mask;
				if (perSyllable) entry.perSyllable = true;
				if (group) group.set(index, entry);
				else {
					entries[index] = entry;
					result.push(entry);
				}
			} else if (entry.featureMask) {
				// An unconditional feature overrides any form restriction.
				if (mask) entry.featureMask |= mask;
				else delete entry.featureMask;
			}
			if (!perSyllable && entry.perSyllable) delete entry.perSyllable;
			if (feature === markTag && scriptTag === hebrTag)
				entry[hebrewMarkFeature] = true;
			const lookupType = (entry.lookup as AnyGsubLookup).type;
			if (options && lookupType === GsubLookupType.ReverseChainingSingle) {
				// Both sides of a reverse rule are context. A manual feature
				// keeps ZWNJ explicit even if it shares the lookup with an
				// automatic feature in this stage.
				if (entry.joinerPolicy !== JoinerPolicy.Block)
					entry.joinerPolicy =
						f >= 0 &&
						(policy === JoinerPolicy.Block ||
							(manualJoinerFeatures?.has(feature) && !defaults.has(feature)))
							? JoinerPolicy.Block
							: JoinerPolicy.Skip;
			} else if (policy !== undefined) {
				// Arabic ligatures must match a ZWJ explicitly. Contextual
				// lookups under the same features still inspect either side of it.
				entry.joinerPolicy =
					policy === JoinerPolicy.Skip &&
					scriptTag === arabTag &&
					lookupType === GsubLookupType.Ligature
						? JoinerPolicy.ContextOnly
						: policy;
			}
			if (stages === indicStages && stage > 0 && stage <= 2)
				entry.beforeReorder = true;
			if (stages === useStages && stage) {
				entry.beforeReorder = true;
				if (feature === prefTag) entry.usePref = true;
				if (feature === rphfTag) entry.useReph = true;
			}
		}
	}

	// The index already has file order. Scan it when that costs at most
	// eight slots per selected lookup. Sort sparse plans.
	const byIndex = (a: LookupEntry<unknown>, b: LookupEntry<unknown>) =>
		a.index - b.index;
	if (result.length > 1) {
		if (entries.length <= 8 * result.length) {
			let n = 0;
			for (let i = 0; i < entries.length; i++) {
				const item = entries[i];
				if (item) result[n++] = item;
			}
		} else result.sort(byIndex);
	}
	if (!ordered.length) return result;
	const planned: LookupEntry<unknown>[] = [];
	for (const group of ordered) {
		if (!group) continue;
		for (const entry of [...group.values()].sort(byIndex)) planned.push(entry);
	}
	return planned.concat(result);
}
