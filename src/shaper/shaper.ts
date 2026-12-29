import {
	ligatureDeletions,
	MORX_DELETED_GLYPH,
	processContextual,
	processInsertion,
	replaceMorxGlyph,
	runRearrangement,
} from "../aat/state-machine.ts";
import {
	GlyphBuffer,
	markAttachmentParents,
	reorderedSources,
	substitutedControls,
} from "../buffer/glyph-buffer.ts";
import type { UnicodeBuffer } from "../buffer/unicode-buffer.ts";
import { Face } from "../font/face.ts";
import { Font, packedMetrics, packedWidth } from "../font/font.ts";
import {
	getLookupCache,
	isVariationSelector,
	lookupCached,
} from "../font/tables/cmap.ts";
import { type GdefTable, markSetCoverage } from "../font/tables/gdef.ts";
import {
	type AnyGposLookup,
	adjustPosition,
	applyPairSubtables,
	type CursivePosLookup,
	classAdvances,
	explicitPair,
	GposLookupType,
	type MarkBasePosLookup,
	type MarkLigaturePosLookup,
	type MarkMarkPosLookup,
	type PairPosFormat1,
	type PairPosFormat2,
	type PairPosLookup,
	type SinglePosLookup,
	type VariationDelta,
} from "../font/tables/gpos.ts";
import type {
	ChainingContextPosLookup,
	ContextPosFormat3,
	ContextPosLookup,
	PosLookupRecord,
} from "../font/tables/gpos-contextual.ts";
import {
	adjustMarkAnchor,
	anchorX,
	anchorY,
	attachmentRows,
	getMarkRecord,
} from "../font/tables/gpos-mark.ts";
import {
	type AlternateSubstLookup,
	type AnyGsubLookup,
	applySingleSubst,
	type ChainingContextSubstLookup,
	type ContextSubstLookup,
	GsubLookupType,
	type Ligature,
	type LigatureSubstLookup,
	ligatureSetAt,
	type MultipleSubstLookup,
	type ReverseChainingSingleSubstLookup,
	type SingleSubstLookup,
} from "../font/tables/gsub.ts";
import type {
	ChainingContextFormat1,
	ChainingContextFormat2,
	ChainingContextFormat3,
	ContextSubstFormat1,
	ContextSubstFormat2,
	ContextSubstFormat3,
	SequenceLookupRecord,
} from "../font/tables/gsub-contextual.ts";
import { KerxSubtableType } from "../font/tables/kerx.ts";
import {
	applyNonContextual,
	type MorxContextualSubtable,
	type MorxInsertionSubtable,
	type MorxLigatureSubtable,
	type MorxNonContextualSubtable,
	type MorxRearrangementSubtable,
	MorxSubtableType,
} from "../font/tables/morx.ts";
import { chainingRows } from "../layout/structures/chaining.ts";
import {
	type ClassDef,
	classIndex,
	classStart,
	EMPTY_CLASS_DEF,
} from "../layout/structures/class-def.ts";
import type { Coverage } from "../layout/structures/coverage.ts";
import {
	getMarkAttachmentType,
	LookupFlag,
	layoutLookups,
} from "../layout/structures/layout-common.ts";
import { lastInput } from "../layout/structures/lookup.ts";
import { mayHaveGlyph, SetDigest } from "../layout/structures/set-digest.ts";
import type { GlyphId, GlyphInfo, GlyphPosition, Tag } from "../types.ts";
import {
	BufferFlags,
	ClusterLevel,
	Direction,
	GlyphClass,
	tag,
	tagToString,
} from "../types.ts";
import { mirrorLookup } from "../unicode/bidi/mirroring.ts";

import { getCombiningClass } from "../unicode/normalize.ts";
import {
	getScript,
	getScriptTag,
	joiningUseScripts,
	type Script,
} from "../unicode/script.ts";
import {
	GraphemeBreakProperty,
	getGraphemeBreakProperty,
} from "../unicode/segmentation.ts";
import { setupArabicMasks } from "./complex/arabic.ts";
import {
	HangulFeatureMask,
	isHangulJamo,
	isHangulSyllable,
	isHangulTone,
	normalizeHangul,
} from "./complex/hangul.ts";
import { hebrewPresentationForm, setupHebrewMasks } from "./complex/hebrew.ts";
import {
	brokenRephStart,
	isIndic,
	setupIndicMasks,
	shapeIndic,
	splitIndicVowels,
	startsBrokenDevanagariRun,
	startsBrokenIndicSyllable,
} from "./complex/indic.ts";
import {
	KhmerFeatureMask,
	preprocessKhmer,
	reorderKhmer,
	setupKhmerMasks,
} from "./complex/khmer.ts";
import {
	isMyanmar,
	myanmarBaseIndex,
	reorderMyanmar,
	setupMyanmarMasks,
	setupMyanmarSyllables,
} from "./complex/myanmar.ts";
import { preprocessSinhala } from "./complex/sinhala.ts";
import {
	preprocessThaiLao,
	reorderThaiLao,
	setupThaiLaoMasks,
} from "./complex/thai-lao.ts";
import {
	insertUseDottedCircles,
	needsUseBase,
	reorderUSE,
	setupUseMasks,
	usePrefSubstitution,
	useRephSubstitution,
	usesUSE,
} from "./complex/use.ts";
import {
	fallbackMarkBit,
	PositionFlags,
	positionFallbackKerning,
	positionFallbackMarks,
} from "./fallback.ts";
import { FractionMask, findFractions } from "./fractions.ts";
import {
	isCombiningMark,
	isHiddenControl,
	isIgnorable,
	isNonspacingMark,
	setGlyphSubstitution,
} from "./glyph-properties.ts";
import {
	getOrCreateShapePlan,
	getShapingScriptTag,
	hasHebrewMarkAttachment,
	indicScripts,
	JoinerPolicy,
	nestedLookups,
	rtlmFallbackMask,
	type ShapeFeature,
	type ShapePlan,
} from "./shape-plan.ts";
import {
	applyVariationSelectors,
	hasEncodedVariation,
	hideVariationSelectors,
	leadingVariationSelectors,
} from "./variation-selectors.ts";
import {
	positionVertical,
	reverseVertical,
	verticalFeatures,
	verticalPunctuation,
} from "./vertical.ts";

/** When to round variation adjustments for mark positioning. */
export enum MarkRounding {
	/** Round each anchor before subtracting (default). */
	PerAnchor = "per-anchor",
	/** Subtract the unrounded anchors, then round each attachment. */
	PerAttachment = "per-attachment",
}

/**
 * Options for controlling text shaping behavior.
 */
export interface ShapeOptions {
	/**
	 * Script tag such as "arab" or "latn". Omit to use buffer.script.
	 * Common ("Zyyy"), Inherited ("Zinh"), and Unknown ("Zzzz") select a script from the text.
	 */
	script?: string;
	/** OpenType language system tag. Null selects the default. Omission uses buffer.language. */
	language?: string | null;
	/** Text direction: "ltr" (left-to-right) or "rtl" (right-to-left). Defaults to the buffer direction. */
	direction?: "ltr" | "rtl";
	/** Array of OpenType features to apply (e.g., [feature("liga"), feature("kern", false)]) */
	features?: ShapeFeature[];
	/** Rounding for variable mark anchors. Defaults to MarkRounding.PerAnchor. */
	markRounding?: MarkRounding;
}

/**
 * Union type accepting either Font or Face instances.
 * Use Face for variable fonts to provide axis coordinates for feature variations.
 * Use Font for static fonts or when default axis values are acceptable.
 */
export type FontLike = Font | Face;

/** Cached Face per Font for avoiding allocation overhead */
const _faceCache = new WeakMap<Font, Face>();

/** Get Face (cached for non-variable fonts) */
function getFace(fontLike: FontLike): Face {
	if (fontLike instanceof Face) return fontLike;
	// Cache Face per Font to avoid allocation per shape
	let face = _faceCache.get(fontLike);
	if (!face) {
		face = new Face(fontLike);
		_faceCache.set(fontLike, face);
	}
	return face;
}

/**
 * Pre-computed skip markers for efficient glyph skipping in contextual matching.
 * Bit is set to 1 if glyph at that position should be skipped for the given lookup flag.
 */
type SkipMarkers = Uint8Array;

// Carry both OpenType uint16 fields through contextual matching without
// allocating a new object. Set zero is valid, even with the upper bits clear.
function lookupProps(lookup: {
	flag: number;
	markFilteringSet?: number;
}): number {
	const flag = lookup.flag;
	if (!(flag & LookupFlag.UseMarkFilteringSet)) return flag;
	return lookup.markFilteringSet === undefined
		? flag | LookupFlag.IgnoreMarks
		: flag | (lookup.markFilteringSet << 16);
}

function skipMark(gdef: GdefTable, glyphId: GlyphId, props: number): boolean {
	if (props & LookupFlag.IgnoreMarks) return true;
	if (props & LookupFlag.UseMarkFilteringSet)
		return !gdef.markGlyphSets?.has(props >>> 16, glyphId);
	const type = getMarkAttachmentType(props);
	return type !== 0 && gdef.markAttachClassDef.get(glyphId) !== type;
}

/**
 * Pre-compute skip markers for all glyphs in the buffer.
 * This avoids calling shouldSkipGlyph() repeatedly in tight loops.
 * O(n) one-time cost instead of O(n²) repeated calls.
 */
function precomputeSkipMarkers(
	font: Font,
	buffer: GlyphBuffer,
	lookupFlag: number,
): SkipMarkers {
	const markers = new Uint8Array(buffer.infos.length);
	const gdef = filteringGdef(font, lookupFlag);
	if (!gdef) return markers;

	for (let i = 0; i < buffer.infos.length; i++) {
		const info = buffer.infos[i];
		if (!info) continue;
		if (skipClass(gdef, info, lookupFlag, buffer)) markers[i] = 1;
	}

	return markers;
}

/**
 * Pre-compute next non-skip index array for O(1) pair lookups.
 * nextNonSkip[i] = index of next non-skipped glyph after i, or -1 if none.
 * Built in reverse for O(n) construction.
 */
function buildNextNonSkipArray(skip: SkipMarkers, length: number): Int32Array {
	const next = new Int32Array(length);
	let lastNonSkip = -1;

	// Build in reverse
	for (let i = length - 1; i >= 0; i--) {
		next[i] = lastNonSkip;
		if (!skip[i]) {
			lastNonSkip = i;
		}
	}

	return next;
}

// Reusable GlyphBuffer pool for shapeInto
const _glyphBufferPool: GlyphBuffer[] = [];
const MAX_POOL_SIZE = 8;

/**
 * Return a GlyphBuffer to the pool for reuse.
 * Call this when done with a buffer from shape() to reduce allocations.
 * The pool has a maximum size, so buffers beyond that limit will be discarded.
 *
 * @param buffer - The GlyphBuffer to return to the pool
 */
export function releaseBuffer(buffer: GlyphBuffer): void {
	if (
		_glyphBufferPool.length < MAX_POOL_SIZE &&
		!_glyphBufferPool.includes(buffer)
	) {
		buffer.reset();
		_glyphBufferPool.push(buffer);
	}
}

/**
 * Shape text using OpenType features and complex script processing.
 *
 * Text shaping is the process of converting Unicode text into positioned glyphs for rendering.
 * This involves:
 * - Mapping characters to glyphs via the font's cmap table
 * - Applying OpenType GSUB substitutions (ligatures, contextual forms, etc.)
 * - Positioning glyphs via GPOS or fallback kerning/mark positioning
 * - Complex script analysis (Arabic joining, Indic reordering, etc.)
 * - Applying OpenType features (liga, kern, calt, etc.)
 *
 * Use shapeInto() to reuse a caller-supplied GlyphBuffer across shaping calls.
 *
 * @param fontLike - Font or Face instance (Face for variable fonts with axis coordinates)
 * @param buffer - UnicodeBuffer containing the input text and metadata (script, language, direction)
 * @param options - Optional shaping parameters
 * @param options.script - Script tag. Omit to use buffer.script, which defaults to script detection.
 * @param options.language - OpenType language system tag. Null selects the default. Omission uses buffer.language.
 * @param options.direction - Text direction "ltr" or "rtl", defaults to the buffer direction
 * @param options.features - Array of OpenType features to enable/disable (e.g., [feature("liga")])
 * @returns GlyphBuffer containing shaped glyphs with positions and metadata
 */
export function shape(
	fontLike: FontLike,
	buffer: UnicodeBuffer,
	options: ShapeOptions = {},
): GlyphBuffer {
	const pooled = _glyphBufferPool.pop();
	const glyphBuffer = pooled ?? new GlyphBuffer();
	shapeBuffer(fontLike, buffer, glyphBuffer, options, pooled !== undefined);
	return glyphBuffer;
}

/**
 * Shape text into an existing GlyphBuffer.
 *
 * This is a performance-optimized version of shape() that reuses an existing GlyphBuffer
 * instead of allocating a new one. Use this for maximum performance when shaping repeatedly,
 * such as in animation loops or batch text processing.
 *
 * The provided GlyphBuffer will be reset and filled with the shaped output. This avoids
 * allocations from the buffer pool and gives you full control over buffer lifecycle.
 *
 * @param fontLike - Font or Face instance (Face for variable fonts with axis coordinates)
 * @param buffer - UnicodeBuffer containing the input text and metadata (script, language, direction)
 * @param glyphBuffer - Existing GlyphBuffer to fill with shaped output (will be reset)
 * @param options - Optional shaping parameters
 * @param options.script - Script tag. Omit to use buffer.script, which defaults to script detection.
 * @param options.language - OpenType language system tag. Null selects the default. Omission uses buffer.language.
 * @param options.direction - Text direction "ltr" or "rtl", defaults to the buffer direction
 * @param options.features - Array of OpenType features to enable/disable (e.g., [feature("liga")])
 */
export function shapeInto(
	fontLike: FontLike,
	buffer: UnicodeBuffer,
	glyphBuffer: GlyphBuffer,
	options: ShapeOptions = {},
): void {
	shapeBuffer(fontLike, buffer, glyphBuffer, options, true);
}

const kernTag = tag("kern");
const markTag = tag("mark");
const myanmarTag = tag("mymr");
// Indic and Khmer keep font-provided mark advances. Consecutive spacing
// vowels would otherwise be drawn at the same vertical origin.
const keepMarkHeights = new Set([...indicScripts, "khmr"].map((s) => tag(s)));
const devaTag = tag("deva");
const arabTag = tag("arab");

function fallbackFeatureEnabled(
	features: ShapeFeature[],
	featureTag: Tag,
): boolean {
	// Match the shape plan's last-setting-wins rule for duplicate features.
	for (let i = features.length - 1; i >= 0; i--) {
		const feature = features[i]!;
		if (feature.tag === featureTag) return feature.enabled;
	}
	return true;
}

// Each of these Indic blocks occupies 128 code points from U+0900.
// Block membership also covers shared signs such as U+0951 (Inherited).
function indicScriptTag(cp: number): string {
	return indicScripts[(cp - 0x900) >>> 7]!;
}

// Sort only the marks used by this script. Scanning each inverted run
// once per class preserves equal-class order and bounds work on long runs.
function arabicSignClass(
	cp: number,
	index: number,
	codepoints: number[],
): number {
	// Only shaping gives shadda priority over the short vowels.
	if (cp >= 0x64b && cp <= 0x650) return cp - 0x64b + 28;
	if (cp === 0x655) return 25;
	if (cp === 0x654) {
		// UAX #53 promotes only the leading modifiers of a combining class.
		// Hamza above and maddah are both class 230. Keep their input order.
		for (let i = index - 1; i >= 0 && index - i <= maxCombiningMarks; i--) {
			const prev = codepoints[i]!;
			if (prev === 0x653) return 230;
			if (prev !== 0x670 && (prev < 0x64b || prev > 0x655)) break;
		}
		return 26;
	}
	if (cp === 0x651) return 27;
	if (cp === 0x653) return 230;
	return cp === 0x652 ? 34 : cp === 0x670 ? 35 : 0;
}

interface OrderedSigns extends Pick<UnicodeBuffer, "codepoints" | "clusters"> {
	selectorsMovedEarlier?: Set<number>;
}

type SignInput = OrderedSigns & Pick<UnicodeBuffer, "clusterLevel">;

// Hebrew presentation forms and Arabic letters with hamza or maddah
// may have only their canonical parts in the font. Apply the script's
// mark ordering to those parts just as for separately encoded signs.
function decomposeMissingLetters(font: Font, buffer: UnicodeBuffer): SignInput {
	const { codepoints, clusters, clusterLevel } = buffer;
	let result: SignInput | undefined;
	for (let i = 0; i < codepoints.length; i++) {
		const cp = codepoints[i]!;
		if (
			((cp >= 0x622 && cp <= 0x626) ||
				cp === 0x6c0 ||
				cp === 0x6c2 ||
				cp === 0x6d3 ||
				(cp >= 0xfb1d && cp <= 0xfb4e)) &&
			!font.glyphId(cp) &&
			!hasEncodedVariation(font, cp, codepoints[i + 1])
		) {
			const parts = String.fromCharCode(cp).normalize("NFD");
			if (parts.length > 1 && canRender(font, parts)) {
				result ??= {
					codepoints: codepoints.slice(0, i),
					clusters: clusters.slice(0, i),
					clusterLevel,
				};
				for (const part of parts) {
					result.codepoints.push(part.charCodeAt(0));
					result.clusters.push(clusters[i]!);
				}
				continue;
			}
		}
		if (result) {
			result.codepoints.push(cp);
			result.clusters.push(clusters[i]!);
		}
	}
	return result ?? buffer;
}

function orderArabicSigns(font: Font, buffer: SignInput) {
	const { codepoints } = buffer;
	let reorder = false,
		compose = false;
	for (let i = 1; i < codepoints.length; i++) {
		const cp = codepoints[i]!;
		if (cp < 0x64b || cp > 0x670) continue;
		if (cp >= 0x653 && cp <= 0x655) compose = true;
		const rank = arabicSignClass(cp, i, codepoints);
		if (rank && rank < arabicSignClass(codepoints[i - 1]!, i - 1, codepoints))
			reorder = true;
	}
	const ordered = reorder
		? orderCombiningSigns(buffer, arabicSignClass, arabicClasses)
		: buffer;
	if (!compose) return ordered;

	return composeSigns(
		ordered,
		buffer.clusterLevel,
		arabicSignClass,
		(base, cp) => {
			if (cp < 0x653 || cp > 0x655 || base < 0x600 || base > 0x6ff) return 0;
			const pair = String.fromCodePoint(base, cp).normalize("NFC");
			const composed = pair.charCodeAt(0);
			return pair.length === 1 && font.glyphId(composed) ? composed : 0;
		},
	);
}

// A lower intervening sign does not block composition with the base.
// Allocate a copy only when the font supports the composed character.
function composeSigns(
	input: OrderedSigns,
	clusterLevel: ClusterLevel,
	signClass: (cp: number, index: number, codepoints: number[]) => number,
	compose: (base: number, cp: number, index: number) => number,
) {
	const points = input.codepoints;
	let out: Pick<UnicodeBuffer, "codepoints" | "clusters"> | undefined;
	let mergedCluster: number | undefined;
	let starter = -1,
		previousClass = 0;
	for (let i = 0; i < points.length; i++) {
		const cp = points[i]!;
		const rank = signClass(cp, i, points);
		const cluster = input.clusters[i]!;
		// A selector moved along with a reordered mark does not start a
		// new composition span before the marks it crossed.
		const movedSelector = input.selectorsMovedEarlier?.has(i);
		if ((!rank && !movedSelector) || cluster !== mergedCluster)
			mergedCluster = undefined;
		if (!rank) {
			if (!movedSelector) starter = out?.codepoints.length ?? i;
		} else if (starter >= 0 && previousClass < rank) {
			const composed = compose((out ?? input).codepoints[starter]!, cp, i);
			if (composed) {
				out ??= {
					codepoints: points.slice(0, i),
					clusters: input.clusters.slice(0, i),
				};
				out.codepoints[starter] = composed;
				if (clusterLevel !== ClusterLevel.Characters) {
					out.clusters.fill(out.clusters[starter]!, starter + 1);
					// A reordered mark can share its source cluster with a
					// retained mark that follows it.
					mergedCluster = cluster;
				}
				continue;
			}
		}
		if (!movedSelector) previousClass = rank;
		if (out) {
			out.codepoints.push(cp);
			out.clusters.push(
				mergedCluster === undefined ? cluster : out.clusters[starter]!,
			);
		}
	}
	return out ?? input;
}

// Hebrew fixed-position points have a shaping order distinct from NFC.
// For example, the shin dot and dagesh precede vowel points.
const hebrewRanks = [
	22, 15, 16, 17, 23, 18, 19, 20, 21, 14, 24, 12, 25, 13, 10, 11,
];
function hebrewSignClass(cp: number): number {
	if (cp < 0x5b0 || cp > 0x5c7) return 0;
	return hebrewRanks[getCombiningClass(cp) - 10] ?? 0;
}

function syriacSignClass(cp: number): number {
	return cp === 0x711 || (cp >= 0x730 && cp <= 0x74a)
		? getCombiningClass(cp)
		: 0;
}

function nkoSignClass(cp: number): number {
	return (cp >= 0x07eb && cp <= 0x07f3) || cp === 0x07fd
		? getCombiningClass(cp)
		: 0;
}

function myanmarSignClass(cp: number): number {
	return cp === 0x1037 ? 7 : cp === 0x1039 || cp === 0x103a ? 9 : 0;
}

function devanagariSignClass(cp: number): number {
	if (cp === 0x93c) return 7;
	if (cp === 0x94d) return 9;
	return cp >= 0x951 && cp <= 0x954 ? getCombiningClass(cp) : 0;
}

const hebrewClasses = Array.from(
	{ length: hebrewRanks.length },
	(_, i) => i + 10,
);
const arabicClasses = [25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 230];
const syriacClasses = [36, 220, 230];
const belowAboveClasses = [220, 230];
const batakClasses = [7, 9];
const indicClasses = [7, 9, 220, 230];

function orderCombiningSigns(
	buffer: SignInput,
	signClass: (cp: number, index: number, codepoints: number[]) => number,
	classes: readonly number[] = indicClasses,
): OrderedSigns {
	const { codepoints, clusters } = buffer;
	let result: OrderedSigns | undefined;
	let start = 0,
		prev = 0;
	for (let i = 0; i < codepoints.length; i++) {
		const rank = signClass(codepoints[i]!, i, codepoints);
		if (!rank) start = i + 1;
		else if (rank < prev) {
			let end = i + 1;
			while (
				end < codepoints.length &&
				signClass(codepoints[end]!, end, codepoints)
			)
				end++;
			// Leave overlong mark sequences in input order.
			if (classes !== indicClasses && end - start > maxCombiningMarks) {
				i = end - 1;
				start = end;
				prev = 0;
				continue;
			}
			result ??= { codepoints: codepoints.slice(), clusters: clusters.slice() };
			// Selectors belong to the original final mark, even if another
			// mark now sorts after it.
			let selectorEnd = end;
			while (
				selectorEnd < codepoints.length &&
				isVariationSelector(codepoints[selectorEnd]!)
			)
				selectorEnd++;
			let at = start;
			for (const value of classes) {
				for (let j = start; j < end; j++) {
					if (signClass(codepoints[j]!, j, codepoints) !== value) continue;
					result.codepoints[at] = codepoints[j]!;
					result.clusters[at++] = j;
					if (j === end - 1) {
						for (let selector = end; selector < selectorEnd; selector++) {
							if (at < selector) {
								result.selectorsMovedEarlier ??= new Set();
								result.selectorsMovedEarlier.add(at);
							}
							result.codepoints[at] = codepoints[selector]!;
							result.clusters[at++] = selector;
						}
					}
				}
				if (at === selectorEnd) break;
			}
			// Source indices identify the smallest spans that crossed. Only
			// monotone levels merge them. Keep unrelated marks independent.
			let last = start;
			for (let j = start; j < selectorEnd; j++) {
				const source = result.clusters[j]!;
				last = Math.max(last, source);
				result.clusters[j] =
					clusters[
						buffer.clusterLevel === ClusterLevel.Characters ? source : start
					]!;
				if (j === last) start = j + 1;
			}
			i = selectorEnd - 1;
			start = selectorEnd;
			prev = 0;
			continue;
		}
		prev = rank;
	}
	return result ?? buffer;
}

// Repair broken syllables before glyph mapping. Keep normal input untouched
// and allocate only on the first insertion. Khmer handles split vowels itself.
function insertDottedCircles(
	font: Font,
	buffer: UnicodeBuffer,
	script: string,
	indic: boolean,
	myanmar: boolean,
	input: Pick<UnicodeBuffer, "codepoints" | "clusters">,
) {
	if (buffer.flags & BufferFlags.DoNotInsertDottedCircle) return input;
	const { codepoints, clusters } = input;

	const beginning =
		buffer.flags & BufferFlags.BeginningOfText && !buffer.preContext.length;
	const phagsPa = script === "phag";
	if (!myanmar && !indic && !phagsPa) {
		const first = codepoints[0];
		if (
			!beginning ||
			first === undefined ||
			(script === "hang" && isHangulTone(first)) ||
			(script !== "arab" &&
				first !== buffer.codepoints[0] &&
				!isCombiningMark(buffer.codepoints[0]!)) ||
			!isCombiningMark(first) ||
			!font.glyphId(0x25cc)
		)
			return input;
		return {
			codepoints: [0x25cc, ...codepoints],
			clusters: [clusters[0]!, ...clusters],
		};
	}
	let result: Pick<UnicodeBuffer, "codepoints" | "clusters"> | undefined;
	// Include the position after a final kinzi prefix.
	const end = codepoints.length + Number(myanmar);
	let syllableStart = 0;
	let hasBase = false;
	for (let i = 0; i < end; i++) {
		const cp = codepoints[i]!;
		const previous = codepoints[i - 1] ?? 0;
		const baseIndex = myanmar
			? myanmarBaseIndex(codepoints, i)
			: (cp === 0x200d || cp === 0x200c) &&
					script === "deva" &&
					startsBrokenDevanagariRun(codepoints, i, syllableStart)
				? i
				: -1;
		const boundary =
			previous <= 0x20 || previous === 0x2028 || previous === 0x2029;
		const orphan =
			isCombiningMark(cp) &&
			(boundary ||
				(indic && startsBrokenIndicSyllable(codepoints, i, syllableStart))) &&
			((i === 0 && beginning) ||
				(myanmar && isMyanmar(cp)) ||
				(indic && isIndic(cp) && indicScriptTag(cp) === script));
		// A ZWNJ terminates the preceding Phags-pa syllable. A standalone
		// one is broken, even when preceded by an invisible joiner.
		const broken = phagsPa && cp === 0x200c && !hasBase;
		if (phagsPa && cp !== 0x200d) hasBase = cp !== 0x200c;
		if (baseIndex >= 0 || orphan || broken) {
			syllableStart = i;
			const at = script === "deva" ? brokenRephStart(codepoints, i) : i;
			if (!result) {
				if (!font.glyphId(0x25cc)) return input;
				result = {
					codepoints: codepoints.slice(0, at),
					clusters: clusters.slice(0, at),
				};
			} else if (at < i) {
				result.codepoints.length -= i - at;
				result.clusters.length -= i - at;
			}
			let cluster = baseIndex >= 0 && at === i ? baseIndex : at;
			if (
				cluster === i &&
				cp !== 0x200c &&
				i > 0 &&
				buffer.clusterLevel === ClusterLevel.MonotoneGraphemes
			)
				cluster--;
			result.codepoints.push(0x25cc);
			result.clusters.push(clusters[cluster]!);
			for (let j = at; j < i; j++) {
				result.codepoints.push(codepoints[j]!);
				result.clusters.push(clusters[j]!);
			}
		}
		if (result && i < codepoints.length) {
			result.codepoints.push(cp);
			result.clusters.push(clusters[i]!);
		}
	}
	return result ?? input;
}

// HarfBuzz bounds canonical sorting at 32 decomposed marks. Beyond that
// limit each scalar still decomposes, but the marks stay in source order.
const maxCombiningMarks = 32;
function normalizeCluster(
	font: Font,
	codepoints: number[],
	start: number,
	end: number,
): string | { unsorted: string } {
	let text = "";
	for (let i = start; i < end; i++)
		text += String.fromCodePoint(codepoints[i]!);
	const limit =
		maxCombiningMarks + (isCombiningMark(codepoints[start]!) ? 0 : 1);
	// Never sort an unbounded string. Decomposition can itself expand a mark.
	if (end - start <= limit) {
		const ordered = text.normalize("NFD");
		if (ordered.length <= limit || [...ordered].length <= limit) {
			const composed = ordered.normalize("NFC");
			if (canRender(font, composed)) return composed;
			// A font can have a partial composition such as u with tilde,
			// while lacking the form with a second accent.
			const partial = composeSupported(font, ordered);
			if (canRender(font, partial)) return partial;
		}
	}

	// One unavailable decomposition must not prevent neighboring accents
	// from using the forms the font covers.
	let supported = "";
	for (const c of text) {
		const part = c.normalize("NFD");
		supported += part === c || canRender(font, part) ? part : c;
	}
	if (end - start <= limit) {
		const parts = [...supported];
		if (parts.length <= limit)
			return composeSupported(font, orderAccentParts(parts));
	}
	return { unsorted: composeSupported(font, supported) };
}

function orderAccentParts(parts: string[]): string {
	let previousClass = 0;
	for (let i = 0; i < parts.length; i++) {
		const part = parts[i]!;
		const cls = getCombiningClass(part.codePointAt(0)!);
		if (!cls || cls >= previousClass) {
			previousClass = cls;
			continue;
		}
		let at = i;
		while (at > 0 && getCombiningClass(parts[at - 1]!.codePointAt(0)!) > cls) {
			parts[at] = parts[at - 1]!;
			at--;
		}
		parts[at] = part;
	}
	return parts.join("");
}

function composeSupported(font: Font, ordered: string): string {
	let result = "",
		base = "",
		marks = "";
	let previousClass = 0;
	for (const mark of ordered) {
		if (!base) {
			base = mark;
			continue;
		}
		const cls = getCombiningClass(mark.codePointAt(0)!);
		if (cls === 0) {
			result += base + marks;
			base = mark;
			marks = "";
			previousClass = 0;
			continue;
		}
		if (cls > previousClass) {
			const pair = (base + mark).normalize("NFC");
			const cp = pair.codePointAt(0)!;
			// NFC can reorder the accents inside the starter. Only accept a
			// direct composition, preserving the established order.
			if (
				pair === String.fromCodePoint(cp) &&
				pair.normalize("NFD") === base.normalize("NFD") + mark &&
				font.glyphId(cp)
			) {
				base = pair;
				continue;
			}
		}
		marks += mark;
		previousClass = cls;
	}
	return result + base + marks;
}

// Latin, Greek and Cyrillic include canonical alternatives up to the
// Angstrom sign. Kana can also be composed with a voicing mark.
function missingAccent(font: Font, cp: number): boolean {
	return (
		((cp >= 0xc0 && cp <= 0x212b) || (cp >= 0x3040 && cp <= 0x30ff)) &&
		!font.glyphId(cp)
	);
}

// Normalize one cluster at a time so composition never shifts later source
// indices. Keep the input arrays for the common case without combining marks.
function normalizeAccents(
	font: Font,
	buffer: UnicodeBuffer,
	mergeMarks: boolean,
): Pick<UnicodeBuffer, "codepoints" | "clusters"> {
	const { codepoints, clusters } = buffer;
	let first = 0;
	while (
		first < codepoints.length &&
		!isCombiningMark(codepoints[first]!) &&
		!missingAccent(font, codepoints[first]!)
	)
		first++;
	if (first === codepoints.length) return buffer;
	const start = Math.max(0, first - 1);
	const result = {
		codepoints: codepoints.slice(0, start),
		clusters: clusters.slice(0, start),
	};
	for (let i = start; i < codepoints.length; ) {
		const cp = codepoints[i]!;
		let end = i + 1;
		let variationBase = false;
		if (cp >= 0 && cp <= 0x10ffff) {
			while (end < codepoints.length && isCombiningMark(codepoints[end]!)) {
				const mark = codepoints[end]!;
				// An unencoded selector or grapheme joiner must not make
				// the preceding composition fail its font coverage check.
				if (isIgnorable(mark)) {
					// A format 14 variant can cover a base absent from nominal cmap.
					if (hasEncodedVariation(font, codepoints[end - 1]!, mark)) {
						if (end === i + 1) variationBase = true;
						else end--;
					}
					break;
				}
				end++;
			}
		}
		if (end === i + 1 && (variationBase || !missingAccent(font, cp))) {
			result.codepoints.push(cp);
			result.clusters.push(clusters[i]!);
		} else {
			const cluster = normalizeCluster(font, codepoints, i, end);
			const canonicalOrder = typeof cluster === "string";
			const normalized = canonicalOrder ? cluster : cluster.unsorted;
			const first = result.codepoints.length;
			for (let k = 0; k < normalized.length; ) {
				const scalar = normalized.codePointAt(k)!;
				k += scalar > 0xffff ? 2 : 1;
				result.codepoints.push(scalar);
				result.clusters.push(clusters[i]!);
			}
			if (!mergeMarks && result.codepoints.length > first + 1)
				mapAccentClusters(font, buffer, i, end, result, first, canonicalOrder);
		}
		i = end;
	}
	return result;
}

// Match canonically equivalent spellings through their decomposed scalars.
// Equal marks retain source order. A monotone span ends when all parts of
// every input character it touched have been emitted.
function mapAccentClusters(
	font: Font,
	buffer: UnicodeBuffer,
	start: number,
	end: number,
	result: Pick<UnicodeBuffer, "codepoints" | "clusters">,
	first: number,
	canonicalOrder: boolean,
): void {
	const { codepoints, clusters } = buffer;
	const characters = buffer.clusterLevel === ClusterLevel.Characters;
	if (
		(characters || codepoints[start]! < 0xc0) &&
		result.codepoints.length - first === end - start
	) {
		let i = start;
		for (; i < end; i++) {
			const index = first + i - start;
			if (result.codepoints[index] !== codepoints[i]) break;
			result.clusters[index] = clusters[i]!;
		}
		if (i === end) return;
	}
	const sources = new Map<string, number[]>();
	const counts = new Array<number>(end - start);
	for (let i = end - 1; i >= start; i--) {
		let count = 0;
		for (const part of String.fromCodePoint(codepoints[i]!).normalize("NFD")) {
			const indices = sources.get(part);
			if (indices) indices.push(i);
			else sources.set(part, [i]);
			count++;
		}
		counts[i - start] = count;
	}
	let group = start,
		next = start,
		pending = 0,
		highestClass = 0;
	for (let i = first; i < result.codepoints.length; i++) {
		const scalar = String.fromCodePoint(result.codepoints[i]!);
		const parts = scalar.normalize("NFD");
		let origin = end;
		for (const part of parts) {
			// A lower mark can cross an accent that recomposed into the base.
			const cls = getCombiningClass(part.codePointAt(0)!);
			if (
				origin === end &&
				!pending &&
				(!canonicalOrder || !cls || cls >= highestClass)
			)
				group = next;
			highestClass = cls ? Math.max(highestClass, cls) : 0;
			const source = sources.get(part)!.pop()!;
			origin = Math.min(origin, source);
			while (next <= source) pending += counts[next++ - start]!;
			pending--;
		}
		result.clusters[i] = clusters[characters ? origin : group]!;
		// A retained starter with no covered decomposition cannot contribute
		// an accent that crossed marks from subsequent source characters.
		if (
			canonicalOrder &&
			!characters &&
			i === first &&
			result.codepoints[i] === codepoints[start] &&
			parts !== scalar &&
			!canRender(font, parts)
		)
			highestClass = 0;
	}
}

const defaultMayHave = SetDigest.prototype.mayHave;
const defaultGlyphId = Font.prototype.glyphId;
const defaultAdvanceWidth = Font.prototype.advanceWidth;

function canRender(font: Font, text: string): boolean {
	const cmap = font.glyphId === defaultGlyphId ? font.cmap.bestSubtable : null;
	for (let i = 0; i < text.length; ) {
		const cp = text.codePointAt(i)!;
		if (!(cmap ? cmap.lookup(cp) : font.glyphId(cp))) return false;
		i += cp > 0xffff ? 2 : 1;
	}
	return true;
}

function prepareInput(
	font: Font,
	buffer: UnicodeBuffer,
	script: string,
	indic: boolean,
	useMorx: boolean,
	mergeMarks: boolean,
	plan: ShapePlan,
) {
	let input: Pick<UnicodeBuffer, "codepoints" | "clusters"> = buffer;
	const myanmar = !useMorx && script === "mymr";
	if (script === "thai" || script === "lao ") {
		// AAT fonts split and position SARA AM in their own glyph tables.
		if (!useMorx) input = preprocessThaiLao(buffer);
	} else if (script === "arab")
		input = orderArabicSigns(font, decomposeMissingLetters(font, buffer));
	else if (script === "hebr") {
		const ordered = orderCombiningSigns(
			decomposeMissingLetters(font, buffer),
			hebrewSignClass,
			hebrewClasses,
		);
		input = ordered;
		if (!useMorx && !hasHebrewMarkAttachment(plan.gposLookups)) {
			input = composeSigns(
				ordered,
				buffer.clusterLevel,
				hebrewSignClass,
				(base, cp, i) => {
					const composed = hebrewPresentationForm(base, cp);
					if (!composed || !font.glyphId(composed)) return 0;
					if (hasEncodedVariation(font, cp, ordered.codepoints[i + 1]))
						return 0;
					return composed;
				},
			);
		}
	} else if (script === "syrc")
		input = orderCombiningSigns(buffer, syriacSignClass, syriacClasses);
	else if (script === "nko ")
		input = orderCombiningSigns(buffer, nkoSignClass, belowAboveClasses);
	else if (script === "batk")
		input = orderCombiningSigns(
			buffer,
			(cp) =>
				cp === 0x1be6 || cp === 0x1bf2 || cp === 0x1bf3
					? getCombiningClass(cp)
					: 0,
			batakClasses,
		);
	else if (script === "bugi")
		input = orderCombiningSigns(
			buffer,
			(cp) => (cp === 0x1a17 || cp === 0x1a18 ? getCombiningClass(cp) : 0),
			belowAboveClasses,
		);
	else if (script === "mymr")
		input = myanmar
			? orderCombiningSigns(buffer, myanmarSignClass)
			: normalizeAccents(font, buffer, mergeMarks);
	else if (script === "deva")
		input = orderCombiningSigns(buffer, devanagariSignClass);
	else if (script === "newa")
		input = orderCombiningSigns(buffer, (cp) =>
			cp === 0x11442 || cp === 0x11446 ? getCombiningClass(cp) : 0,
		);
	else if (
		indic ||
		script === "bali" ||
		script === "cakm" ||
		script === "diak" ||
		script === "gran" ||
		script === "sidd" ||
		script === "sinh" ||
		script === "tirh" ||
		script === "tutg"
	)
		// AAT splits and reorders its own vowels from logical order.
		input = useMorx
			? normalizeAccents(font, buffer, mergeMarks)
			: splitIndicVowels(
					font,
					script === "sinh" ? preprocessSinhala(buffer) : buffer,
				);
	else if (script === "khmr" && !useMorx)
		input = preprocessKhmer(
			buffer,
			!!font.glyphId(0x25cc),
			!!font.glyphId(0x17c1),
		);
	else if (
		script === "latn" ||
		script === "grek" ||
		script === "cyrl" ||
		script === "tfng" ||
		script === "hani" ||
		script === "kana" ||
		script === "Zyyy" ||
		script === "Zinh" ||
		script === "Zzzz" ||
		script === "DFLT" ||
		// AAT receives composed vowels. Its morx table splits and reorders them.
		indicScripts.includes(script)
	)
		input = normalizeAccents(font, buffer, mergeMarks);
	if (
		indic ||
		myanmar ||
		script === "phag" ||
		(buffer.flags & BufferFlags.BeginningOfText &&
			!(
				!useMorx &&
				usesUSE(script) &&
				!joiningUseScripts.has(script) &&
				needsUseBase(input.codepoints[0] ?? 0)
			))
	)
		input = insertDottedCircles(font, buffer, script, indic, myanmar, input);
	return input;
}

// Leave the public initializer in control of custom glyph mappings.
// A cached cmap can also rule out selectors while filling the object pool.
function mapPooled(
	font: Font,
	buffer: GlyphBuffer,
	{ codepoints, clusters }: Pick<UnicodeBuffer, "codepoints" | "clusters">,
): boolean {
	const cmap =
		codepoints.length && font.glyphId === defaultGlyphId
			? font.cmap.bestSubtable
			: null;
	const cache = cmap && getLookupCache(cmap);
	if (!cache) {
		buffer.initFromCodepointsWithFont(codepoints, clusters, font);
		return true;
	}
	let mayHaveSelectors = false;
	buffer.initFromCodepoints(codepoints, clusters, (cp) => {
		if (cp >= 0xfe00) mayHaveSelectors = true;
		return lookupCached(cache, cp, 0);
	});
	return mayHaveSelectors;
}

function mapFresh(
	font: Font,
	glyphBuffer: GlyphBuffer,
	input: Pick<UnicodeBuffer, "codepoints" | "clusters">,
): boolean {
	let mayHaveSelectors = false;
	const length = input.codepoints.length;
	// Resolve the selected cmap once per run. Respect custom glyph mappings.
	const cmap =
		length && font.glyphId === defaultGlyphId ? font.cmap.bestSubtable : null;
	const cache = cmap ? getLookupCache(cmap) : null;
	const infos = new Array<GlyphInfo>(length);
	for (let i = 0; i < length; i++) {
		const cp = input.codepoints[i]!;
		if (cp >= 0xfe00) mayHaveSelectors = true;
		const glyphId = cache
			? lookupCached(cache, cp, 0)
			: cmap
				? (cmap.lookup(cp) ?? 0)
				: font.glyphId(cp);
		infos[i] = {
			glyphId,
			cluster: input.clusters[i]!,
			mask: 0xffffffff,
			codepoint: cp,
		};
	}
	glyphBuffer.infos = infos;
	return mayHaveSelectors;
}

function hasSupportedHorizontalKerx(
	font: Font,
	axisCoords: readonly number[] | null,
): boolean {
	const kerx = font.kerx;
	// A skipped subtable may contain the positioning that GPOS provides.
	if (!kerx || kerx.subtables.length !== kerx.nTables) return false;
	let hasPairs = false;
	for (const subtable of kerx.subtables) {
		const { coverage, tupleCount } = subtable;
		if (coverage.vertical) continue;
		// Pair lookup reads the default value of a variation vector.
		if (
			coverage.crossStream ||
			((coverage.variation || tupleCount) && axisCoords?.some(Boolean))
		)
			return false;
		switch (subtable.format) {
			case KerxSubtableType.OrderedList:
			case KerxSubtableType.SimpleArray:
				break;
			case KerxSubtableType.Format6:
				if (!subtable.rows || !subtable.columns || !subtable.values)
					return false;
				break;
			default:
				return false;
		}
		hasPairs = true;
	}
	return hasPairs;
}

function shapeBuffer(
	fontLike: FontLike,
	buffer: UnicodeBuffer,
	glyphBuffer: GlyphBuffer,
	options: ShapeOptions,
	reuse: boolean,
): void {
	const face = getFace(fontLike);
	const font = face.font;

	const requestedScript = options.script ?? buffer.script;
	let script = requestedScript;
	// Resolve the script before selecting OpenType lookups and preprocessing.
	if (script === "Zyyy" || script === "Zinh" || script === "Zzzz") {
		for (let i = 0; i < buffer.length; i++) {
			const cp = buffer.codepoints[i]!;
			if ((cp | 32) >= 0x61 && (cp | 32) <= 0x7a) {
				script = "latn";
				break;
			}
			if (cp < 0x80) continue;
			const detected = getScript(cp);
			if (detected === "Zyyy" || detected === "Zinh" || detected === "Zzzz")
				continue;
			script = getScriptTag(detected);
			break;
		}
	} else if (script !== "DFLT" && script[0] >= "A" && script[0] <= "Z") {
		script = getScriptTag(script as Script);
	}
	if (script === "nko" || script === "nkoo") script = "nko ";
	if (script === "kore") script = "hang";
	const language =
		options.language === undefined ? buffer.language : options.language;
	const direction =
		options.direction ?? (buffer.direction === Direction.RTL ? "rtl" : "ltr");
	const vertical = !options.direction && isVertical(buffer.direction);
	const features = vertical
		? verticalFeatures(script, options.features)
		: (options.features ?? []);
	// Get axis coordinates from face for feature variations
	const axisCoords =
		face.normalizedCoords.length > 0 ? face.normalizedCoords : null;
	// Use cached shape plan for repeated shaping with same parameters
	const plan = getOrCreateShapePlan(
		font,
		script,
		language,
		direction,
		features,
		axisCoords,
	);

	// Use the same padding as the plan before selecting script-specific rules.
	if (script.length < 4) script = script.padEnd(4, " ");
	else if (script[3] === "2") {
		const layoutTag = tag(script);
		const familyTag = getShapingScriptTag(layoutTag);
		if (familyTag !== layoutTag) script = tagToString(familyTag);
	}

	if (reuse) glyphBuffer.reset();
	glyphBuffer.direction = options.direction
		? direction === "rtl"
			? Direction.RTL
			: Direction.LTR
		: buffer.direction;
	glyphBuffer.script = requestedScript;
	glyphBuffer.clusterLevel = buffer.clusterLevel;
	glyphBuffer.language = language;

	// AAT rearrangement tables expect script sequences in logical order.
	const useMorx = !font.gsub && !!font.morx;
	const thaiLao = script === "thai" || script === "lao ";
	const indic = !useMorx && indicScripts.includes(script);
	const bottomUp = glyphBuffer.direction === Direction.BTT;
	// Bottom-to-top shaping establishes clusters when reversing graphemes.
	const mergeMarks =
		!bottomUp && buffer.clusterLevel === ClusterLevel.MonotoneGraphemes;
	const input = prepareInput(
		font,
		buffer,
		script,
		indic,
		useMorx,
		mergeMarks,
		plan,
	);
	const mayHaveSelectors = reuse
		? mapPooled(font, glyphBuffer, input)
		: mapFresh(font, glyphBuffer, input);

	const mirror = direction === "rtl" || bottomUp ? mirrorLookup() : undefined;
	if (mergeMarks || mirror) {
		const infos = glyphBuffer.infos;
		let oddRegional = false;
		for (let i = 0; i < infos.length; i++) {
			const info = infos[i]!;
			const cp = info.codepoint;
			if (cp < 0 || cp > 0x10ffff) continue;
			// The Hebrew and Arabic blocks have no mirrored characters.
			if (mirror && (cp < 0x590 || cp > 0x8ff || !Number.isInteger(cp))) {
				const mapped = mirror(cp);
				if (mapped !== cp) info.glyphId = font.glyphId(mapped) || info.glyphId;
			}
			if (!mergeMarks) continue;
			// Establish clusters before reordering or substitution. Consecutive
			// regional indicators pair from the start of the run.
			const regional = cp >= 0x1f1e6 && cp <= 0x1f1ff;
			const paired = regional && oddRegional;
			oddRegional = regional && !oddRegional;
			if (!i) continue;
			const previous = infos[i - 1]!;
			if (
				paired ||
				// Carry the base cluster through the spacing half of a split
				// Thai or Lao SARA AM before any following marks inherit it.
				((cp === 0x25cc || cp === 0xe32 || cp === 0xeb2) &&
					input !== buffer &&
					input.clusters[i] === input.clusters[i - 1]) ||
				cp === 0x200d ||
				(previous.codepoint === 0x200d &&
					getGraphemeBreakProperty(cp) ===
						GraphemeBreakProperty.Extended_Pictographic) ||
				(cp >= 0x1f3fb && cp <= 0x1f3ff) ||
				(cp >= 0xe0020 && cp <= 0xe007f) ||
				cp === 0xff9e ||
				cp === 0xff9f ||
				isCombiningMark(cp)
			)
				info.cluster = previous.cluster;
		}
	}
	const verticalFallback = vertical && plan[nestedLookups]?.verticalFallback;
	if (verticalFallback) verticalPunctuation(font, glyphBuffer, bottomUp);
	// Resolve <base, variation selector> pairs via cmap format 14
	const hasVariationSelectors =
		mayHaveSelectors &&
		applyVariationSelectors(font, glyphBuffer, mirror, verticalFallback);

	const leadingSelectors = hasVariationSelectors
		? leadingVariationSelectors(glyphBuffer)
		: undefined;
	// SARA AM needs the original character indices to distinguish a split
	// vowel from two separately encoded signs. Resolve it before reversal.
	if (thaiLao && !useMorx) reorderThaiLao(glyphBuffer.infos, buffer);
	if (bottomUp) reverseVertical(glyphBuffer, input);
	// Match BTT groups against the full source before removing cmap selectors.
	if (hasVariationSelectors) glyphBuffer.compact();

	// Pre-shaping: Apply complex script analysis
	const reorder = preShape(
		glyphBuffer,
		script,
		buffer.clusterLevel,
		indic,
		useMorx,
		face,
		plan,
		buffer,
	);

	const automaticFractions = plan[nestedLookups]?.automaticFractions;
	const fractions =
		automaticFractions && input.codepoints.includes(0x2044)
			? findFractions(
					glyphBuffer.infos,
					automaticFractions,
					direction === "rtl",
				)
			: undefined;

	// Apply GSUB
	const digest = applyGsub(
		font,
		glyphBuffer,
		plan,
		reorder,
		!(buffer.flags & BufferFlags.DoNotInsertDottedCircle),
		fractions,
	);

	// Select the positioning route before morx assigns deleted clusters.
	const preferKerxOverGpos =
		useMorx &&
		!vertical &&
		(!!font.gpos || plan.gposLookups.length > 0) &&
		hasSupportedHorizontalKerx(font, axisCoords);
	if (useMorx)
		applyMorx(font, glyphBuffer, direction === "rtl", preferKerxOverGpos);

	// Remove unused selectors before positioning so they cannot split pairs.
	if (hasVariationSelectors)
		hideVariationSelectors(font, glyphBuffer, leadingSelectors);

	const firstPositioning = preferKerxOverGpos ? undefined : plan.gposLookups[0];
	// Fraction-only positioning still needs the ordinary fallback.
	const hasGeneralPositioning =
		!!firstPositioning &&
		(!((firstPositioning.featureMask ?? 0) & FractionMask.All) ||
			plan.gposLookups.some(
				({ featureMask = 0 }) => !(featureMask & FractionMask.All),
			));
	// AAT places these marks through glyph selection and their outlines.
	const aatMarkPlacement =
		useMorx &&
		(thaiLao || (!vertical && (script === "tibt" || script === "guru")));
	const flags = initializePositions(
		face,
		glyphBuffer,
		digest,
		reuse,
		!hasGeneralPositioning &&
			!aatMarkPlacement &&
			fallbackFeatureEnabled(features, markTag),
	);
	const hasIgnorables = !!(flags & PositionFlags.HasIgnorables);
	const preserve = !!(buffer.flags & BufferFlags.PreserveDefaultIgnorables);

	if (vertical) positionVertical(face, glyphBuffer, preserve);

	// These USE scripts clear nominal GDEF mark advances before positioning.
	const earlyMarkClasses =
		!vertical &&
		(script === "cham" ||
			script === "sidd" ||
			script === "sund" ||
			script === "lana") &&
		!useMorx &&
		(hasGeneralPositioning || !font.kerx)
			? font.gdef?.glyphClassDef
			: undefined;
	const marksStartAtZero =
		!!earlyMarkClasses && earlyMarkClasses !== EMPTY_CLASS_DEF;
	if (marksStartAtZero) {
		for (let i = 0; i < glyphBuffer.length; i++) {
			if (
				earlyMarkClasses.get(glyphBuffer.infos[i]!.glyphId) === GlyphClass.Mark
			)
				glyphBuffer.positions[i]!.xAdvance = 0;
		}
	}

	if (firstPositioning && (hasGeneralPositioning || fractions)) {
		// Rounding is a per-call choice, independent of the cached lookup list.
		const markDelta =
			options.markRounding === MarkRounding.PerAttachment
				? plan[nestedLookups]?.rawDelta
				: plan[nestedLookups]?.delta;
		applyGpos(
			font,
			glyphBuffer,
			plan,
			script,
			hasIgnorables,
			digest,
			markDelta,
			preserve,
			marksStartAtZero,
			fractions,
		);
	} else if (!keepMarkHeights.has(getShapingScriptTag(plan.script))) {
		const classes = font.gdef?.glyphClassDef;
		// Keep AAT and complex scripts' existing horizontal advance policies.
		const zeroHorizontal =
			!useMorx &&
			script !== "hang" &&
			!usesUSE(script) &&
			classes &&
			classes !== EMPTY_CLASS_DEF;
		if (vertical || zeroHorizontal) {
			const axis = vertical ? "yAdvance" : "xAdvance";
			for (let i = 0; i < glyphBuffer.length; i++) {
				const pos = glyphBuffer.positions[i]!;
				const info = glyphBuffer.infos[i]!;
				if (
					pos[axis] &&
					(vertical
						? !isHangulTone(info.codepoint)
						: isNonspacingMark(info.codepoint)) &&
					classOf(font, info, classes, glyphBuffer) === GlyphClass.Mark
				)
					pos[axis] = 0;
			}
		}
	}
	if (!hasGeneralPositioning) {
		if (!vertical && fallbackFeatureEnabled(features, kernTag)) {
			positionFallbackKerning(
				font,
				glyphBuffer.infos,
				glyphBuffer.positions,
				direction === "rtl",
			);
		}
		// A kerx font already positions marks relative to their own origins.
		if (flags & PositionFlags.HasFallbackMarks && !font.kerx)
			positionFallbackMarks(
				font,
				glyphBuffer.infos,
				glyphBuffer.positions,
				direction,
				face,
				buffer.flags,
				vertical,
				vertical ? undefined : glyphBuffer,
			);
	}

	if (hasIgnorables && !preserve) {
		const invisible =
			buffer.flags & BufferFlags.RemoveDefaultIgnorables
				? 0
				: font.glyphId(0x20);
		for (let i = 0; i < glyphBuffer.length; i++) {
			const info = glyphBuffer.infos[i]!;
			if (!isHiddenControl(font, info)) continue;
			// The missing-glyph outline can be visible even at zero advance.
			if (!invisible) glyphBuffer.markDeleted(i);
			else {
				info.glyphId = invisible;
				glyphBuffer.positions[i]!.xAdvance = 0;
			}
		}
		if (glyphBuffer.hasPendingDeletions()) {
			mergeDeletedClusters(glyphBuffer, direction === "rtl");
			glyphBuffer.compact();
		}
	}
	if (vertical) {
		for (const pos of glyphBuffer.positions) {
			pos.xAdvance = 0;
			if (pos.yAdvance) pos.yAdvance = -pos.yAdvance;
		}
	}
	// Reverse for RTL
	if (direction === "rtl") {
		glyphBuffer.reverse();
	}
}

// Pre-shaping for complex scripts

enum ScriptReorder {
	None,
	Indic,
	Myanmar,
	USE,
}

function preShape(
	buffer: GlyphBuffer,
	script: string,
	clusterLevel: ClusterLevel,
	indic: boolean,
	useMorx: boolean,
	face: Face,
	plan: ShapePlan,
	context: UnicodeBuffer,
): ScriptReorder {
	// Arabic joining analysis
	const useJoining = joiningUseScripts.has(script);
	if (
		script === "arab" ||
		script === "syrc" ||
		script === "mand" ||
		script === "nko " ||
		script === "mong" ||
		useJoining
	) {
		if (useJoining) setupUseMasks(buffer.infos);
		setupArabicMasks(buffer.infos, true, context, script === "syrc");
		if (script === "mong") {
			// A positional ligature must match the letter and its free
			// variation selector. Copy the resolved joining form only.
			const { infos } = buffer;
			for (let i = 1; i < infos.length; i++) {
				const info = infos[i]!;
				const cp = info.codepoint;
				if ((cp >= 0x180b && cp <= 0x180d) || cp === 0x180f)
					info.mask = (info.mask & ~0xf) | (infos[i - 1]!.mask & 0xf);
			}
		}
		return ScriptReorder.None;
	}

	// Hebrew (RTL with marks)
	if (script === "hebr") {
		setupHebrewMasks(buffer.infos);
		return ScriptReorder.None;
	}

	// Hangul (Korean)
	if (script === "hang") {
		// Only a complete uncomposed syllable selects conjoining forms.
		const { ljmo, vjmo, tjmo } = HangulFeatureMask;
		let normalize = false;
		for (const info of buffer.infos) {
			info.mask &= ~(ljmo | vjmo | tjmo);
			if (
				isHangulJamo(info.codepoint) ||
				isHangulTone(info.codepoint) ||
				(!info.glyphId && isHangulSyllable(info.codepoint))
			)
				normalize = true;
		}
		if (normalize) {
			const normalized = normalizeHangul(
				buffer.infos,
				face,
				clusterLevel === ClusterLevel.MonotoneGraphemes,
				context,
			);
			// Composition and decomposition can leave the total length unchanged.
			if (normalized.length === buffer.infos.length) buffer.infos = normalized;
			else buffer.initFromInfos(normalized);
		}
		return ScriptReorder.None;
	}

	// Indic scripts (syllable-based)
	if (indic) return ScriptReorder.Indic;

	// Thai and Lao (the split vowels are already in visual order)
	if (script === "thai" || script === "lao ") {
		if (!useMorx) setupThaiLaoMasks(buffer.infos);
		return ScriptReorder.None;
	}

	if (script === "khmr") {
		// In the AAT path, morx splits vowels and moves pre-base forms.
		if (!useMorx) {
			setupKhmerMasks(buffer.infos);
			const trackSyllables = plan.gsubLookups.some(
				({ perSyllable, lookup, featureMask = 0 }) =>
					perSyllable &&
					((featureMask & KhmerFeatureMask.cfar) !== 0 ||
						(lookup.type !== GsubLookupType.Single &&
							lookup.type !== GsubLookupType.Alternate)),
			);
			reorderKhmer(buffer.infos, clusterLevel, trackSyllables);
		}
		return ScriptReorder.None;
	}

	// Myanmar (medials, pre-base vowels, stacking)
	if (script === "mymr" && !useMorx) return ScriptReorder.Myanmar;

	// Universal Shaping Engine (many other complex scripts)
	if (usesUSE(script)) {
		setupUseMasks(buffer.infos, buffer.direction === Direction.BTT);
		// Reorder once, after basic substitutions and before presentation.
		return useMorx ? ScriptReorder.None : ScriptReorder.USE;
	}
	return ScriptReorder.None;
}

// The run-local digest also identifies nested substitution outputs for
// USE reph and pre-base reordering.
type SubstitutionDigest = SetDigest & {
	useSubstitution?: typeof usePrefSubstitution | typeof useRephSubstitution;
	componentCounts?: Map<GlyphInfo, number>;
	fractions?: Map<GlyphInfo, number>;
};

function reorderUseBuffer(
	font: Font,
	buffer: GlyphBuffer,
	insertCircle: boolean,
	digest?: SetDigest,
): void {
	if (insertCircle) {
		const circle = insertUseDottedCircles(buffer, font);
		if (circle) digest?.add(circle);
	}
	reorderUSE(buffer.infos, buffer.clusterLevel, font, previousComponent);
}

function reorderForGsub(
	font: Font,
	buffer: GlyphBuffer,
	plan: ShapePlan,
	script: ScriptReorder,
	insertCircle: boolean,
	digest?: SetDigest,
): void {
	switch (script) {
		case ScriptReorder.Indic:
			shapeIndic(
				buffer.infos,
				buffer.clusterLevel !== ClusterLevel.Characters,
				plan,
			);
			break;
		case ScriptReorder.Myanmar:
			setupMyanmarMasks(buffer.infos);
			reorderMyanmar(
				buffer.infos,
				buffer.clusterLevel,
				buffer.direction === Direction.BTT,
			);
			break;
		case ScriptReorder.USE:
			reorderUseBuffer(font, buffer, insertCircle, digest);
			break;
	}
}

// GSUB application
function applyGsub(
	font: Font,
	buffer: GlyphBuffer,
	plan: ShapePlan,
	reorder = ScriptReorder.None,
	insertCircle = false,
	fractions?: Map<GlyphInfo, number>,
): SetDigest | undefined {
	const lookups = plan.gsubLookups;
	if (!lookups.length) {
		if (reorder) reorderForGsub(font, buffer, plan, reorder, insertCircle);
		return;
	}
	// Add new glyph IDs as substitutions run. Stale bits can only cause extra
	// coverage checks, never a missed lookup, even after same-length changes.
	const bufferDigest: SubstitutionDigest = SetDigest.forBuffer(buffer.length);
	const infos = buffer.infos;
	if (fractions) bufferDigest.fractions = fractions;
	for (let i = 0; i < buffer.length; i++) {
		bufferDigest.add(infos[i]!.glyphId);
	}

	let labelSyllables =
		reorder === ScriptReorder.Indic || reorder === ScriptReorder.Myanmar;
	for (let i = 0; i < lookups.length; i++) {
		const entry = lookups[i]!;
		const mask = entry.featureMask ?? 0;
		if (
			mask & FractionMask.All &&
			!(mask & ~FractionMask.All) &&
			!bufferDigest.fractions
		)
			continue;
		if (reorder && !entry.beforeReorder) {
			reorderForGsub(font, buffer, plan, reorder, insertCircle, bufferDigest);
			reorder = ScriptReorder.None;
		}
		// Skip entire lookup if no glyph in buffer could match
		const filter = entry.lookup.digest;
		if (!bufferDigest.mayIntersect(filter)) continue;
		// Short runs use coarse masks. Probe the lookup's wider filter before
		// decoding a possible match. Cap this extra scan at eight glyphs.
		if (infos.length <= 8 && filter.glyphSlots) {
			const slots = filter.glyphSlots;
			let n = 0;
			// Unrestricted lookups only need the glyph ID.
			if (!mask) {
				while (n < infos.length && !mayHaveGlyph(slots, infos[n]!.glyphId)) n++;
			} else {
				while (n < infos.length) {
					const info = infos[n]!;
					if (
						mayHaveGlyph(slots, info.glyphId) &&
						featureMatches(font, info, mask, bufferDigest.fractions)
					)
						break;
					n++;
				}
			}
			if (n === infos.length) continue;
		}
		if (entry.lookup.type === GsubLookupType.Context) {
			const required = entry.lookup[lastInput];
			if (required && !bufferDigest.mayIntersect(required)) continue;
		}

		if (entry.usePref || entry.useReph || bufferDigest.useSubstitution)
			bufferDigest.useSubstitution = entry.usePref
				? usePrefSubstitution
				: entry.useReph
					? useRephSubstitution
					: undefined;
		// A contextual rule may inspect neighbors across a joiner without
		// allowing a ligature to consume input on both sides of it.
		const autoJoiner =
			entry.joinerPolicy === JoinerPolicy.Skip ||
			(entry.joinerPolicy === JoinerPolicy.ContextOnly &&
				entry.lookup.type === GsubLookupType.ChainingContext);
		if (
			entry.perSyllable &&
			entry.lookup.type !== GsubLookupType.Single &&
			entry.lookup.type !== GsubLookupType.Alternate
		) {
			// Indic and Myanmar need syllable labels only if a logical-order
			// lookup can match. USE and Khmer label during preprocessing.
			if (labelSyllables && reorder) {
				if (reorder === ScriptReorder.Indic) setupIndicMasks(infos);
				else setupMyanmarSyllables(infos);
				labelSyllables = false;
			}
			if (infos.length > 1) {
				applyBySyllable(
					font,
					buffer,
					entry.lookup,
					plan,
					bufferDigest,
					entry.featureMask,
					autoJoiner,
				);
				continue;
			}
		}
		applyGsubLookup(
			font,
			buffer,
			entry.lookup,
			plan,
			bufferDigest,
			entry.featureMask,
			autoJoiner,
		);
		// Subsequent contextual rules must see the actual neighbors.
		if (buffer.hasPendingDeletions()) buffer.compact();
	}
	if (reorder)
		reorderForGsub(font, buffer, plan, reorder, insertCircle, bufferDigest);
	return bufferDigest;
}

// Keep the entire lookup, including nested substitutions, inside each
// syllable. Reuse one scratch buffer and retain the original glyph objects.
function applyBySyllable(
	font: Font,
	buffer: GlyphBuffer,
	lookup: AnyGsubLookup,
	plan: ShapePlan,
	added: SubstitutionDigest,
	mask: number | undefined,
	autoJoiner: boolean,
): void {
	const run = new GlyphBuffer();
	run.direction = buffer.direction;
	run.clusterLevel = buffer.clusterLevel;
	run.ligatureComponents = buffer.ligatureComponents;
	const infos = buffer.infos;
	const source = infos.slice();
	// Pooled runs already own positions. Fresh runs allocate them after GSUB.
	const positions = buffer.positions.length
		? buffer.positions.slice()
		: undefined;
	buffer.positions.length = 0;
	infos.length = 0;
	for (let i = 0; i < source.length; ) {
		const syllable = source[i]!.mask >>> 16;
		do {
			if (positions) run.positions.push(positions[i]!);
			run.infos.push(source[i++]!);
		} while (i < source.length && source[i]!.mask >>> 16 === syllable);
		applyGsubLookup(font, run, lookup, plan, added, mask, autoJoiner);
		if (run.hasPendingDeletions()) run.compact();
		for (const info of run.infos) infos.push(info);
		if (positions) for (const pos of run.positions) buffer.positions.push(pos);
		run.infos.length = 0;
		run.positions.length = 0;
	}
	buffer.ligatureComponents = run.ligatureComponents;
}

function featureMatches(
	font: Font,
	info: GlyphInfo,
	mask: number,
	fractions?: Map<GlyphInfo, number>,
): boolean {
	if (mask < rtlmFallbackMask) return !mask || (info.mask & mask) !== 0;
	if (info.mask & (mask & (rtlmFallbackMask - 1))) return true;
	if (mask & FractionMask.All && mask & (fractions?.get(info) ?? 0))
		return true;
	if (!(mask & rtlmFallbackMask)) return false;
	const cp = info.codepoint;
	const mirrored = mirrorLookup()(cp);
	return mirrored === cp || !font.glyphId(mirrored);
}

function maySubstitute(
	font: Font,
	info: GlyphInfo,
	digest: SetDigest,
	featureMask: number,
	fractions?: Map<GlyphInfo, number>,
): boolean {
	return (
		digest.mayHave(info.glyphId) &&
		(!featureMask || featureMatches(font, info, featureMask, fractions))
	);
}

function applyGsubLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: AnyGsubLookup,
	plan: ShapePlan,
	added?: SubstitutionDigest,
	featureMask = 0,
	autoJoiner = false,
): void {
	switch (lookup.type) {
		case GsubLookupType.Single:
			applySingleSubstLookup(font, buffer, lookup, added, featureMask);
			break;
		case GsubLookupType.Multiple:
			applyMultipleSubstLookup(font, buffer, lookup, added, featureMask);
			break;
		case GsubLookupType.Alternate:
			// Alternate requires user selection - use first alternate as default
			applyAlternateSubstLookup(font, buffer, lookup, added, featureMask);
			break;
		case GsubLookupType.Ligature:
			applyLigatureSubstLookup(
				font,
				buffer,
				lookup,
				added,
				featureMask,
				-1,
				autoJoiner,
				getShapingScriptTag(plan.script) === devaTag,
			);
			break;
		case GsubLookupType.Context:
			applyContextSubstLookup(
				font,
				buffer,
				lookup,
				plan,
				added,
				featureMask,
				-1,
				0,
				autoJoiner,
			);
			break;
		case GsubLookupType.ChainingContext:
			applyChainingContextSubstLookup(
				font,
				buffer,
				lookup,
				plan,
				added,
				featureMask,
				autoJoiner,
			);
			break;
		// Note: Extension lookups (Type 7) are unwrapped during parsing
		// and converted to their actual lookup types, so no case needed here
		case GsubLookupType.ReverseChainingSingle:
			applyReverseChainingSingleSubstLookup(
				font,
				buffer,
				lookup,
				added,
				featureMask,
				autoJoiner,
			);
			break;
	}
}

function substituteGlyph(
	info: GlyphInfo,
	id: GlyphId,
	added?: SubstitutionDigest,
): void {
	setGlyphSubstitution(info, id);
	if (added?.useSubstitution) info.mask |= added.useSubstitution;
	added?.add(id);
}

function applySingleSubstLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: SingleSubstLookup,
	added?: SubstitutionDigest,
	featureMask = 0,
): void {
	const infos = buffer.infos;
	const len = infos.length;
	const digest = lookup.digest;

	// FAST PATH: No skip checking needed
	if (lookup.flag === 0) {
		// Super-fast path for single subtable (very common)
		if (lookup.subtables.length === 1) {
			const subtable = lookup.subtables[0]!;
			if (subtable.format === 1 && subtable.deltaGlyphId !== undefined) {
				const delta = subtable.deltaGlyphId;
				for (let i = 0; i < len; i++) {
					const info = infos[i]!;
					// Fast digest check before expensive Coverage lookup
					if (!maySubstitute(font, info, digest, featureMask, added?.fractions))
						continue;
					if (subtable.coverage.get(info.glyphId) !== null) {
						substituteGlyph(info, (info.glyphId + delta) & 0xffff, added);
					}
				}
			} else if (subtable.format === 2 && subtable.substituteGlyphIds) {
				const subs = subtable.substituteGlyphIds;
				for (let i = 0; i < len; i++) {
					const info = infos[i]!;
					// Fast digest check before expensive Coverage lookup
					if (!maySubstitute(font, info, digest, featureMask, added?.fractions))
						continue;
					const idx = subtable.coverage.get(info.glyphId);
					if (idx !== null) {
						const rep = subs[idx];
						if (rep !== undefined) {
							substituteGlyph(info, rep, added);
						}
					}
				}
			}
			return;
		}
		// Multiple subtables - use function
		for (let i = 0; i < len; i++) {
			const info = infos[i]!;
			// Fast digest check before expensive Coverage lookup
			if (!maySubstitute(font, info, digest, featureMask, added?.fractions))
				continue;
			const replacement = applySingleSubst(lookup, info.glyphId);
			if (replacement !== null) {
				substituteGlyph(info, replacement, added);
			}
		}
		return;
	}

	// WITH SKIP: Need to check each glyph
	const props = lookupProps(lookup);
	for (let i = 0; i < len; i++) {
		const info = infos[i]!;
		// Fast digest check before expensive Coverage lookup
		if (!maySubstitute(font, info, digest, featureMask, added?.fractions))
			continue;
		if (shouldSkipGlyph(font, info, props, buffer)) continue;
		const replacement = applySingleSubst(lookup, info.glyphId);
		if (replacement !== null) {
			substituteGlyph(info, replacement, added);
		}
	}
}

// Only additional outputs of a multiple substitution get these links.
// They are fresh objects, so a pooled input cannot inherit an old link.
const previousComponent = new WeakMap<GlyphInfo, GlyphInfo>();

// A removed cluster belongs to the preceding output cluster, or the
// next one at the start of the run. Walk in source order so a sequence
// of deletions needs only one write per surviving glyph.
function mergeDeletedClusters(buffer: GlyphBuffer, reverseAfter = false): void {
	if (buffer.clusterLevel === ClusterLevel.Characters) return;
	const { infos } = buffer;
	const bottomUp = buffer.direction === Direction.BTT;
	const step = bottomUp ? -1 : 1;
	const end = bottomUp ? -1 : infos.length;
	let pending: number | undefined;
	for (let i = bottomUp ? infos.length - 1 : 0; i !== end; ) {
		const start = i;
		const cluster = infos[i]!.cluster;
		let removed = true;
		do {
			if (!buffer.isDeleted(i)) removed = false;
			i += step;
		} while (i !== end && infos[i]!.cluster === cluster);
		if (removed) {
			pending ??= cluster;
			continue;
		}
		if (pending !== undefined) {
			for (let j = start; j !== i; j += step) infos[j]!.cluster = pending;
			pending = undefined;
		}
		if (!bottomUp && !reverseAfter) break;
	}
}

function applyMultipleSubstLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: MultipleSubstLookup,
	added?: SubstitutionDigest,
	featureMask = 0,
	target = -1,
): void {
	const props = lookupProps(lookup);
	const digest = lookup.digest;
	let i = target < 0 ? 0 : target;
	let deleted = false;
	while (i < buffer.infos.length && (target < 0 || i === target)) {
		const info = buffer.infos[i];
		if (
			!info ||
			!maySubstitute(font, info, digest, featureMask, added?.fractions) ||
			(props && shouldSkipGlyph(font, info, props, buffer))
		) {
			i++;
			continue;
		}

		let applied = false;
		const subtables = lookup.subtables;
		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			const coverageIndex = subtable.coverage.get(info.glyphId);
			if (coverageIndex === null) continue;

			const sequence = subtable.sequences[coverageIndex];
			if (!sequence) continue;
			// An explicitly empty sequence deletes the input. Leave its slot
			// in place until this lookup finishes, just as for ligatures.
			if (!sequence.length) {
				buffer.markDeleted(i);
				deleted = true;
				i++;
				applied = true;
				break;
			}

			const firstGlyph = sequence[0];
			if (firstGlyph === undefined) continue;

			// Replace with first glyph
			substituteGlyph(info, firstGlyph, added);
			const components = buffer.ligatureComponents;
			const component = components?.get(info);
			const fractions = added?.fractions;
			const fraction = fractions?.get(info);
			if (sequence.length > 1) {
				added?.componentCounts?.delete(info);
				previousComponent.delete(info);
				if (component === independentLigature) components!.delete(info);
			}

			// Insert remaining glyphs (avoid array destructuring allocation)
			for (let j = 1; j < sequence.length; j++) {
				const glyphId = sequence[j]!;
				const newInfo: GlyphInfo = {
					glyphId,
					cluster: info.cluster,
					mask: info.mask,
					codepoint: info.codepoint,
				};
				const newPos: GlyphPosition = {
					xAdvance: 0,
					yAdvance: 0,
					xOffset: 0,
					yOffset: 0,
				};
				if (substitutedControls.has(info)) substitutedControls.add(newInfo);
				if (fraction) fractions?.set(newInfo, fraction);
				// All pieces of a split mark stay on its original letter.
				if (component !== undefined && component >= 0)
					components!.set(newInfo, component);
				added?.add(glyphId);
				previousComponent.set(newInfo, buffer.infos[i + j - 1]!);
				buffer.insertGlyph(i + j, newInfo, newPos);
			}

			i += sequence.length;
			applied = true;
			break;
		}

		if (!applied) i++;
	}
	if (deleted) mergeDeletedClusters(buffer);
}

function applyAlternateSubstLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: AlternateSubstLookup,
	added?: SubstitutionDigest,
	featureMask = 0,
	target = -1,
): void {
	const props = lookupProps(lookup);
	// Alternate substitution allows selecting from multiple alternates
	// By default, use the first alternate (index 0)
	const infos = buffer.infos;
	const subtables = lookup.subtables;
	const digest = lookup.digest;
	const end = target < 0 ? infos.length : target + 1;
	for (let i = target < 0 ? 0 : target; i < end; i++) {
		const info = infos[i]!;
		if (!maySubstitute(font, info, digest, featureMask, added?.fractions))
			continue;
		if (props && shouldSkipGlyph(font, info, props, buffer)) continue;

		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			const coverageIndex = subtable.coverage.get(info.glyphId);
			if (coverageIndex === null) continue;

			const alternateSet = subtable.alternateSets[coverageIndex];
			if (!alternateSet || alternateSet.length === 0) continue;

			const firstAlternate = alternateSet[0];
			if (firstAlternate === undefined) continue;

			// Use first alternate by default
			substituteGlyph(info, firstAlternate, added);
			break;
		}
	}
}

// A ligature that functions as a mark can attach independently. Like a
// following mark, it uses the last anchor in mark-to-ligature positioning.
const independentLigature = -1;

// A ligature precedes its attached marks. Stop at the first input when
// checking whether another ligature intervenes between two marks.
function componentBase(buffer: GlyphBuffer, pos: number, stop: number): number {
	const components = buffer.ligatureComponents!;
	let i = pos - 1;
	while (
		i > stop &&
		(buffer.isDeleted(i) || (components.get(buffer.infos[i]!) ?? -1) >= 0)
	)
		i--;
	return i;
}

// Lookahead and backtrack do not consume glyphs. An input can consume
// marks on its own component or cross components if it skips their base.
function sameInputComponent(
	font: Font,
	buffer: GlyphBuffer,
	first: number,
	pos: number,
	lookupFlag: number,
): boolean {
	const components = buffer.ligatureComponents;
	if (!components || first === pos) return true;
	const a = components.get(buffer.infos[first]!) ?? -1;
	const b = components.get(buffer.infos[pos]!) ?? -1;
	if (a < 0) return b < 0 || componentBase(buffer, pos, first) === first;
	if (a === b && componentBase(buffer, pos, first) === first) return true;
	if (!lookupFlag) return false;
	const base = componentBase(buffer, first, -1);
	return (
		base >= 0 && shouldSkipGlyph(font, buffer.infos[base]!, lookupFlag, buffer)
	);
}

function applyLigatureSubstLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: LigatureSubstLookup,
	added?: SubstitutionDigest,
	featureMask = 0,
	target = -1,
	autoJoiner = false,
	sameSyllable = false,
): void {
	const infos = buffer.infos;
	const len = infos.length;
	const { subtables, digest } = lookup;
	const slots = digest.glyphSlots;
	const props = lookupProps(lookup);
	const gdef = filteringGdef(font, props);
	// Match only components required by a covered ligature. Keep indices as
	// numbers so that a long paragraph cannot wrap a 16-bit scratch index.
	const limit = target < 0 ? len : target + 1;
	nextGlyph: for (let i = target < 0 ? 0 : target; i < limit; i++) {
		const info = infos[i];
		if (
			!info ||
			(featureMask !== 0 &&
				!featureMatches(font, info, featureMask, added?.fractions)) ||
			!(slots
				? mayHaveGlyph(slots, info.glyphId)
				: digest.mayHave(info.glyphId)) ||
			(gdef && skipClass(gdef, info, props, buffer))
		)
			continue;
		for (let si = 0; si < subtables.length; si++) {
			const subtable = subtables[si]!;
			const index = subtable.coverage.get(info.glyphId);
			if (index === null) continue;
			const set = ligatureSetAt(subtable, index);
			if (!set) continue;

			// All alternatives start at the same next eligible component.
			// An explicit ZWJ can still select a different starting position.
			let first = i + 1;
			while (
				first < len &&
				(buffer.isDeleted(first) ||
					(gdef && skipClass(gdef, infos[first]!, props, buffer)))
			)
				first++;
			const next = infos[first];
			const implicit =
				!!next && isImplicitControl(font, infos, first, autoJoiner);
			const ligatures = set.ligatures;
			for (let l = 0; l < ligatures.length; l++) {
				const ligature = ligatures[l]!;
				const ids = ligature.componentGlyphIds;
				if (ids.length && !implicit && next?.glyphId !== ids[0]) continue;
				// A plain pair is fully matched here. Joiners, feature masks and
				// syllable boundaries still require the component checks below.
				const end =
					ids.length === 1 &&
					!implicit &&
					!sameSyllable &&
					!featureMask &&
					!buffer.ligatureComponents
						? first + 1
						: ids.length
							? matchLigatureComponents(
									font,
									buffer,
									ids,
									first,
									implicit,
									gdef,
									props,
									autoJoiner,
									sameSyllable ? info.mask >>> 16 : -1,
									featureMask,
									i,
									added?.fractions,
								)
							: i + 1;
				if (end < 0) continue;

				commitLigature(
					font,
					buffer,
					i,
					end,
					ligature,
					gdef,
					props,
					autoJoiner,
					added,
				);
				i = end - 1;
				continue nextGlyph;
			}
		}
	}
}

// Return the exclusive end of the match, or -1 without changing the buffer.
// The caller checked the first component unless a hidden joiner intervened.
function matchLigatureComponents(
	font: Font,
	buffer: GlyphBuffer,
	ids: GlyphId[],
	end: number,
	implicit: boolean,
	gdef: GdefTable | null,
	props: number,
	autoJoiner: boolean,
	syllable: number,
	featureMask: number,
	start: number,
	fractions?: Map<GlyphInfo, number>,
): number {
	const infos = buffer.infos,
		len = infos.length;
	if (ids.length > len - end) return -1;
	for (let k = 0; k < ids.length; k++) {
		const id = ids[k]!;
		if (k || implicit) {
			while (
				end < len &&
				(buffer.isDeleted(end) ||
					(infos[end]!.glyphId !== id &&
						isImplicitControl(font, infos, end, autoJoiner)) ||
					(gdef && skipClass(gdef, infos[end]!, props, buffer)))
			)
				end++;
			if (end >= len || infos[end]?.glyphId !== id) return -1;
		}
		if (!featureMatches(font, infos[end]!, featureMask, fractions)) return -1;
		if (!sameInputComponent(font, buffer, start, end, props)) return -1;
		if (
			syllable >= 0 &&
			syllable !== infos[end]!.mask >>> 16 &&
			!ids.includes(font.glyphId(0x200d))
		)
			return -1;
		end++;
	}
	return end;
}

// Only the winning alternative may change glyphs, clusters or mark ownership.
function commitLigature(
	font: Font,
	buffer: GlyphBuffer,
	i: number,
	end: number,
	ligature: Ligature,
	gdef: GdefTable | null,
	props: number,
	autoJoiner: boolean,
	added?: SubstitutionDigest,
): void {
	const infos = buffer.infos,
		len = infos.length,
		info = infos[i]!,
		ids = ligature.componentGlyphIds;
	const classes = (gdef ?? font.gdef)?.glyphClassDef;
	const resultClass = classes?.get(ligature.ligatureGlyph);
	const inferClass = !classes || classes === EMPTY_CLASS_DEF;
	// Composing a base with marks does not create addressable components.
	const baseComposition =
		resultClass === GlyphClass.Base &&
		classes &&
		classes.get(info.glyphId) === GlyphClass.Base &&
		ids.every((id) => classes.get(id) === GlyphClass.Mark);
	if (resultClass === GlyphClass.Mark && classes) {
		let independent = classes.get(info.glyphId) !== GlyphClass.Mark;
		for (let k = 0; !independent && k < ids.length; k++)
			independent = classes.get(ids[k]!) !== GlyphClass.Mark;
		if (independent) {
			buffer.ligatureComponents ??= new Map();
			buffer.ligatureComponents.set(info, independentLigature);
		}
	}
	substituteGlyph(info, ligature.ligatureGlyph, added);
	// Merge the entire last cluster, including marks after a consumed glyph.
	const last = infos[end - 1]!.cluster;
	const merge = buffer.clusterLevel !== ClusterLevel.Characters;
	// In bottom-to-top runs the last input has the lowest cluster. Set
	// it before assigning skipped marks, including the first input's peers.
	if (merge && last < info.cluster) {
		const first = info.cluster;
		for (let j = i; j >= 0 && infos[j]!.cluster === first; j--)
			infos[j]!.cluster = last;
	}
	// A previous lookup may already have joined several letters into
	// a single input. Count the original letters for mark attachment.
	const counts = added?.componentCounts;
	let start = 0;
	let count = counts?.get(info) ?? 1;
	let component = 0;
	let combinedBases = false;
	for (let j = i + 1; j < end; j++) {
		if (buffer.isDeleted(j)) continue;
		if (
			(gdef && skipClass(gdef, infos[j]!, props, buffer)) ||
			(infos[j]!.glyphId !== ids[component] &&
				isImplicitControl(font, infos, j, autoJoiner))
		) {
			if (!baseComposition) {
				buffer.ligatureComponents ??= new Map();
				const marks = buffer.ligatureComponents;
				const index = marks.get(infos[j]!);
				marks.set(
					infos[j]!,
					start +
						(index !== undefined && index >= 0 && index < count
							? index
							: count - 1),
				);
			}
			// A skipped mark survives inside the ligature's source span.
			if (merge) infos[j]!.cluster = info.cluster;
			continue;
		}
		// Preserve a base or mark class when only marks were added.
		if (
			inferClass &&
			!combinedBases &&
			implicitClass(infos[j]!, buffer) !== GlyphClass.Mark
		)
			combinedBases = true;
		component++;
		start += count;
		count = counts?.get(infos[j]!) ?? 1;
		if (merge) info.cluster = Math.min(info.cluster, infos[j]!.cluster);
		buffer.markDeleted(j);
	}
	if (combinedBases) {
		buffer.ligatureComponents ??= new Map();
		buffer.ligatureComponents.set(info, independentLigature);
	}
	if (
		added &&
		ids.length &&
		(combinedBases || resultClass === GlyphClass.Ligature)
	) {
		added.componentCounts ??= new Map();
		added.componentCounts.set(info, start + count);
	}
	// Marks belonging to the last input follow the matched span. Shift
	// them even if GDEF omitted either ligature. Consuming an attached
	// mark leaves its peers on their original component.
	const marks = buffer.ligatureComponents;
	if (marks && start && (marks.get(infos[end - 1]!) ?? -1) < 0) {
		for (let j = end; j < len; j++) {
			const index = marks.get(infos[j]!);
			if (index === undefined || index < 0) break;
			marks.set(infos[j]!, start + Math.min(index, count - 1));
		}
	}
	if (merge && last !== info.cluster) {
		for (let j = end; j < len && infos[j]!.cluster === last; j++)
			infos[j]!.cluster = info.cluster;
	}
}

function applyContextSubstLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: ContextSubstLookup,
	plan: ShapePlan,
	added?: SubstitutionDigest,
	featureMask = 0,
	target = -1,
	depth = 0,
	autoJoiner = false,
): void {
	if (depth > 8) return;
	const props = lookupProps(lookup);
	const gdef = filteringGdef(font, props);
	const infos = buffer.infos;
	const span: InputSpan = {
		end: 0,
		skipZwj: autoJoiner && plan.script !== arabTag,
		inputMask: featureMask >= rtlmFallbackMask ? featureMask : 0,
		fractions: added?.fractions,
	};

	const digest = lookup.digest;
	const slots = digest.glyphSlots;

	// Context substitution - matches input sequence and applies nested lookups
	const all = lookup.subtables;
	const indexMap = candidates(lookup);
	for (
		let i = target < 0 ? 0 : target;
		i < infos.length && (target < 0 || i === target);
		i++
	) {
		const info = infos[i];
		if (
			!info ||
			(featureMask !== 0 &&
				!featureMatches(font, info, featureMask, added?.fractions)) ||
			!(slots
				? mayHaveGlyph(slots, info.glyphId)
				: digest.mayHave(info.glyphId)) ||
			buffer.isDeleted(i)
		)
			continue;
		if (gdef && skipClass(gdef, info, props, buffer)) continue;

		const subtables = indexMap
			? applicable(indexMap, lookup, info.glyphId)
			: all;
		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			let lookupRecords: SequenceLookupRecord[] | null = null;

			if (subtable.format === 1) {
				lookupRecords = matchContextFormat1(
					font,
					buffer,
					i,
					subtable,
					props,
					span,
				);
			} else if (subtable.format === 2) {
				lookupRecords = matchContextFormat2(
					font,
					buffer,
					i,
					subtable,
					props,
					span,
				);
			} else if (subtable.format === 3) {
				if (matchContextFormat3(font, buffer, i, subtable, props, span)) {
					lookupRecords = subtable.lookupRecords;
				}
			}

			if (lookupRecords) {
				const before = infos.length;
				applyNestedLookups(
					font,
					buffer,
					i,
					lookupRecords,
					plan,
					added,
					props,
					featureMask,
					span.end,
					depth,
					span,
				);
				i = span.end - 1 + (infos.length - before);
				break;
			}
		}
	}
}

// Cache only first-glyph eligibility. Full matching still runs in original
// lookup order, including the backtrack, lookahead and skipped marks.
type ContextualLookup =
	| ChainingContextSubstLookup
	| ChainingContextPosLookup
	| ContextSubstLookup;
type CandidateList = ContextualLookup["subtables"][number][];
type CandidateCache = Map<GlyphId, CandidateList>;
// The lookup setter renews its digest even when assigned the same array.
const lookupIndexes = new WeakMap<
	CandidateList,
	{ digest: SetDigest; map: CandidateCache }
>();

function candidates(lookup: ContextualLookup): CandidateCache | null {
	const tables = lookup.subtables;
	if (tables.length < 3) return null;
	const cached = lookupIndexes.get(tables);
	if (cached && cached.digest === lookup.digest) return cached.map;
	const map: CandidateCache = new Map();
	lookupIndexes.set(tables, { digest: lookup.digest, map });
	return map;
}

function applicable<T extends ContextualLookup>(
	map: CandidateCache,
	lookup: T,
	glyphId: GlyphId,
): T["subtables"] {
	const cached = map.get(glyphId);
	if (cached) return cached as T["subtables"];
	if (map.size >= 64) return lookup.subtables;
	const list = lookup.subtables.filter(
		(table) =>
			table.format !== 3 ||
			("coverages" in table ? table.coverages : table.inputCoverages)[0]?.get(
				glyphId,
			) !== null,
	);
	map.set(glyphId, list);
	return list as T["subtables"];
}

function applyChainingContextSubstLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: ChainingContextSubstLookup,
	plan: ShapePlan,
	added?: SubstitutionDigest,
	featureMask = 0,
	skipZwnj = false,
	target = -1,
	depth = 0,
): void {
	if (depth > 8) return;
	const props = lookupProps(lookup);
	const gdef = filteringGdef(font, props);
	const infos = buffer.infos;
	const span: InputSpan = {
		end: 0,
		skipZwj: skipZwnj && plan.script !== arabTag,
		inputMask: featureMask >= rtlmFallbackMask ? featureMask : 0,
		fractions: added?.fractions,
	};

	const { digest, subtables: all } = lookup;
	const slots = digest.glyphSlots;

	const indexMap = candidates(lookup);
	for (
		let i = target < 0 ? 0 : target;
		i < infos.length && (target < 0 || i === target);
		i++
	) {
		const info = infos[i];
		if (
			!info ||
			(featureMask !== 0 &&
				!featureMatches(font, info, featureMask, added?.fractions)) ||
			!(slots
				? mayHaveGlyph(slots, info.glyphId)
				: digest.mayHave(info.glyphId)) ||
			(gdef && skipClass(gdef, info, props, buffer)) ||
			buffer.isDeleted(i)
		)
			continue;

		const subtables = indexMap
			? applicable(indexMap, lookup, info.glyphId)
			: all;
		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			let lookupRecords: SequenceLookupRecord[] | null = null;

			if (subtable.format === 1) {
				lookupRecords = matchChainingFormat1(
					font,
					buffer,
					i,
					subtable,
					props,
					skipZwnj,
					span,
				);
			} else if (subtable.format === 2) {
				lookupRecords = matchChainingFormat2(
					font,
					buffer,
					i,
					subtable,
					props,
					skipZwnj,
					span,
				);
			} else if (subtable.format === 3) {
				span.end = chainingInputEnd(
					font,
					buffer,
					i,
					subtable,
					props,
					skipZwnj,
					span,
				);
				if (!span.end) continue;
				// A joiner in the following syllable cannot request a half form
				// from the reph moved to the end of this one.
				if (
					getShapingScriptTag(plan.script) === devaTag &&
					span.end > i + 1 &&
					info.mask >>> 16 !== infos[span.end - 1]!.mask >>> 16
				)
					continue;
				lookupRecords = subtable.lookupRecords;
			}

			if (lookupRecords) {
				const before = infos.length;
				applyNestedLookups(
					font,
					buffer,
					i,
					lookupRecords,
					plan,
					added,
					props,
					featureMask,
					span.end,
					depth,
					span,
				);
				// A match consumes its input even if a nested lookup does nothing.
				// Expansion adds slots. Deleted glyphs stay in place until compaction.
				i = span.end - 1 + (infos.length - before);
				break;
			}
		}
	}
}

function applyReverseChainingSingleSubstLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: ReverseChainingSingleSubstLookup,
	added?: SubstitutionDigest,
	featureMask = 0,
	skipZwnj = true,
): void {
	const props = lookupProps(lookup);
	const infos = buffer.infos;
	const subtables = lookup.subtables;
	const digest = lookup.digest;
	// Process in reverse order
	for (let i = infos.length - 1; i >= 0; i--) {
		const info = infos[i];
		if (!info) continue;
		if (!maySubstitute(font, info, digest, featureMask, added?.fractions))
			continue;
		if (props && shouldSkipGlyph(font, info, props, buffer)) continue;

		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			const coverageIndex = subtable.coverage.get(info.glyphId);
			if (coverageIndex === null) continue;

			// Reverse traversal does not swap logical backtrack and lookahead.
			if (!matchContextSides(font, buffer, i, i + 1, subtable, props, skipZwnj))
				continue;

			// Apply substitution
			const substitute = subtable.substituteGlyphIds[coverageIndex];
			if (substitute !== undefined) {
				substituteGlyph(info, substitute, added);
			}
			break;
		}
	}
}

// Note: Extension lookups (Type 7) are unwrapped during parsing,
// so no applyExtensionGsubLookup function is needed at runtime.

// The physical span includes ignored glyphs. It bounds nested targets and
// tells the caller where to resume scanning after a successful match.
interface InputSpan {
	end: number;
	skipZwj?: boolean;
	positioning?: boolean;
	inputMask?: number;
	fractions?: Map<GlyphInfo, number>;
	skipped?: Set<GlyphInfo>;
}

// Only a mismatch can skip a control. Remember its identity so a nested
// lookup still finds its target after a preceding expansion or deletion.
function skipInputControl(
	font: Font,
	infos: GlyphInfo[],
	pos: number,
	span?: InputSpan,
): boolean {
	if (!span || infos[pos]!.codepoint < 0xad) return false;
	if (
		span.positioning
			? !isHiddenControl(font, infos[pos]!)
			: !isImplicitControl(font, infos, pos, !!span.skipZwj)
	)
		return false;
	span.skipped ??= new Set();
	span.skipped.add(infos[pos]!);
	return true;
}

/** Match Context Format 1 - glyph-based rules */
function matchContextFormat1(
	font: Font,
	buffer: GlyphBuffer,
	startIndex: number,
	subtable: ContextSubstFormat1,
	lookupFlag: number,
	span?: InputSpan,
): SequenceLookupRecord[] | null {
	const firstGlyph = buffer.infos[startIndex]?.glyphId;
	const coverageIndex = subtable.coverage.get(firstGlyph);
	if (coverageIndex === null) return null;

	const ruleSet = subtable.ruleSets[coverageIndex];
	if (!ruleSet) return null;

	for (let r = 0; r < ruleSet.length; r++) {
		const rule = ruleSet[r]!;
		const end = glyphSequenceEnd(
			font,
			buffer,
			startIndex + 1,
			rule.inputSequence,
			lookupFlag,
			false,
			false,
			span,
		);
		if (end >= 0) {
			if (span) span.end = end;
			return rule.lookupRecords;
		}
	}
	return null;
}

/** Match Context Format 2 - class-based rules */
function matchContextFormat2(
	font: Font,
	buffer: GlyphBuffer,
	startIndex: number,
	subtable: ContextSubstFormat2,
	lookupFlag: number,
	span?: InputSpan,
): SequenceLookupRecord[] | null {
	const firstGlyph = buffer.infos[startIndex]?.glyphId;
	const coverageIndex = subtable.coverage.get(firstGlyph);
	if (coverageIndex === null) return null;

	const firstClass = subtable.classDef.get(firstGlyph);
	const classRuleSet = subtable.classRuleSets[firstClass];
	if (!classRuleSet) return null;

	for (let r = 0; r < classRuleSet.length; r++) {
		const rule = classRuleSet[r]!;
		const end = classSequenceEnd(
			font,
			buffer,
			startIndex + 1,
			rule.inputClasses,
			subtable.classDef,
			lookupFlag,
			false,
			false,
			span,
		);
		if (end >= 0) {
			if (span) span.end = end;
			return rule.lookupRecords;
		}
	}
	return null;
}

/** Match Context Format 3 - coverage-based */
function matchContextFormat3(
	font: Font,
	buffer: GlyphBuffer,
	startIndex: number,
	subtable: ContextSubstFormat3 | ContextPosFormat3,
	lookupFlag: number,
	span?: InputSpan,
): boolean {
	const end = coverageInputEnd(
		font,
		buffer,
		startIndex,
		subtable.coverages,
		lookupFlag,
		span,
	);
	if (span) span.end = end;
	return end !== 0;
}

// Both context types match a sequence of coverage tables. The first
// glyph was already filtered by the caller and must match explicitly.
function coverageInputEnd(
	font: Font,
	buffer: GlyphBuffer,
	start: number,
	coverages: Coverage[],
	lookupFlag: number,
	span?: InputSpan,
): number {
	const infos = buffer.infos;
	const first = infos[start];
	if (!first || !coverages[0]?.covers(first.glyphId)) return 0;
	span?.skipped?.clear();
	let pos = start + 1;
	for (let c = 1; c < coverages.length; pos++) {
		if (pos >= infos.length) return 0;
		if (buffer.isDeleted(pos)) continue;
		const id = infos[pos]!.glyphId;
		if (lookupFlag && shouldSkipGlyph(font, infos[pos]!, lookupFlag, buffer))
			continue;
		if (!coverages[c]!.covers(id)) {
			if (skipInputControl(font, infos, pos, span)) continue;
			return 0;
		}
		if (
			span?.inputMask &&
			!featureMatches(font, infos[pos]!, span.inputMask, span.fractions)
		)
			return 0;
		if (!sameInputComponent(font, buffer, start, pos, lookupFlag)) return 0;
		c++;
	}
	return pos;
}

/** Match Chaining Context Format 1 - glyph-based rules */
function matchChainingFormat1(
	font: Font,
	buffer: GlyphBuffer,
	startIndex: number,
	subtable: ChainingContextFormat1,
	lookupFlag: number,
	skipZwnj = true,
	span?: InputSpan,
): SequenceLookupRecord[] | null {
	const firstGlyph = buffer.infos[startIndex]?.glyphId;
	const coverageIndex = subtable.coverage.get(firstGlyph);
	if (coverageIndex === null) return null;

	const sets = subtable[chainingRows];
	const chainRuleSet = sets
		? (sets.rows[coverageIndex] ?? sets.read(coverageIndex))
		: subtable.chainRuleSets[coverageIndex];
	if (!chainRuleSet) return null;

	for (let r = 0; r < chainRuleSet.length; r++) {
		const rule = chainRuleSet[r]!;
		// Check backtrack (reversed order, before startIndex)
		if (
			!matchGlyphSequenceBackward(
				font,
				buffer,
				startIndex - 1,
				rule.backtrackSequence,
				lookupFlag,
				skipZwnj,
			)
		) {
			continue;
		}

		const inputEnd = glyphSequenceEnd(
			font,
			buffer,
			startIndex + 1,
			rule.inputSequence,
			lookupFlag,
			false,
			false,
			span,
		);
		if (inputEnd < 0) continue;

		// Check lookahead
		if (
			!matchGlyphSequence(
				font,
				buffer,
				inputEnd,
				rule.lookaheadSequence,
				lookupFlag,
				true,
				skipZwnj,
			)
		) {
			continue;
		}

		if (span) span.end = inputEnd;
		return rule.lookupRecords;
	}
	return null;
}

/** Match Chaining Context Format 2 - class-based rules */
function matchChainingFormat2(
	font: Font,
	buffer: GlyphBuffer,
	startIndex: number,
	subtable: ChainingContextFormat2,
	lookupFlag: number,
	skipZwnj = true,
	span?: InputSpan,
): SequenceLookupRecord[] | null {
	const firstGlyph = buffer.infos[startIndex]?.glyphId;
	const coverageIndex = subtable.coverage.get(firstGlyph);
	if (coverageIndex === null) return null;

	const firstClass = subtable.inputClassDef.get(firstGlyph);
	const sets = subtable[chainingRows];
	const existing = sets
		? sets.rows[firstClass]
		: subtable.chainClassRuleSets[firstClass];
	if (existing === null || (!existing && !sets)) return null;

	// Every rule starts at the same preceding glyph after lookup filtering.
	// A joiner may match explicitly or be skipped depending on the requested
	// class, so leave that decision to the individual rule.
	const infos = buffer.infos;
	let back = startIndex - 1;
	while (
		back >= 0 &&
		(buffer.isDeleted(back) ||
			shouldSkipGlyph(font, infos[back]!, lookupFlag, buffer))
	)
		back--;
	const previous = back >= 0 ? infos[back] : undefined;
	const backClass =
		previous && !isImplicitControl(font, infos, back, true, skipZwnj)
			? subtable.backtrackClassDef.get(previous.glyphId)
			: undefined;
	// A null class means no preceding glyph. An undefined class (joiner)
	// requires the normal per-rule check.
	const chainClassRuleSet =
		existing ?? sets?.read(firstClass, previous ? backClass : null);
	if (!chainClassRuleSet) return null;

	for (let r = 0; r < chainClassRuleSet.length; r++) {
		const rule = chainClassRuleSet[r]!;
		const classes = rule.backtrackClasses;
		if (classes.length) {
			if (!previous || (backClass !== undefined && classes[0] !== backClass))
				continue;
			const matched = backClass === undefined ? 0 : 1;
			if (
				classes.length > matched &&
				!matchClassSequenceBackward(
					font,
					buffer,
					back - matched,
					classes,
					subtable.backtrackClassDef,
					lookupFlag,
					matched,
					skipZwnj,
				)
			)
				continue;
		}

		// Reuse the end of the matched input. Ignored glyphs can make it
		// longer than the number of classes in the rule.
		const inputEnd = classSequenceEnd(
			font,
			buffer,
			startIndex + 1,
			rule.inputClasses,
			subtable.inputClassDef,
			lookupFlag,
			false,
			false,
			span,
		);
		if (inputEnd < 0) continue;
		// Check lookahead classes
		if (
			!matchClassSequence(
				font,
				buffer,
				inputEnd,
				rule.lookaheadClasses,
				subtable.lookaheadClassDef,
				lookupFlag,
				true,
				skipZwnj,
			)
		) {
			continue;
		}

		if (span) span.end = inputEnd;
		return rule.lookupRecords;
	}
	return null;
}

function matchChainingFormat3(
	...args: Parameters<typeof chainingInputEnd>
): boolean {
	return chainingInputEnd(...args) !== 0;
}

/** Return the exclusive input end on a match, or zero. Lookahead is not consumed. */
function chainingInputEnd(
	font: Font,
	buffer: GlyphBuffer,
	startIndex: number,
	subtable: ChainingContextFormat3,
	lookupFlag: number,
	skipZwnj = true,
	span?: InputSpan,
): number {
	const inputPos = coverageInputEnd(
		font,
		buffer,
		startIndex,
		subtable.inputCoverages,
		lookupFlag,
		span,
	);
	if (!inputPos) return 0;
	return matchContextSides(
		font,
		buffer,
		startIndex,
		inputPos,
		subtable,
		lookupFlag,
		skipZwnj,
	)
		? inputPos
		: 0;
}

function matchContextSides(
	font: Font,
	buffer: GlyphBuffer,
	startIndex: number,
	inputPos: number,
	subtable: Pick<
		ChainingContextFormat3,
		"backtrackCoverages" | "lookaheadCoverages"
	>,
	lookupFlag: number,
	skipZwnj: boolean,
): boolean {
	const infos = buffer.infos;
	// The same skip rules apply on either side of the matched input.
	// Check coverage before skipping a joiner so explicit matches win.
	for (let step = -1; step <= 1; step += 2) {
		const coverages =
			step < 0 ? subtable.backtrackCoverages : subtable.lookaheadCoverages;
		let pos = step < 0 ? startIndex - 1 : inputPos;
		for (let i = 0; i < coverages.length; ) {
			if (pos < 0 || pos >= infos.length) return false;
			if (buffer.isDeleted(pos)) {
				pos += step;
				continue;
			}
			const info = infos[pos]!;
			pos += step;
			if (lookupFlag && shouldSkipGlyph(font, info, lookupFlag, buffer))
				continue;
			if (coverages[i]!.covers(info.glyphId)) i++;
			else if (!isImplicitControl(font, infos, pos - step, true, skipZwnj))
				return false;
		}
	}
	return true;
}

function applyNestedLookups(
	font: Font,
	buffer: GlyphBuffer,
	startIndex: number,
	lookupRecords: Array<{ sequenceIndex: number; lookupListIndex: number }>,
	plan: ShapePlan,
	added?: SubstitutionDigest,
	parentProps = 0,
	featureMask = 0,
	inputEnd = buffer.length,
	depth = 0,
	span?: InputSpan,
): void {
	const nested = plan[nestedLookups];
	// Only bypass the public map while the plan still exposes its lazy getter.
	const indexed =
		nested?.gsub &&
		Object.getOwnPropertyDescriptor(plan, "gsubLookupMap")?.get ===
			nested.gsubMapGetter
			? layoutLookups(nested.gsub)
			: null;
	const initialLength = buffer.length;
	// A nested substitution can change glyph classes. For multiple actions
	// retain the parent's original exclusions before editing any inputs.
	let skipped = span?.skipped;
	if (parentProps && lookupRecords.length > 1) {
		const gdef = filteringGdef(font, parentProps);
		if (gdef) {
			for (let i = startIndex + 1; i < inputEnd; i++) {
				const info = buffer.infos[i]!;
				if (skipClass(gdef, info, parentProps, buffer)) {
					skipped ??= new Set();
					skipped.add(info);
				}
			}
		}
		parentProps = 0;
	}
	for (const record of lookupRecords) {
		const end = inputEnd + (buffer.length - initialLength);
		if (record.sequenceIndex < 0 || record.sequenceIndex >= end - startIndex)
			continue;
		const lookup = indexed
			? indexed.get(record.lookupListIndex)
			: plan.gsubLookupMap.get(record.lookupListIndex)?.lookup;
		// A preceding record can delete even the first matched glyph.
		// Count only surviving inputs until the end of this match.
		let pos = startIndex;
		let remaining = record.sequenceIndex;
		while (pos < end) {
			if (
				!buffer.isDeleted(pos) &&
				!skipped?.has(buffer.infos[pos]!) &&
				(pos === startIndex ||
					!parentProps ||
					!shouldSkipGlyph(font, buffer.infos[pos]!, parentProps, buffer))
			) {
				if (remaining === 0) break;
				remaining--;
			}
			pos++;
		}
		if (pos >= end) continue;
		const info = buffer.infos[pos];
		if (
			!info ||
			!lookup ||
			shouldSkipGlyph(font, info, lookupProps(lookup), buffer)
		)
			continue;
		if (lookup.type === GsubLookupType.Single) {
			const replacement = applySingleSubst(lookup, info.glyphId);
			if (replacement !== null) {
				substituteGlyph(info, replacement, added);
			}
		} else if (lookup.type === GsubLookupType.Multiple) {
			applyMultipleSubstLookup(font, buffer, lookup, added, 0, pos);
		} else if (lookup.type === GsubLookupType.Alternate) {
			applyAlternateSubstLookup(font, buffer, lookup, added, 0, pos);
		} else if (lookup.type === GsubLookupType.Context) {
			applyContextSubstLookup(
				font,
				buffer,
				lookup,
				plan,
				added,
				0,
				pos,
				depth + 1,
				span?.skipZwj,
			);
		} else if (lookup.type === GsubLookupType.ChainingContext) {
			applyChainingContextSubstLookup(
				font,
				buffer,
				lookup,
				plan,
				added,
				0,
				span?.skipZwj,
				pos,
				depth + 1,
			);
		} else if (lookup.type === GsubLookupType.Ligature) {
			applyLigatureSubstLookup(
				font,
				buffer,
				lookup,
				added,
				featureMask,
				pos,
				span?.skipZwj,
				getShapingScriptTag(plan.script) === devaTag,
			);
		}
	}
}

// A control can match explicitly. Otherwise skip it according to the
// feature's joiner policy. Keep Mongolian selectors and emoji tags explicit.
function isImplicitControl(
	font: Font,
	infos: GlyphInfo[],
	index: number,
	skipZwj: boolean,
	skipZwnj = false,
): boolean {
	const info = infos[index]!;
	const cp = info.codepoint;
	if (cp < 0xad || (cp === 0x200d && !skipZwj) || (cp === 0x200c && !skipZwnj))
		return false;
	if (
		(cp >= 0x180b && cp <= 0x180f && cp !== 0x180e) ||
		(cp >= 0xe0020 && cp <= 0xe007f)
	)
		return false;
	if (cp === 0x34f) {
		// Preserve a combining grapheme joiner that prevented reordering.
		const next = getCombiningClass(infos[index + 1]?.codepoint ?? 0);
		if (next && getCombiningClass(infos[index - 1]?.codepoint ?? 0) > next)
			return false;
	}
	return isHiddenControl(font, info);
}

// GPOS application

function initializePositions(
	face: Face,
	buffer: GlyphBuffer,
	digest: SetDigest | undefined,
	reuse: boolean,
	checkMarks: boolean,
): PositionFlags {
	const infos = buffer.infos;
	const len = infos.length;
	// Fresh buffers only need positions for glyphs that survived substitution.
	if (!reuse) buffer.positions = new Array<GlyphPosition>(len);
	const positions = buffer.positions;
	const font = face.font;
	if (!len) {
		// Preserve required-table validation even if substitutions removed every glyph.
		void font.hmtx;
		return PositionFlags.None;
	}
	const variable = face.normalizedCoords.length > 0;
	// Variable faces, custom widths and an exposed hmtx must use live metrics.
	const packed =
		!variable && font.advanceWidth === defaultAdvanceWidth
			? font[packedMetrics]
			: null;
	const data = packed?.data;
	const last = packed ? packed.count - 1 : 0;
	let flags = PositionFlags.None;
	for (let i = 0; i < len; i++) {
		const info = infos[i]!;
		const cp = info.codepoint;
		const id = info.glyphId;
		let width =
			data && id >= 0 && Number.isInteger(id)
				? packedWidth(data, last, id)
				: variable
					? face.advanceWidth(id)
					: (font.advanceWidth(id) ?? 0);
		if (checkMarks && !(flags & PositionFlags.HasFallbackMarks))
			flags |= fallbackMarkBit(cp);
		if (cp >= 0xad) {
			if (isIgnorable(cp)) {
				flags |= PositionFlags.HasIgnorables;
				// Preserve visible AAT replacements for layout after shaping.
				if (!substitutedControls.has(info) && id !== font.glyphId(cp))
					substitutedControls.add(info);
			} else if (cp === 0x3000 && !info.glyphId) {
				const space = font.glyphId(0x20);
				if (space) {
					info.glyphId = space;
					digest?.add(space);
					width = font.unitsPerEm;
				}
			}
		}
		if (reuse) positions[i]!.xAdvance = width;
		else
			positions[i] = { xAdvance: width, yAdvance: 0, xOffset: 0, yOffset: 0 };
	}
	return flags;
}

// Use the current GDEF index directly. Caching a second copy on the font
// would hide replacements and edits to the class array.
type GlyphClasses = ClassDef | Map<GlyphId, number> | undefined;

// Without a GlyphClassDef, classify each occurrence separately. A font can
// map a nonspacing mark and a base character to the same glyph. Keep hidden
// controls eligible for explicit matches, including Mongolian selectors.
function implicitClass(info: GlyphInfo, buffer?: GlyphBuffer) {
	if (buffer?.ligatureComponents?.get(info) === independentLigature)
		return GlyphClass.Ligature;
	return isNonspacingMark(info.codepoint) ? GlyphClass.Mark : GlyphClass.Base;
}

function classOf(
	font: Font,
	info: GlyphInfo,
	classes: GlyphClasses,
	buffer: GlyphBuffer,
) {
	const cls = classes?.get(info.glyphId);
	if (cls !== undefined && classes !== EMPTY_CLASS_DEF) return cls;
	const table = font.gdef?.glyphClassDef;
	return table && table !== EMPTY_CLASS_DEF
		? table.get(info.glyphId)
		: implicitClass(info, buffer);
}

// A later lookup may move the parent or change its advance. A positive
// link encodes a mark's parent index plus one. Cursive links are negative.
interface PositionAttachments {
	indices: number[];
	parents?: Int32Array;
	manualBases?: Int32Array;
	marksStartAtZero?: boolean;
}

function isVertical(direction: Direction): boolean {
	return direction === Direction.TTB || direction === Direction.BTT;
}

function applyGpos(
	font: Font,
	buffer: GlyphBuffer,
	plan: ShapePlan,
	script: string,
	hasIgnorables = false,
	substitutions?: SetDigest,
	markDelta?: VariationDelta,
	preserve = false,
	marksStartAtZero = false,
	fractions?: Map<GlyphInfo, number>,
): void {
	// Index preceding bases while building the lookup digest. Before the
	// first mark or control, each glyph's predecessor is the previous base.
	const infos = buffer.infos;
	const len = infos.length;
	// GSUB adds every replacement, including nested and multiple substitutions.
	// A removed glyph can only cause an extra check. AAT and runs without
	// GSUB build their own filter from the final IDs.
	const bufferDigest = substitutions ?? SetDigest.forBuffer(len);
	const table = font.gdef?.glyphClassDef;
	const glyphClasses = table === EMPTY_CLASS_DEF ? undefined : table;
	const classes = classIndex(glyphClasses, len),
		firstClass = classes ? glyphClasses![classStart] : 0;
	let baseIndexArray = _emptyBaseIndex;
	let manualBases: Int32Array | undefined;
	let lastJoiner = -1;
	const familyTag = getShapingScriptTag(plan.script);
	const zeroMarks = familyTag === myanmarTag;
	const vertical = isVertical(buffer.direction);
	const keepHeights = keepMarkHeights.has(familyTag);
	const zeroHeights = vertical && !keepHeights;
	// USE and Myanmar zero marks before positioning. Hangul, Khmer and
	// Indic scripts can have spacing signs that keep their own advances.
	const zeroAfterPositioning =
		!keepHeights && script !== "hang" && !usesUSE(script);
	let lastBase = -1,
		firstZeroAdvance = len;
	let attachments: PositionAttachments | undefined;
	for (let i = 0; i < len; i++) {
		const id = infos[i]!.glyphId;
		if (!substitutions) bufferDigest.add(id);
		const cls = classes
			? (classes[id - firstClass] ?? 0)
			: (glyphClasses?.get(id) ?? implicitClass(infos[i]!, buffer));
		const hidden = hasIgnorables && isHiddenControl(font, infos[i]!);
		if (!attachments && (cls === GlyphClass.Mark || hidden)) {
			baseIndexArray = new Int32Array(len);
			for (let j = 0; j < i; j++) baseIndexArray[j] = j - 1;
			attachments = { indices: [], marksStartAtZero };
		}
		if (hidden) {
			if (!preserve) {
				if (firstZeroAdvance === len) firstZeroAdvance = i;
			} else if (zeroHeights && cls === GlyphClass.Mark)
				buffer.positions[i]!.yAdvance = 0;
			baseIndexArray[i] = -1;
			if (infos[i]!.codepoint === 0x200d && cls !== GlyphClass.Mark)
				lastJoiner = i;
			continue;
		}
		// GPOS mark coverage may include a spacing glyph classified as a
		// base by GDEF. Record its parent before it becomes the next base.
		if (attachments) {
			baseIndexArray[i] = lastBase;
			if (lastJoiner > lastBase) manualBases ??= baseIndexArray.slice();
			if (manualBases) manualBases[i] = lastJoiner > lastBase ? -1 : lastBase;
			if (i > lastBase + 1) attachments.indices.push(i);
		}
		if (cls === GlyphClass.Mark) {
			if (zeroAfterPositioning && !isHangulTone(infos[i]!.codepoint)) {
				if (firstZeroAdvance === len) firstZeroAdvance = i;
				continue;
			}
			if (zeroHeights && !isHangulTone(infos[i]!.codepoint))
				buffer.positions[i]!.yAdvance = 0;
			if (buffer.positions[i]!.xAdvance) {
				if (
					!glyphClasses ||
					zeroMarks ||
					// Subscript consonants can have their own width even
					// though they inherited the source virama's code point.
					(getCombiningClass(infos[i]!.codepoint) &&
						!isHangulTone(infos[i]!.codepoint) &&
						!(
							isIndic(infos[i]!.codepoint) &&
							buffer.ligatureComponents?.get(infos[i]!) === independentLigature
						))
				)
					buffer.positions[i]!.xAdvance = 0;
			}
		} else lastBase = i;
	}
	if (attachments && manualBases) attachments.manualBases = manualBases;
	const lookups = plan.gposLookups;
	for (let i = 0; i < lookups.length; i++) {
		const entry = lookups[i]!;
		const mask = (entry.featureMask ?? 0) & FractionMask.All;
		if (mask && !fractions) continue;
		if (
			!attachments?.indices.length &&
			entry.lookup.type === GposLookupType.MarkToMark
		)
			continue;
		// Skip entire lookup if no glyph in buffer could match
		if (!bufferDigest.mayIntersect(entry.lookup.digest)) continue;
		// Short runs only have the coarse buffer filter. Check actual IDs
		// before decoding the positioning rules. A final glyph cannot start a pair.
		if (
			len <= 8 &&
			entry.lookup.type === GposLookupType.Pair &&
			entry.lookup.digest.glyphSlots
		) {
			const slots = entry.lookup.digest.glyphSlots;
			const stop = len - 1;
			let n = 0;
			while (n < stop && !mayHaveGlyph(slots, infos[n]!.glyphId)) n++;
			if (n >= stop) continue;
		}
		if (entry.lookup.type === GposLookupType.Context) {
			const required = entry.lookup[lastInput];
			if (required && !bufferDigest.mayIntersect(required)) continue;
		}
		// With no GDEF marks or controls, the nearest base is simply i - 1.
		// A contextual lookup may reference an attachment lookup as well.
		if (!attachments && len > 1 && entry.lookup.type >= GposLookupType.Cursive)
			attachments = { indices: [] };

		applyGposLookup(
			font,
			buffer,
			entry.lookup,
			plan,
			glyphClasses,
			entry.joinerPolicy === JoinerPolicy.Block && manualBases
				? manualBases
				: baseIndexArray,
			!!attachments,
			-1,
			0,
			attachments,
			hasIgnorables,
			markDelta,
			mask ? { inputMask: mask, fractions: fractions! } : undefined,
		);
	}
	// Later lookups can change advances, even on hidden controls. Clear
	// them before measuring the final distance from a mark to its parent.
	for (let i = firstZeroAdvance; i < len; i++) {
		const info = infos[i]!;
		const pos = buffer.positions[i]!;
		if (hasIgnorables && isHiddenControl(font, info)) {
			if (preserve) continue;
			if (vertical) pos.yOffset = 0;
			else pos.xOffset = 0;
		} else if (
			!zeroAfterPositioning ||
			(!pos.xAdvance && !pos.yAdvance) ||
			classOf(font, info, glyphClasses, buffer) !== GlyphClass.Mark ||
			isHangulTone(info.codepoint)
		)
			continue;
		pos.xAdvance = 0;
		pos.yAdvance = 0;
	}
	const parents = attachments?.parents;
	if (parents) resolvePositionAttachments(buffer, parents, baseIndexArray);
}

// Empty placeholder for non-mark text to avoid allocation
const _emptyBaseIndex = new Int32Array(0);

interface PositionScope {
	inputMask: number;
	fractions: Map<GlyphInfo, number>;
}

function matchesPositionScope(info: GlyphInfo, scope: PositionScope): boolean {
	return !!((scope.fractions.get(info) ?? 0) & scope.inputMask);
}

function applyGposLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: AnyGposLookup,
	plan: ShapePlan,
	glyphClasses: GlyphClasses,
	baseIndexArray: Int16Array | Int32Array,
	hasMarks: boolean,
	target = -1,
	depth = 0,
	attachments?: PositionAttachments,
	hasIgnorables = true,
	markDelta?: VariationDelta,
	scope?: PositionScope,
): void {
	// Nested contextual rules may reference themselves.
	if (depth > 8) return;
	switch (lookup.type) {
		case GposLookupType.Single:
			applySinglePosLookup(
				font,
				buffer,
				lookup,
				hasMarks,
				target,
				plan[nestedLookups]?.delta,
				scope,
			);
			break;
		case GposLookupType.Pair:
			applyPairPosLookup(
				font,
				buffer,
				lookup,
				hasMarks,
				target,
				hasIgnorables,
				plan[nestedLookups]?.delta,
				scope,
			);
			break;
		case GposLookupType.Cursive:
			applyCursivePosLookup(
				font,
				buffer,
				lookup,
				hasMarks,
				target,
				plan[nestedLookups]?.delta,
				attachments,
				scope,
			);
			break;
		case GposLookupType.MarkToBase:
			// Skip mark-to-base if no marks in buffer - O(1) check saves full buffer scan
			if (!hasMarks) break;
			applyMarkBasePosLookup(
				font,
				buffer,
				lookup,
				baseIndexArray,
				plan.direction,
				target,
				attachments,
				markDelta,
				scope,
			);
			break;
		case GposLookupType.MarkToLigature:
			// Skip mark-to-ligature if no marks in buffer
			if (!hasMarks) break;
			applyMarkLigaturePosLookup(
				font,
				buffer,
				lookup,
				glyphClasses,
				baseIndexArray,
				target,
				plan.direction,
				attachments,
				markDelta,
				scope,
			);
			break;
		case GposLookupType.MarkToMark:
			// Skip mark-to-mark if no marks in buffer
			if (!hasMarks) break;
			applyMarkMarkPosLookup(
				font,
				buffer,
				lookup,
				glyphClasses,
				target,
				attachments,
				markDelta,
				attachments?.manualBases === baseIndexArray,
				scope,
			);
			break;
		case GposLookupType.Context:
			applyContextPosLookup(
				font,
				buffer,
				lookup as ContextPosLookup,
				plan,
				glyphClasses,
				baseIndexArray,
				hasMarks,
				target,
				depth,
				attachments,
				markDelta,
				scope,
			);
			break;
		case GposLookupType.ChainingContext:
			applyChainingContextPosLookup(
				font,
				buffer,
				lookup as ChainingContextPosLookup,
				plan,
				glyphClasses,
				baseIndexArray,
				hasMarks,
				target,
				depth,
				attachments,
				markDelta,
				scope,
			);
			break;
		// Extension (type 9) is unwrapped during parsing - no runtime case needed
	}
}

// With no marks, a lookup can still exclude base glyphs and ligatures.
function needsPositionFilter(flag: number, hasMarks: boolean): boolean {
	return (
		flag !== 0 &&
		(hasMarks ||
			!!(flag & (LookupFlag.IgnoreBaseGlyphs | LookupFlag.IgnoreLigatures)))
	);
}

function applySinglePosLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: SinglePosLookup,
	hasMarks: boolean,
	target = -1,
	delta?: VariationDelta,
	scope?: PositionScope,
): void {
	const vertical = isVertical(buffer.direction);
	const infos = buffer.infos;
	const positions = buffer.positions;
	const len = target < 0 ? infos.length : target + 1;
	const digest = lookup.digest;
	const subtables = lookup.subtables;

	// The parent lookup already checked a nested target.
	const needsSkip = target < 0 && needsPositionFilter(lookup.flag, hasMarks);

	// Optimized fast path: single subtable format 1 (common case)
	if (subtables.length === 1 && !needsSkip && !delta && !scope) {
		const subtable = subtables[0]!;
		if (subtable.format === 1 && subtable.value) {
			const value = subtable.value;
			const hasX = value.xPlacement !== undefined && value.xPlacement !== 0;
			const hasY = value.yPlacement !== undefined && value.yPlacement !== 0;
			const hasXAdv =
				!vertical && value.xAdvance !== undefined && value.xAdvance !== 0;
			const hasYAdv =
				vertical && value.yAdvance !== undefined && value.yAdvance !== 0;

			// Skip entirely if all values are zero
			if (!hasX && !hasY && !hasXAdv && !hasYAdv) return;

			for (let i = target < 0 ? 0 : target; i < len; i++) {
				const info = infos[i]!;
				// Fast digest check before expensive Coverage lookup
				if (!digest.mayHave(info.glyphId)) continue;
				if (subtable.coverage.get(info.glyphId) === null) continue;
				const pos = positions[i]!;
				if (hasX) pos.xOffset += value.xPlacement!;
				if (hasY) pos.yOffset += value.yPlacement!;
				if (hasXAdv) pos.xAdvance += value.xAdvance!;
				if (hasYAdv) pos.yAdvance += value.yAdvance!;
			}
			return;
		}
	}

	// Helper to apply single positioning at index i
	const applySingle = (i: number) => {
		const info = infos[i]!;
		if (scope && !matchesPositionScope(info, scope)) return;
		// Fast digest check before expensive Coverage lookup
		if (!digest.mayHave(info.glyphId)) return;
		const pos = positions[i];
		if (!pos) return;

		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			const coverageIndex = subtable.coverage.get(info.glyphId);
			if (coverageIndex === null) continue;

			const value =
				subtable.format === 1
					? subtable.value
					: subtable.values?.[coverageIndex];
			if (value) adjustPosition(pos, value, delta, vertical);
			break;
		}
	};

	if (!needsSkip) {
		for (let i = target < 0 ? 0 : target; i < len; i++) {
			applySingle(i);
		}
		return;
	}

	// WITH SKIP: Need to check each glyph
	const skip = precomputeSkipMarkers(font, buffer, lookupProps(lookup));
	for (let i = target < 0 ? 0 : target; i < len; i++) {
		if (skip[i]) continue;
		applySingle(i);
	}
}

// Resolve the class indices and input filter once for the entire run.
function applyClassKerning(
	buffer: GlyphBuffer,
	digest: SetDigest,
	table: PairPosFormat2,
	matrix: Int16Array,
	exceptions?: PairPosFormat1,
) {
	const { infos, positions } = buffer;
	const len = infos.length;
	const { coverage, classDef1, classDef2, class1Count, class2Count } = table;
	const rows = classIndex(classDef1, len),
		columns = classIndex(classDef2, len),
		firstRow = rows ? classDef1[classStart] : 0,
		firstColumn = columns ? classDef2[classStart] : 0;
	const slots = digest.mayHave === defaultMayHave ? digest.glyphSlots : null;
	for (let i = 0; i < len - 1; i++) {
		const gid1 = infos[i]!.glyphId;
		if (!(slots ? mayHaveGlyph(slots, gid1) : digest.mayHave(gid1))) continue;
		const gid2 = infos[i + 1]!.glyphId;
		if (exceptions) {
			const index = exceptions.coverage.get(gid1);
			if (index !== null) {
				const match = explicitPair(exceptions, index, gid2);
				if (match !== undefined) {
					const delta =
						typeof match === "number" ? match : match.value1.xAdvance;
					if (delta) positions[i]!.xAdvance += delta;
					continue;
				}
			}
		}
		if (coverage.get(gid1) === null) continue;
		const row = rows ? (rows[gid1 - firstRow] ?? 0) : classDef1.get(gid1);
		const col = columns
			? (columns[gid2 - firstColumn] ?? 0)
			: classDef2.get(gid2);
		if (row >= class1Count || col >= class2Count) continue;
		const delta = matrix[row * class2Count + col];
		if (delta) positions[i]!.xAdvance += delta;
	}
}

function applyPairPosLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: PairPosLookup,
	hasMarks: boolean,
	target = -1,
	hasIgnorables = true,
	delta?: VariationDelta,
	scope?: PositionScope,
): void {
	const vertical = isVertical(buffer.direction);
	const infos = buffer.infos;
	const positions = buffer.positions;
	const len = infos.length;
	const digest = lookup.digest;
	const subtables = lookup.subtables;
	const subtableCount = subtables.length;

	if (target >= 0) {
		let j = target + 1;
		while (
			j < len &&
			(isHiddenControl(font, infos[j]!) ||
				shouldSkipGlyph(font, infos[j]!, lookupProps(lookup), buffer))
		)
			j++;
		if (j < len)
			applyPairSubtables(
				subtables,
				infos[target]!.glyphId,
				infos[j]!.glyphId,
				positions[target]!,
				positions[j]!,
				delta,
				vertical,
			);
		return;
	}

	// An invisible control does not interrupt a positioning pair.
	const needsSkip = needsPositionFilter(lookup.flag, hasMarks) || hasIgnorables;
	if (!needsSkip && !scope) {
		// A specific pair overrides the class matrix, even for a zero advance.
		const first = subtables[0];
		const second = subtables[1];
		if (
			!vertical &&
			first &&
			subtableCount <= 2 &&
			!(first.valueFormat1 & ~4) &&
			!first.valueFormat2
		) {
			if (first.format === 1) {
				if (subtableCount === 1) {
					const coverage = first.coverage;
					const slots =
						digest.mayHave === defaultMayHave ? digest.glyphSlots : null;
					for (let i = 0; i < len - 1; i++) {
						const gid1 = infos[i]!.glyphId;
						if (!(slots ? mayHaveGlyph(slots, gid1) : digest.mayHave(gid1)))
							continue;
						const index = coverage.get(gid1);
						if (index === null) continue;
						const match = explicitPair(first, index, infos[i + 1]!.glyphId);
						const delta =
							typeof match === "number" ? match : match?.value1.xAdvance;
						if (delta) positions[i]!.xAdvance += delta;
					}
					return;
				}
				if (
					second?.format === 2 &&
					!(second.valueFormat1 & ~4) &&
					!second.valueFormat2 &&
					second[classAdvances]
				) {
					applyClassKerning(
						buffer,
						digest,
						second,
						second[classAdvances],
						first,
					);
					return;
				}
			} else if (subtableCount === 1 && first[classAdvances]) {
				applyClassKerning(buffer, digest, first, first[classAdvances]);
				return;
			}
		}

		// Multiple subtables - use function call
		for (let i = 0; i < len - 1; i++) {
			const info1 = infos[i]!;
			if (!digest.mayHave(info1.glyphId)) continue;
			const info2 = infos[i + 1]!;
			const pos1 = positions[i]!;
			const pos2 = positions[i + 1]!;
			if (
				applyPairSubtables(
					subtables,
					info1.glyphId,
					info2.glyphId,
					pos1,
					pos2,
					delta,
					vertical,
				) === 2
			)
				i++;
		}
		return;
	}

	// A glyph needs filtering only if it can start a pair or finish one.
	// Skipped glyphs leave a pending pair open. An eligible glyph ends it
	// even if it cannot start another pair.
	const props = lookupProps(lookup);
	const gdef = filteringGdef(font, props);

	let left = -1;
	for (let right = 0; right < len; right++) {
		const info = infos[right]!;
		const startsPair = digest.mayHave(info.glyphId);
		if (left < 0 && !startsPair) continue;
		if (gdef && skipClass(gdef, info, props, buffer)) continue;
		if (hasIgnorables && isHiddenControl(font, info)) continue;
		if (scope && !matchesPositionScope(info, scope)) {
			left = -1;
			continue;
		}
		if (left >= 0) {
			const glyphId = infos[left]!.glyphId;
			if (
				applyPairSubtables(
					subtables,
					glyphId,
					info.glyphId,
					positions[left]!,
					positions[right]!,
					delta,
					vertical,
				) === 2
			) {
				left = -1;
				continue;
			}
		}
		left = startsPair ? right : -1;
	}
}

function applyCursivePosLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: CursivePosLookup,
	hasMarks: boolean,
	target = -1,
	delta?: VariationDelta,
	attachments?: PositionAttachments,
	scope?: PositionScope,
): void {
	const infos = buffer.infos;
	const positions = buffer.positions;
	const len = infos.length;
	const digest = lookup.digest;
	const vertical = isVertical(buffer.direction);
	const cross = vertical ? "xOffset" : "yOffset";
	const backwards = !!(lookup.flag & LookupFlag.RightToLeft);
	let parents = attachments?.parents;

	const subtables = lookup.subtables;
	// Helper to apply cursive positioning between glyphs at i and j
	const applyCursive = (i: number, j: number) => {
		const info1 = infos[i]!;
		const info2 = infos[j]!;
		if (
			scope &&
			(!matchesPositionScope(info1, scope) ||
				!matchesPositionScope(info2, scope))
		)
			return;
		// Fast digest check before expensive Coverage lookup
		if (!digest.mayHave(info1.glyphId) && !digest.mayHave(info2.glyphId))
			return;

		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			const exitIndex = subtable.coverage.get(info1.glyphId);
			const entryIndex = subtable.coverage.get(info2.glyphId);

			if (exitIndex === null || entryIndex === null) continue;

			const exitRecord = subtable.entryExitRecords[exitIndex];
			const entryRecord = subtable.entryExitRecords[entryIndex];

			if (!exitRecord?.exitAnchor || !entryRecord?.entryAnchor) continue;

			const exitAnchor = exitRecord.exitAnchor;
			const entryAnchor = entryRecord.entryAnchor;

			const first = positions[i]!;
			const second = positions[j]!;
			const exitX = anchorX(exitAnchor, delta);
			const entryX = anchorX(entryAnchor, delta);
			const exitY = anchorY(exitAnchor, delta);
			const entryY = anchorY(entryAnchor, delta);
			if (vertical) {
				// BTT runs are already reversed. Heights are positive until
				// the final conversion to the upward Y axis of the anchors.
				first.yAdvance = -(exitY + first.yOffset);
				second.yAdvance += entryY + second.yOffset;
				second.yOffset = -entryY;
			} else {
				const exit = exitX + first.xOffset;
				const entry = entryX + second.xOffset;
				if (buffer.direction === Direction.RTL) {
					first.xAdvance -= exit;
					first.xOffset -= exit;
					second.xAdvance = entry;
				} else {
					first.xAdvance = exit;
					second.xAdvance -= entry;
					second.xOffset -= entry;
				}
			}
			parents ??= new Int32Array(len);
			const rise = vertical ? exitX - entryX : exitY - entryY;
			const child = backwards ? i : j;
			const parent = backwards ? j : i;
			// Reverse the child's previous chain so that its old neighbors
			// stay connected to the new baseline end.
			let from = child;
			let to = -parents[from]! - 1;
			let relative = positions[from]![cross];
			let remaining = len;
			while (to >= 0 && to !== parent && to !== child && remaining-- > 0) {
				const next = -parents[to]! - 1;
				parents[to] = -(from + 1);
				const offset = positions[to]![cross];
				positions[to]![cross] = -relative;
				relative = offset;
				from = to;
				to = next;
			}
			parents[child] = -(parent + 1);
			positions[child]![cross] = backwards ? -rise : rise;
			if (Math.abs(parents[parent]!) === child + 1) {
				parents[parent] = 0;
				positions[parent]![cross] = 0;
			}

			break;
		}
	};

	// The target glyph supplies the entry anchor. Its predecessor supplies the exit.
	const props = lookupProps(lookup);
	const gdef = needsPositionFilter(lookup.flag, hasMarks)
		? filteringGdef(font, props)
		: null;
	const skipped = (i: number) => {
		const info = infos[i]!;
		return (
			(gdef && skipClass(gdef, info, props, buffer)) ||
			isHiddenControl(font, info)
		);
	};
	if (target >= 0) {
		let i = target - 1;
		while (i >= 0 && skipped(i)) i--;
		if (i >= 0) applyCursive(i, target);
	} else {
		let previous = -1;
		for (let i = 0; i < len; i++) {
			if (skipped(i)) continue;
			if (previous >= 0) applyCursive(previous, i);
			previous = i;
		}
	}
	if (attachments) attachments.parents = parents;
	else if (parents) resolvePositionAttachments(buffer, parents);
}

function resolvePositionAttachments(
	buffer: GlyphBuffer,
	parents: Int32Array,
	baseIndices = _emptyBaseIndex,
) {
	const len = parents.length;
	const vertical = isVertical(buffer.direction);
	const rtl = buffer.direction === Direction.RTL;
	const cross = vertical ? "xOffset" : "yOffset";
	const positions = buffer.positions;
	// Adjacent attachments cross only one advance and need no prefix sum.
	const advances = parents.some((parent, i) => parent > 0 && parent < i)
		? new Float64Array(len + 1)
		: undefined;
	if (advances) {
		const axis = vertical ? "yAdvance" : "xAdvance";
		for (let i = 0; i < len; i++)
			advances[i + 1] = advances[i]! + positions[i]![axis];
	}
	let marks: Map<GlyphInfo, GlyphInfo> | undefined;
	const resolve = (i: number, link: number) => {
		const parent = Math.abs(link) - 1;
		const pos = positions[i]!;
		const anchor = positions[parent]!;
		if (link < 0) {
			pos[cross] += anchor[cross];
			return;
		}
		if (!vertical) {
			marks ??= new Map();
			marks.set(buffer.infos[i]!, buffer.infos[parent]!);
		}
		// Base and ligature anchors already include the perpendicular offset.
		// A mark parent follows the nearest base and can still shift the stack.
		const direct = parent <= (baseIndices[i] ?? i - 1);
		if (!vertical || !direct) pos.xOffset += anchor.xOffset;
		if (vertical || !direct) pos.yOffset += anchor.yOffset;
		if (vertical)
			pos.yOffset += advances
				? advances[i]! - advances[parent]!
				: anchor.yAdvance;
		else if (advances)
			pos.xOffset += rtl
				? advances[i + 1]! - advances[parent + 1]!
				: advances[parent]! - advances[i]!;
		else pos.xOffset += rtl ? pos.xAdvance : -anchor.xAdvance;
	};
	if (!parents.some((parent) => parent < 0)) {
		// Mark parents always precede their children.
		for (let i = 0; i < len; i++) {
			const link = parents[i]!;
			if (link) resolve(i, link);
		}
	} else {
		// Cursive links can point either way and a mark lookup can complete a
		// cycle. Clear each link before following it, then resolve parents first.
		const path: number[] = [];
		const step = rtl ? -1 : 1;
		for (let i = rtl ? len - 1 : 0; i >= 0 && i < len; i += step) {
			let node = i;
			for (let link = parents[node]!; link; link = parents[node]!) {
				path.push(node, link);
				parents[node] = 0;
				node = Math.abs(link) - 1;
			}
			while (path.length) {
				const link = path.pop()!;
				resolve(path.pop()!, link);
			}
		}
	}
	if (marks) markAttachmentParents.set(buffer, marks);
}

// A direct mark captures the parent's perpendicular offset when it attaches.
function attachmentCrossOffset(
	buffer: GlyphBuffer,
	index: number,
	vertical: boolean,
	parents?: Int32Array,
): number {
	const cross = vertical ? "xOffset" : "yOffset";
	let offset = buffer.positions[index]![cross];
	if (!parents) return offset;
	let remaining = parents.length;
	for (
		let parent = -parents[index]! - 1;
		parent >= 0 && parent !== index && remaining-- > 0;
		parent = -parents[parent]! - 1
	)
		offset += buffer.positions[parent]![cross];
	return offset;
}

function applyMarkBasePosLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: MarkBasePosLookup,
	baseIndexArray: Int16Array | Int32Array,
	direction: "ltr" | "rtl",
	target = -1,
	attachments?: PositionAttachments,
	delta?: VariationDelta,
	scope?: PositionScope,
): void {
	const props = lookupProps(lookup);
	const gdef = filteringGdef(font, props);
	const digest = lookup.digest;
	const infos = buffer.infos;
	const positions = buffer.positions;
	let subtables: typeof lookup.subtables | undefined;

	const end = target < 0 ? infos.length : target + 1;
	for (let i = target < 0 ? 0 : target; i < end; i++) {
		const markInfo = infos[i];
		if (!markInfo || (scope && !matchesPositionScope(markInfo, scope)))
			continue;

		// Use pre-computed base index for O(1) lookup instead of O(n) backward scan
		const nearest = baseIndexArray[i] ?? i - 1;
		if (nearest < 0) continue;

		// Fast digest check before expensive glyph class lookup
		if (!digest.mayHave(markInfo.glyphId)) continue;

		if (gdef && skipClass(gdef, markInfo, props, buffer)) continue;

		const baseInfo = infos[nearest];
		if (!baseInfo) continue;

		subtables ??= lookup.subtables;
		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			const markCoverageIndex = subtable.markCoverage.get(markInfo.glyphId);
			if (markCoverageIndex === null) continue;
			let baseIndex = nearest;
			let baseCoverageIndex = subtable.baseCoverage.get(baseInfo.glyphId);
			// A split base may have an anchor only on an earlier piece.
			// Stop at a covered piece, a mark, or a break in the sequence.
			while (
				baseCoverageIndex === null &&
				baseIndex > 0 &&
				previousComponent.get(infos[baseIndex]!) === infos[baseIndex - 1] &&
				classOf(font, infos[baseIndex - 1]!, undefined, buffer) !==
					GlyphClass.Mark
			) {
				baseIndex--;
				baseCoverageIndex = subtable.baseCoverage.get(
					infos[baseIndex]!.glyphId,
				);
			}

			if (baseCoverageIndex === null) continue;

			const markRecord = getMarkRecord(subtable.markArray, markCoverageIndex);
			const matrix = subtable[attachmentRows];
			const baseRecord = matrix
				? (matrix.rows[baseCoverageIndex] ?? matrix.read(baseCoverageIndex))
				: subtable.baseArray[baseCoverageIndex];

			if (!markRecord || !baseRecord) continue;

			const baseAnchor = baseRecord.baseAnchors[markRecord.markClass];
			if (!baseAnchor) continue;

			const markAnchor = markRecord.markAnchor;

			// Position mark relative to base
			const markPos = positions[i];
			const basePos = positions[baseIndex];
			if (!markPos || !basePos) continue;

			const vertical = !!attachments && isVertical(buffer.direction);
			const cross = vertical ? "xOffset" : "yOffset";
			const crossOffset = attachmentCrossOffset(
				buffer,
				baseIndex,
				vertical,
				attachments?.parents,
			);
			markPos.xOffset = baseAnchor.xCoordinate - markAnchor.xCoordinate;
			markPos.yOffset = baseAnchor.yCoordinate - markAnchor.yCoordinate;
			if (delta) adjustMarkAnchor(markPos, baseAnchor, markAnchor, delta);
			markPos[cross] += crossOffset;
			if (attachments) {
				attachments.parents ??= new Int32Array(infos.length);
				attachments.parents[i] = baseIndex + 1;
			} else {
				markPos.xOffset +=
					basePos.xOffset - (direction === "ltr" ? basePos.xAdvance : 0);
			}
			// If the nominal width was cleared, keep any GPOS adjustment.
			if (
				!attachments?.marksStartAtZero &&
				markPos.xAdvance &&
				classOf(font, markInfo, undefined, buffer) === GlyphClass.Mark
			)
				markPos.xAdvance = 0;

			break;
		}
	}
}

function applyMarkLigaturePosLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: MarkLigaturePosLookup,
	glyphClasses: GlyphClasses,
	baseIndexArray: Int16Array | Int32Array,
	target = -1,
	direction: "ltr" | "rtl" = "ltr",
	attachments?: PositionAttachments,
	delta?: VariationDelta,
	scope?: PositionScope,
): void {
	const props = lookupProps(lookup);
	const gdef = filteringGdef(font, props);
	const digest = lookup.digest;
	const infos = buffer.infos;
	const positions = buffer.positions;
	let subtables: typeof lookup.subtables | undefined;

	const end = target < 0 ? infos.length : target + 1;
	for (let i = target < 0 ? 0 : target; i < end; i++) {
		const markInfo = infos[i];
		if (!markInfo || (scope && !matchesPositionScope(markInfo, scope)))
			continue;

		// Use pre-computed base index for O(1) lookup
		const ligIndex = baseIndexArray[i] ?? i - 1;
		if (ligIndex < 0) continue;

		// Fast digest check before expensive glyph class lookup
		if (!digest.mayHave(markInfo.glyphId)) continue;

		if (gdef && skipClass(gdef, markInfo, props, buffer)) continue;

		const ligInfo = infos[ligIndex];
		if (!ligInfo) continue;

		// The ligature coverage is authoritative. A partial GDEF may
		// omit the target or classify it as a base for lookup filtering.
		subtables ??= lookup.subtables;
		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			const markCoverageIndex = subtable.markCoverage.get(markInfo.glyphId);
			if (markCoverageIndex === null) continue;
			const ligCoverageIndex = subtable.ligatureCoverage.get(ligInfo.glyphId);

			if (ligCoverageIndex === null) continue;

			const markRecord = getMarkRecord(subtable.markArray, markCoverageIndex);
			const matrix = subtable[attachmentRows];
			const ligAttach = matrix
				? (matrix.rows[ligCoverageIndex] ?? matrix.read(ligCoverageIndex))
				: subtable.ligatureArray[ligCoverageIndex];

			if (!markRecord || !ligAttach) continue;

			// A nested ligature can represent more letters than there are
			// components in this lookup. Use its last component for the rest.
			const records = ligAttach.componentRecords;
			const index = buffer.ligatureComponents?.get(markInfo) ?? -1;
			const component = records.at(Math.min(index, records.length - 1));
			if (!component) continue;

			const ligAnchor = component.ligatureAnchors[markRecord.markClass];
			if (!ligAnchor) continue;

			const markAnchor = markRecord.markAnchor;
			const markPos = positions[i];
			const ligPos = positions[ligIndex];
			if (!markPos || !ligPos) continue;

			const vertical = !!attachments && isVertical(buffer.direction);
			const cross = vertical ? "xOffset" : "yOffset";
			const crossOffset = attachmentCrossOffset(
				buffer,
				ligIndex,
				vertical,
				attachments?.parents,
			);
			markPos.xOffset = ligAnchor.xCoordinate - markAnchor.xCoordinate;
			markPos.yOffset = ligAnchor.yCoordinate - markAnchor.yCoordinate;
			if (delta) adjustMarkAnchor(markPos, ligAnchor, markAnchor, delta);
			markPos[cross] += crossOffset;
			if (attachments) {
				attachments.parents ??= new Int32Array(infos.length);
				attachments.parents[i] = ligIndex + 1;
			} else {
				markPos.xOffset +=
					ligPos.xOffset - (direction === "ltr" ? ligPos.xAdvance : 0);
			}
			if (
				!attachments?.marksStartAtZero &&
				markPos.xAdvance &&
				classOf(font, markInfo, glyphClasses, buffer) === GlyphClass.Mark
			)
				markPos.xAdvance = 0;

			break;
		}
	}
}

function applyMarkMarkPosLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: MarkMarkPosLookup,
	glyphClasses: GlyphClasses,
	target = -1,
	attachments?: PositionAttachments,
	delta?: VariationDelta,
	blockJoiner = false,
	scope?: PositionScope,
): void {
	const props = lookupProps(lookup);
	const gdef = filteringGdef(font, props);
	const digest = lookup.digest;
	const infos = buffer.infos;
	const positions = buffer.positions;
	let subtables: typeof lookup.subtables | undefined;

	// Only adjacent visible marks can start a stack. The index was
	// built once while classifying glyphs, independently of lookup filters.
	const indices = target < 0 ? attachments?.indices : undefined;
	// Resolve a shared filter only after the first candidate passes the digest.
	let filter: Coverage | null | undefined =
		indices &&
		props & LookupFlag.UseMarkFilteringSet &&
		!(props & LookupFlag.IgnoreMarks)
			? undefined
			: null;
	const end = target < 0 ? (indices?.length ?? infos.length) : target + 1;
	for (let n = target < 0 ? 0 : target; n < end; n++) {
		const i = indices ? indices[n]! : n;
		const mark1Info = infos[i];
		if (!mark1Info || (scope && !matchesPositionScope(mark1Info, scope)))
			continue;

		// Fast digest check before expensive glyph class lookup
		if (!digest.mayHave(mark1Info.glyphId)) continue;

		if (filter === undefined)
			filter = gdef?.markGlyphSets?.[markSetCoverage]?.(props >>> 16) ?? null;
		if (
			filter &&
			classOf(font, mark1Info, glyphClasses, buffer) === GlyphClass.Mark
				? !filter.covers(mark1Info.glyphId)
				: gdef && skipClass(gdef, mark1Info, props, buffer)
		)
			continue;

		// Skip excluded marks and hidden controls. Each search stops at the
		// previous eligible mark or a non-mark, so skipped spans are disjoint.
		let mark2Index = i - 1;
		for (; mark2Index >= 0; mark2Index--) {
			const prev = infos[mark2Index];
			if (prev && isHiddenControl(font, prev)) {
				if (
					blockJoiner &&
					prev.codepoint === 0x200d &&
					classOf(font, prev, glyphClasses, buffer) !== GlyphClass.Mark
				) {
					mark2Index = -1;
					break;
				}
				continue;
			}
			if (
				!prev ||
				((!indices || mark2Index !== i - 1) &&
					classOf(font, prev, glyphClasses, buffer) !== GlyphClass.Mark)
			) {
				mark2Index = -1;
				break;
			}
			if (
				filter
					? filter.covers(prev.glyphId)
					: !gdef ||
						!skipMark(gdef, prev.glyphId, props & ~LookupFlag.IgnoreMarks)
			)
				break;
		}
		if (mark2Index < 0) continue;
		const mark2Info = infos[mark2Index];
		if (!mark2Info) continue;
		// Marks skipped inside a ligature belong to a specific component.
		// A following mark must not attach to one of those earlier components.
		const components = buffer.ligatureComponents;
		if (components) {
			const first = components.get(mark1Info);
			const second = components.get(mark2Info);
			if (
				first !== second &&
				first !== independentLigature &&
				second !== independentLigature
			)
				continue;
		}

		subtables ??= lookup.subtables;
		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			const mark1CoverageIndex = subtable.mark1Coverage.get(mark1Info.glyphId);
			if (mark1CoverageIndex === null) continue;
			const mark2CoverageIndex = subtable.mark2Coverage.get(mark2Info.glyphId);

			if (mark2CoverageIndex === null) continue;

			const mark1Record = getMarkRecord(
				subtable.mark1Array,
				mark1CoverageIndex,
			);
			const matrix = subtable[attachmentRows];
			const mark2Record = matrix
				? (matrix.rows[mark2CoverageIndex] ?? matrix.read(mark2CoverageIndex))
				: subtable.mark2Array[mark2CoverageIndex];

			if (!mark1Record || !mark2Record) continue;

			const mark2Anchor = mark2Record.mark2Anchors[mark1Record.markClass];
			if (!mark2Anchor) continue;

			const mark1Anchor = mark1Record.markAnchor;
			const mark1Pos = positions[i];
			const mark2Pos = positions[mark2Index];
			if (!mark1Pos || !mark2Pos) continue;

			mark1Pos.xOffset = mark2Anchor.xCoordinate - mark1Anchor.xCoordinate;
			mark1Pos.yOffset = mark2Anchor.yCoordinate - mark1Anchor.yCoordinate;
			if (delta) adjustMarkAnchor(mark1Pos, mark2Anchor, mark1Anchor, delta);
			if (attachments) {
				attachments.parents ??= new Int32Array(infos.length);
				attachments.parents[i] = mark2Index + 1;
			} else {
				mark1Pos.xOffset += mark2Pos.xOffset;
				mark1Pos.yOffset += mark2Pos.yOffset;
			}

			break;
		}
	}
}

// GPOS Context positioning

function applyContextPosLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: ContextPosLookup,
	plan: ShapePlan,
	glyphClasses: GlyphClasses,
	baseIndexArray: Int16Array | Int32Array,
	hasMarks: boolean,
	target = -1,
	depth = 0,
	attachments?: PositionAttachments,
	markDelta?: VariationDelta,
	scope?: PositionScope,
): void {
	const props = lookupProps(lookup);
	const infos = buffer.infos;
	const span: InputSpan = {
		end: 0,
		positioning: true,
		inputMask: scope?.inputMask,
		fractions: scope?.fractions,
	};

	const digest = lookup.digest;
	let subtables: typeof lookup.subtables | undefined;

	const end = target < 0 ? infos.length : target + 1;
	for (let i = target < 0 ? 0 : target; i < end; i++) {
		const info = infos[i];
		if (!info || (scope && !matchesPositionScope(info, scope))) continue;
		// Fast digest check before expensive Coverage lookup
		if (!digest.mayHave(info.glyphId)) continue;
		if (props && shouldSkipGlyph(font, info, props, buffer)) continue;

		subtables ??= lookup.subtables;
		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			let lookupRecords: PosLookupRecord[] | null = null;

			if (subtable.format === 1) {
				lookupRecords = matchContextFormat1(
					font,
					buffer,
					i,
					subtable,
					props,
					span,
				);
			} else if (subtable.format === 2) {
				lookupRecords = matchContextFormat2(
					font,
					buffer,
					i,
					subtable,
					props,
					span,
				);
			} else if (subtable.format === 3) {
				if (matchContextFormat3(font, buffer, i, subtable, props, span)) {
					lookupRecords = subtable.lookupRecords;
				}
			}

			if (lookupRecords) {
				applyNestedPosLookups(
					font,
					buffer,
					i,
					lookupRecords,
					plan,
					glyphClasses,
					baseIndexArray,
					hasMarks,
					props,
					depth,
					attachments,
					markDelta,
					span.end,
					span.skipped,
				);
				i = span.end - 1;
				break;
			}
		}
	}
}

function applyChainingContextPosLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: ChainingContextPosLookup,
	plan: ShapePlan,
	glyphClasses: GlyphClasses,
	baseIndexArray: Int16Array | Int32Array,
	hasMarks: boolean,
	target = -1,
	depth = 0,
	attachments?: PositionAttachments,
	markDelta?: VariationDelta,
	scope?: PositionScope,
): void {
	const props = lookupProps(lookup);
	const gdef = filteringGdef(font, props);
	const infos = buffer.infos;
	const span: InputSpan = {
		end: 0,
		positioning: true,
		inputMask: scope?.inputMask,
		fractions: scope?.fractions,
	};

	const { digest, subtables: all } = lookup;
	const indexMap = target < 0 ? candidates(lookup) : null;

	const end = target < 0 ? infos.length : target + 1;
	for (let i = target < 0 ? 0 : target; i < end; i++) {
		const info = infos[i];
		if (!info || (scope && !matchesPositionScope(info, scope))) continue;
		// Fast digest check before expensive Coverage lookup
		if (!digest.mayHave(info.glyphId)) continue;
		if (gdef && skipClass(gdef, info, props, buffer)) continue;

		const subtables = indexMap
			? applicable(indexMap, lookup, info.glyphId)
			: all;
		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			let lookupRecords: PosLookupRecord[] | null = null;

			if (subtable.format === 1) {
				lookupRecords = matchChainingFormat1(
					font,
					buffer,
					i,
					subtable,
					props,
					true,
					span,
				);
			} else if (subtable.format === 2) {
				lookupRecords = matchChainingFormat2(
					font,
					buffer,
					i,
					subtable,
					props,
					true,
					span,
				);
			} else if (subtable.format === 3) {
				span.end = chainingInputEnd(
					font,
					buffer,
					i,
					subtable,
					props,
					true,
					span,
				);
				if (!span.end) continue;
				lookupRecords = subtable.lookupRecords;
			}

			if (lookupRecords) {
				applyNestedPosLookups(
					font,
					buffer,
					i,
					lookupRecords,
					plan,
					glyphClasses,
					baseIndexArray,
					hasMarks,
					props,
					depth,
					attachments,
					markDelta,
					span.end,
					span.skipped,
				);
				i = span.end - 1;
				break;
			}
		}
	}
}

/** Apply nested positioning lookups at specific positions */
function applyNestedPosLookups(
	font: Font,
	buffer: GlyphBuffer,
	startIndex: number,
	lookupRecords: PosLookupRecord[],
	plan: ShapePlan,
	glyphClasses: GlyphClasses,
	baseIndexArray: Int16Array | Int32Array,
	hasMarks: boolean,
	parentFlag = 0,
	depth = 0,
	attachments?: PositionAttachments,
	markDelta?: VariationDelta,
	inputEnd = buffer.length,
	skipped?: Set<GlyphInfo>,
): void {
	// A sequence index counts matched input glyphs, excluding skipped marks.
	const nested = plan[nestedLookups];
	const indexed =
		nested?.gpos &&
		Object.getOwnPropertyDescriptor(plan, "gposLookupMap")?.get ===
			nested.gposMapGetter
			? layoutLookups(nested.gpos)
			: null;
	for (const record of lookupRecords) {
		if (
			record.sequenceIndex < 0 ||
			record.sequenceIndex >= inputEnd - startIndex
		)
			continue;
		const lookup = indexed
			? indexed.get(record.lookupListIndex)
			: plan.gposLookupMap.get(record.lookupListIndex)?.lookup;
		if (!lookup) continue;
		let pos = startIndex;
		for (let n = 0; n < record.sequenceIndex && pos < inputEnd; n++) {
			do {
				pos++;
			} while (
				pos < inputEnd &&
				(skipped?.has(buffer.infos[pos]!) ||
					shouldSkipGlyph(font, buffer.infos[pos]!, parentFlag, buffer))
			);
		}
		if (pos >= inputEnd) continue;
		const target = buffer.infos[pos];
		if (!target || shouldSkipGlyph(font, target, lookupProps(lookup), buffer))
			continue;
		applyGposLookup(
			font,
			buffer,
			lookup,
			plan,
			glyphClasses,
			baseIndexArray,
			hasMarks,
			pos,
			depth + 1,
			attachments,
			true,
			markDelta,
		);
	}
}

// Sequence matching helpers

/** Match a sequence of specific glyphs forward */
function matchGlyphSequence(
	...args: Parameters<typeof glyphSequenceEnd>
): boolean {
	return glyphSequenceEnd(...args) >= 0;
}

function glyphSequenceEnd(
	font: Font,
	buffer: GlyphBuffer,
	startPos: number,
	glyphs: GlyphId[],
	lookupFlag: number,
	context = false,
	skipZwnj = true,
	span?: InputSpan,
): number {
	span?.skipped?.clear();
	let pos = startPos;
	for (let g = 0; g < glyphs.length; g++) {
		const glyph = glyphs[g]!;
		while (
			pos < buffer.infos.length &&
			(buffer.isDeleted(pos) ||
				shouldSkipGlyph(font, buffer.infos[pos]!, lookupFlag, buffer) ||
				(glyph !== buffer.infos[pos]!.glyphId &&
					(context
						? isImplicitControl(font, buffer.infos, pos, true, skipZwnj)
						: skipInputControl(font, buffer.infos, pos, span))))
		) {
			pos++;
		}
		if (pos >= buffer.infos.length) return -1;
		const info = buffer.infos[pos]!;
		if (info.glyphId !== glyph) return -1;
		if (
			span?.inputMask &&
			!featureMatches(font, info, span.inputMask, span.fractions)
		)
			return -1;
		if (
			!context &&
			!sameInputComponent(font, buffer, startPos - 1, pos, lookupFlag)
		)
			return -1;
		pos++;
	}
	return pos;
}

/** Match a sequence of specific glyphs backward */
function matchGlyphSequenceBackward(
	font: Font,
	buffer: GlyphBuffer,
	startPos: number,
	glyphs: GlyphId[],
	lookupFlag: number,
	skipZwnj = true,
): boolean {
	const infos = buffer.infos;
	let pos = startPos;
	for (let g = 0; g < glyphs.length; g++) {
		const glyph = glyphs[g]!;
		while (
			pos >= 0 &&
			(buffer.isDeleted(pos) ||
				shouldSkipGlyph(font, infos[pos]!, lookupFlag, buffer) ||
				(glyph !== infos[pos]!.glyphId &&
					isImplicitControl(font, infos, pos, true, skipZwnj)))
		) {
			pos--;
		}
		if (pos < 0) return false;
		if (infos[pos]?.glyphId !== glyph) return false;
		pos--;
	}
	return true;
}

/** Match a sequence of classes forward */
function matchClassSequence(
	font: Font,
	buffer: GlyphBuffer,
	startPos: number,
	classes: number[],
	classDef: ClassDef,
	lookupFlag: number,
	context = false,
	skipZwnj = true,
): boolean {
	return (
		classSequenceEnd(
			font,
			buffer,
			startPos,
			classes,
			classDef,
			lookupFlag,
			context,
			skipZwnj,
		) >= 0
	);
}

function classSequenceEnd(
	font: Font,
	buffer: GlyphBuffer,
	startPos: number,
	classes: number[],
	classDef: ClassDef,
	lookupFlag: number,
	context = false,
	skipZwnj = true,
	span?: InputSpan,
): number {
	span?.skipped?.clear();
	const infos = buffer.infos;
	let pos = startPos;
	for (let c = 0; c < classes.length; c++) {
		const cls = classes[c]!;
		while (
			pos < infos.length &&
			(buffer.isDeleted(pos) ||
				shouldSkipGlyph(font, infos[pos]!, lookupFlag, buffer) ||
				(classDef.get(infos[pos]!.glyphId) !== cls &&
					(context
						? isImplicitControl(font, infos, pos, true, skipZwnj)
						: skipInputControl(font, infos, pos, span))))
		) {
			pos++;
		}
		if (pos >= infos.length) return -1;
		const info = infos[pos]!;
		if (classDef.get(info.glyphId) !== cls) return -1;
		if (
			span?.inputMask &&
			!featureMatches(font, info, span.inputMask, span.fractions)
		)
			return -1;
		if (
			!context &&
			!sameInputComponent(font, buffer, startPos - 1, pos, lookupFlag)
		)
			return -1;
		pos++;
	}
	return pos;
}

/** Match a sequence of classes backward */
function matchClassSequenceBackward(
	font: Font,
	buffer: GlyphBuffer,
	startPos: number,
	classes: number[],
	classDef: ClassDef,
	lookupFlag: number,
	first = 0,
	skipZwnj = true,
): boolean {
	const infos = buffer.infos;
	let pos = startPos;
	for (let c = first; c < classes.length; c++) {
		const cls = classes[c]!;
		while (
			pos >= 0 &&
			(buffer.isDeleted(pos) ||
				shouldSkipGlyph(font, infos[pos]!, lookupFlag, buffer) ||
				(classDef.get(infos[pos]!.glyphId) !== cls &&
					isImplicitControl(font, infos, pos, true, skipZwnj)))
		) {
			pos--;
		}
		if (pos < 0) return false;
		if (classDef.get(infos[pos]?.glyphId) !== cls) return false;
		pos--;
	}
	return true;
}

// Utility

function shouldSkipGlyph(
	font: Font,
	glyph: GlyphInfo | GlyphId,
	lookupFlag: number,
	buffer?: GlyphBuffer,
): boolean {
	const gdef = filteringGdef(font, lookupFlag);
	return gdef ? skipClass(gdef, glyph, lookupFlag, buffer) : false;
}

// A missing table still permits ordinary class filters. Its mark sets
// and attachment classes are empty.
const implicitGdef: GdefTable = {
	version: { major: 1, minor: 0 },
	glyphClassDef: EMPTY_CLASS_DEF,
	attachList: null,
	ligCaretList: null,
	markAttachClassDef: EMPTY_CLASS_DEF,
	markGlyphSets: null,
};

// Only ignore flags, mark filters and attachment types need glyph classes.
function filteringGdef(font: Font, props: number) {
	return props & 0xff1e ? (font.gdef ?? implicitGdef) : null;
}

function skipClass(
	gdef: GdefTable,
	glyph: GlyphInfo | GlyphId,
	lookupFlag: number,
	buffer?: GlyphBuffer,
): boolean {
	const glyphId = typeof glyph === "number" ? glyph : glyph.glyphId;
	const glyphClass =
		gdef.glyphClassDef === EMPTY_CLASS_DEF && typeof glyph !== "number"
			? implicitClass(glyph, buffer)
			: gdef.glyphClassDef.get(glyphId);
	if (
		lookupFlag & LookupFlag.IgnoreBaseGlyphs &&
		glyphClass === GlyphClass.Base
	)
		return true;
	if (
		lookupFlag & LookupFlag.IgnoreLigatures &&
		glyphClass === GlyphClass.Ligature
	)
		return true;
	return glyphClass === GlyphClass.Mark && skipMark(gdef, glyphId, lookupFlag);
}

// AAT morx substitution

function applyMorx(
	font: Font,
	buffer: GlyphBuffer,
	backwards = buffer.direction === Direction.RTL ||
		buffer.direction === Direction.BTT,
	preferKerxOverGpos = false,
): void {
	const morx = font.morx;
	if (!morx) return;

	const vertical = isVertical(buffer.direction);
	const chains = morx.chains;
	for (let c = 0; c < chains.length; c++) {
		const chain = chains[c]!;
		const chainSubtables = chain.subtables;
		for (let s = 0; s < chainSubtables.length; s++) {
			const subtable = chainSubtables[s]!;
			// Apply if subFeatureFlags match (default: all enabled)
			if ((chain.defaultFlags & subtable.subFeatureFlags) === 0) continue;

			const coverage = subtable.coverage;
			if (!coverage.allDirections && coverage.vertical !== vertical) continue;
			// BTT has already been reversed. Restore the incoming order
			// after visiting this subtable in its requested direction.
			const reverse = coverage.descending !== (!coverage.logical && backwards);
			if (reverse) buffer.reverse();
			switch (subtable.type) {
				case MorxSubtableType.NonContextual: {
					// Simple substitution (Type 4)
					const infos = buffer.infos;
					for (let i = 0; i < infos.length; i++) {
						const info = infos[i]!;
						const replacement = applyNonContextual(
							subtable as MorxNonContextualSubtable,
							info.glyphId,
						);
						if (replacement !== null) replaceMorxGlyph(info, replacement);
					}
					break;
				}

				case MorxSubtableType.Rearrangement: {
					const mergeClusters = buffer.clusterLevel !== ClusterLevel.Characters;
					runRearrangement(
						subtable as MorxRearrangementSubtable,
						buffer.infos,
						mergeClusters,
						!reorderedSources.has(buffer)
							? () => {
									const order = new WeakMap<GlyphInfo, number>();
									const { infos } = buffer;
									for (let i = 0; i < infos.length; i++)
										order.set(infos[i]!, reverse ? infos.length - 1 - i : i);
									reorderedSources.set(buffer, order);
								}
							: undefined,
					);
					break;
				}

				case MorxSubtableType.Contextual:
					// Contextual substitution (Type 1)
					processContextual(subtable as MorxContextualSubtable, buffer.infos);
					break;

				case MorxSubtableType.Ligature: {
					// Ligature (Type 2)
					const deleted = ligatureDeletions(
						subtable as MorxLigatureSubtable,
						buffer.infos,
						buffer.clusterLevel !== ClusterLevel.Characters,
					);
					for (const index of deleted)
						buffer.infos[index]!.glyphId = MORX_DELETED_GLYPH;
					break;
				}

				case MorxSubtableType.Insertion: {
					// Insertion (Type 5)
					const newInfos = processInsertion(
						subtable as MorxInsertionSubtable,
						buffer.infos,
						buffer.clusterLevel !== ClusterLevel.Characters,
					);
					// Update buffer with new infos (may be longer due to insertions)
					if (newInfos.length !== buffer.infos.length) {
						const sourceOrder = reorderedSources.get(buffer);
						buffer.initFromInfos(newInfos);
						if (sourceOrder) reorderedSources.set(buffer, sourceOrder);
					}
					break;
				}
			}
			if (reverse) buffer.reverse();
		}
	}

	// Drop deleted glyphs after the last subtable has seen their class.
	const infos = buffer.infos;
	for (let i = 0; i < infos.length; i++)
		if (infos[i]!.glyphId === MORX_DELETED_GLYPH) buffer.markDeleted(i);
	if (buffer.hasPendingDeletions()) {
		// GPOS uses logical order. AAT positioning assigns deleted ranges
		// in the final visual order, including when kerx supersedes GPOS.
		mergeDeletedClusters(
			buffer,
			buffer.direction === Direction.RTL && (preferKerxOverGpos || !font.gpos),
		);
		buffer.compact();
	}
}

// Export internal functions for testing coverage
export const __testing = {
	applyGsub,
	applyGsubLookup,
	applyGposLookup,
	applySingleSubstLookup,
	applyMultipleSubstLookup,
	applyAlternateSubstLookup,
	applyLigatureSubstLookup,
	applyContextSubstLookup,
	applyChainingContextSubstLookup,
	applyReverseChainingSingleSubstLookup,
	applySinglePosLookup,
	applyPairPosLookup,
	applyCursivePosLookup,
	applyMarkBasePosLookup,
	applyMarkLigaturePosLookup,
	applyMarkMarkPosLookup,
	applyContextPosLookup,
	applyChainingContextPosLookup,
	matchContextFormat1,
	matchContextFormat2,
	matchContextFormat3,
	matchChainingFormat1,
	matchChainingFormat2,
	matchChainingFormat3,
	matchContextPosFormat1: matchContextFormat1,
	matchContextPosFormat2: matchContextFormat2,
	matchContextPosFormat3: matchContextFormat3,
	matchChainingContextPosFormat1: matchChainingFormat1,
	matchChainingContextPosFormat2: matchChainingFormat2,
	matchChainingContextPosFormat3: matchChainingFormat3,
	matchGlyphSequence,
	matchGlyphSequenceBackward,
	matchClassSequence,
	matchClassSequenceBackward,
	shouldSkipGlyph,
	precomputeSkipMarkers,
	buildNextNonSkipArray,
	applyNestedLookups,
	applyNestedPosLookups,
	applyMorx,
};
