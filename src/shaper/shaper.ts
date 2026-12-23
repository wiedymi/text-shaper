import {
	MORX_DELETED_GLYPH,
	processContextual,
	processInsertion,
	processLigature,
	processRearrangement,
} from "../aat/state-machine.ts";
import { GlyphBuffer } from "../buffer/glyph-buffer.ts";
import type { UnicodeBuffer } from "../buffer/unicode-buffer.ts";
import { Face } from "../font/face.ts";
import { Font, packedMetrics, packedWidth } from "../font/font.ts";
import { getLookupCache, lookupCached } from "../font/tables/cmap.ts";
import {
	type GdefTable,
	getGlyphClass,
	markSetCoverage,
} from "../font/tables/gdef.ts";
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
	ContextPosFormat1,
	ContextPosFormat2,
	ContextPosFormat3,
	ContextPosLookup,
	PosLookupRecord,
} from "../font/tables/gpos-contextual.ts";
import {
	adjustMarkAnchor,
	anchorYDelta,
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
} from "../layout/structures/class-def.ts";
import type { Coverage } from "../layout/structures/coverage.ts";
import {
	getMarkAttachmentType,
	LookupFlag,
	layoutLookups,
} from "../layout/structures/layout-common.ts";
import { lastInput } from "../layout/structures/lookup.ts";
import { mayHaveGlyph, SetDigest } from "../layout/structures/set-digest.ts";
import type { GlyphId, GlyphInfo, GlyphPosition } from "../types.ts";
import {
	BufferFlags,
	ClusterLevel,
	Direction,
	GlyphClass,
	tag,
} from "../types.ts";
import { mirrorLookup } from "../unicode/bidi/mirroring.ts";

import { getCombiningClass } from "../unicode/normalize.ts";
import { getScript, getScriptTag, type Script } from "../unicode/script.ts";
import { isArabic, setupArabicMasks } from "./complex/arabic.ts";
import {
	isHangulJamo,
	isKorean,
	normalizeHangul,
	setupHangulMasks,
} from "./complex/hangul.ts";
import { setupHebrewMasks } from "./complex/hebrew.ts";
import {
	brokenRephStart,
	isIndic,
	shapeIndic,
	startsBrokenDevanagariRun,
	startsBrokenIndicSyllable,
} from "./complex/indic.ts";
import {
	isKhmer,
	preprocessKhmer,
	reorderKhmer,
	setupKhmerMasks,
} from "./complex/khmer.ts";
import {
	isMyanmar,
	myanmarBaseIndex,
	reorderMyanmar,
	setupMyanmarMasks,
} from "./complex/myanmar.ts";
import { preprocessSinhala } from "./complex/sinhala.ts";
import {
	isLao,
	isThai,
	preprocessThaiLao,
	reorderThaiLao,
	setupThaiLaoMasks,
} from "./complex/thai-lao.ts";
import { reorderUSE, setupUseMasks, usesUSE } from "./complex/use.ts";
import {
	applyFallbackKerning,
	fallbackMarkBit,
	PositionFlags,
	positionFallbackMarks,
} from "./fallback.ts";
import {
	getOrCreateShapePlan,
	JoinerPolicy,
	nestedLookups,
	type ShapeFeature,
	type ShapePlan,
} from "./shape-plan.ts";
import {
	applyVariationSelectors,
	hideVariationSelectors,
} from "./variation-selectors.ts";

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
	/** OpenType script tag (e.g., "arab", "deva", "latn"). Defaults to buffer.script or "latn" */
	script?: string;
	/** OpenType language system tag (e.g., "ENG ", "ARA ", "HIN "). Defaults to buffer.language or null */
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

// The mark cache is shared across fonts. Verify the full
// key on every read so code points 512 apart cannot reuse one another's value.
const markKeys = new Uint32Array(512),
	markValues = new Uint8Array(512);
function markCached(cp: number): boolean {
	const slot = cp & 511;
	if (markKeys[slot] !== cp) {
		markValues[slot] = Number(/\p{M}/u.test(String.fromCodePoint(cp)));
		markKeys[slot] = cp;
	}
	return markValues[slot] !== 0;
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
	const gdef = font.gdef;

	// If no GDEF or no filtering flags, nothing to skip
	if (!gdef || lookupFlag === 0) {
		return markers;
	}

	for (let i = 0; i < buffer.infos.length; i++) {
		const info = buffer.infos[i];
		if (!info) continue;
		const id = info.glyphId;
		if (skipClass(gdef, id, lookupFlag)) markers[i] = 1;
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
	if (_glyphBufferPool.length < MAX_POOL_SIZE) {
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
 * The function returns a pooled GlyphBuffer for efficiency. Call releaseBuffer() when done
 * to return it to the pool for reuse.
 *
 * @param fontLike - Font or Face instance (Face for variable fonts with axis coordinates)
 * @param buffer - UnicodeBuffer containing the input text and metadata (script, language, direction)
 * @param options - Optional shaping parameters
 * @param options.script - OpenType script tag (e.g., "arab", "deva"), defaults to buffer.script or "latn"
 * @param options.language - OpenType language system tag (e.g., "ENG ", "ARA "), defaults to buffer.language or null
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
 * @param options.script - OpenType script tag (e.g., "arab", "deva"), defaults to buffer.script or "latn"
 * @param options.language - OpenType language system tag (e.g., "ENG ", "ARA "), defaults to buffer.language or null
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
const myanmarTag = tag("mymr");
const devaTag = tag("deva");

function fallbackKerningEnabled(features: ShapeFeature[]): boolean {
	// Match the shape plan's last-setting-wins rule for duplicate features.
	for (let i = features.length - 1; i >= 0; i--) {
		const feature = features[i]!;
		if (feature.tag === kernTag) return feature.enabled;
	}
	return true;
}

function isIndicScript(script: string): boolean {
	return (
		script === "deva" ||
		script === "beng" ||
		script === "guru" ||
		script === "gujr" ||
		script === "orya" ||
		script === "taml" ||
		script === "telu" ||
		script === "knda" ||
		script === "mlym"
	);
}

// Sort only the marks used by this script. Scanning each inverted run
// once per class preserves equal-class order and bounds work on long runs.
function arabicSignClass(cp: number): number {
	// Only shaping gives shadda priority over the short vowels.
	if (cp >= 0x64b && cp <= 0x650) return cp - 0x64b + 28;
	if (cp === 0x655) return 25;
	if (cp === 0x654) return 26;
	if (cp === 0x651) return 27;
	return cp === 0x652 ? 34 : cp === 0x670 ? 35 : 0;
}

// Most runs contain no adjacent Arabic marks. Keep the general sorter
// off that path and check the preceding rank only for a possible mark.
function orderArabicSigns(font: Font, buffer: UnicodeBuffer) {
	const { codepoints } = buffer;
	let reorder = false,
		hamza = false;
	for (let i = 1; i < codepoints.length; i++) {
		const cp = codepoints[i]!;
		if (cp < 0x64b || cp > 0x670) continue;
		if (cp === 0x654 || cp === 0x655) hamza = true;
		const rank = arabicSignClass(cp);
		if (rank && rank < arabicSignClass(codepoints[i - 1]!)) reorder = true;
	}
	const ordered = reorder
		? orderCombiningSigns(buffer, arabicSignClass, arabicClasses)
		: buffer;
	return hamza ? composeHamza(font, ordered) : ordered;
}

// Recompose a supported hamza before GSUB. This keeps the following
// marks together for contextual substitution, including shadda exceptions.
function composeHamza(
	font: Font,
	input: Pick<UnicodeBuffer, "codepoints" | "clusters">,
) {
	const { codepoints, clusters } = input;
	let out: typeof input | undefined;
	for (let i = 0; i < codepoints.length; i++) {
		const cp = codepoints[i]!,
			next = codepoints[i + 1];
		if ((next === 0x654 || next === 0x655) && cp >= 0x600 && cp <= 0x6ff) {
			const pair = String.fromCodePoint(cp, next).normalize("NFC");
			if (pair.length === 1 && font.glyphId(pair.charCodeAt(0))) {
				out ??= {
					codepoints: codepoints.slice(0, i),
					clusters: clusters.slice(0, i),
				};
				out.codepoints.push(pair.charCodeAt(0));
				out.clusters.push(clusters[i]!);
				i++;
				continue;
			}
		}
		if (out) {
			out.codepoints.push(cp);
			out.clusters.push(clusters[i]!);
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
const arabicClasses = [25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35];
const indicClasses = [7, 9, 220, 230];

function orderCombiningSigns(
	buffer: UnicodeBuffer,
	signClass: (cp: number) => number,
	classes: readonly number[] = indicClasses,
): Pick<UnicodeBuffer, "codepoints" | "clusters"> {
	const { codepoints, clusters } = buffer;
	let result: Pick<UnicodeBuffer, "codepoints" | "clusters"> | undefined;
	let start = 0,
		prev = 0;
	for (let i = 0; i < codepoints.length; i++) {
		const rank = signClass(codepoints[i]!);
		if (!rank) start = i + 1;
		else if (rank < prev) {
			let end = i + 1;
			while (end < codepoints.length && signClass(codepoints[end]!)) end++;
			// Leave overlong mark sequences in input order.
			if (classes !== indicClasses && end - start > maxCombiningMarks) {
				i = end - 1;
				start = end;
				prev = 0;
				continue;
			}
			result ??= { codepoints: codepoints.slice(), clusters: clusters.slice() };
			let at = start;
			for (const value of classes) {
				for (let j = start; j < end; j++) {
					if (signClass(codepoints[j]!) !== value) continue;
					result.codepoints[at] = codepoints[j]!;
					result.clusters[at++] = j;
				}
				if (at === end) break;
			}
			// Source indices identify the smallest spans that crossed. Only
			// monotone levels merge them. Keep unrelated marks independent.
			let last = start;
			for (let j = start; j < end; j++) {
				const source = result.clusters[j]!;
				last = Math.max(last, source);
				result.clusters[j] =
					clusters[
						buffer.clusterLevel === ClusterLevel.Characters ? source : start
					]!;
				if (j === last) start = j + 1;
			}
			i = end - 1;
			start = end;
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
	input: Pick<UnicodeBuffer, "codepoints" | "clusters">,
) {
	if (buffer.flags & BufferFlags.DoNotInsertDottedCircle) return input;
	const { codepoints, clusters } = input;
	const myanmar = script === "mymr";

	const beginning =
		buffer.flags & BufferFlags.BeginningOfText && !buffer.preContext.length;
	const phagsPa = script === "phag";
	if (!myanmar && !indic && !phagsPa) {
		const first = codepoints[0];
		if (
			!beginning ||
			first === undefined ||
			(script !== "arab" &&
				first !== buffer.codepoints[0] &&
				!isCombiningMark(buffer.codepoints[0]!)) ||
			first < 0x300 ||
			first > 0x10ffff ||
			!markCached(first) ||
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
				(indic && isIndic(cp) && getScriptTag(getScript(cp)) === script));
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

function isCombiningMark(cp: number): boolean {
	return cp >= 0x300 && cp <= 0x10ffff && markCached(cp);
}

// HarfBuzz bounds canonical sorting at 32 decomposed marks. Beyond that
// limit each scalar still decomposes, but the marks stay in source order.
const maxCombiningMarks = 32;
function normalizeCluster(
	font: Font,
	codepoints: number[],
	start: number,
	end: number,
): string {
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
			if (composed === text || canRender(font, composed)) return composed;
			// A font can have a partial composition such as u with tilde,
			// while lacking the form with a second accent.
			const partial = composeSupported(font, ordered);
			return canRender(font, partial) ? partial : text;
		}
	}
	let ordered = "";
	for (const c of text) {
		const part = c.normalize("NFD");
		ordered += part === c || canRender(font, part) ? part : c;
	}
	return composeSupported(font, ordered);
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

// Normalize one cluster at a time so composition never shifts later source
// indices. Keep the input arrays for the common case without combining marks.
function normalizeLatin(
	font: Font,
	buffer: UnicodeBuffer,
): Pick<UnicodeBuffer, "codepoints" | "clusters"> {
	const { codepoints, clusters } = buffer;
	let first = 0;
	while (first < codepoints.length && !isCombiningMark(codepoints[first]!))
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
		if (cp >= 0 && cp <= 0x10ffff) {
			while (end < codepoints.length && isCombiningMark(codepoints[end]!))
				end++;
		}
		if (end === i + 1) {
			result.codepoints.push(cp);
			result.clusters.push(clusters[i]!);
		} else {
			const normalized = normalizeCluster(font, codepoints, i, end);
			for (let k = 0; k < normalized.length; ) {
				const scalar = normalized.codePointAt(k)!;
				k += scalar > 0xffff ? 2 : 1;
				result.codepoints.push(scalar);
				result.clusters.push(clusters[i]!);
			}
		}
		i = end;
	}
	return result;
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
) {
	let input: Pick<UnicodeBuffer, "codepoints" | "clusters"> = buffer;
	if (script === "thai" || script === "lao ") input = preprocessThaiLao(buffer);
	else if (script === "sinh") input = preprocessSinhala(buffer);
	else if (script === "arab") input = orderArabicSigns(font, buffer);
	else if (script === "hebr")
		input = orderCombiningSigns(buffer, hebrewSignClass, hebrewClasses);
	else if (script === "mymr")
		input = orderCombiningSigns(buffer, myanmarSignClass);
	else if (script === "deva")
		input = orderCombiningSigns(buffer, devanagariSignClass);
	else if (script === "khmr")
		input = preprocessKhmer(
			buffer,
			!!font.glyphId(0x25cc),
			!!font.glyphId(0x17c1),
		);
	else if (
		buffer.clusterLevel === ClusterLevel.MonotoneGraphemes &&
		(script === "latn" ||
			script === "Zyyy" ||
			script === "Zinh" ||
			script === "Zzzz" ||
			script === "DFLT")
	)
		input = normalizeLatin(font, buffer);
	if (
		indic ||
		script === "mymr" ||
		script === "phag" ||
		buffer.flags & BufferFlags.BeginningOfText
	)
		input = insertDottedCircles(font, buffer, script, indic, input);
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
		for (let i = 0; i < Math.min(10, buffer.length); i++) {
			const cp = buffer.codepoints[i]!;
			if (cp < 0x590) continue;
			if (isArabic(cp)) script = "arab";
			else if (cp >= 0x590 && cp <= 0x5ff) script = "hebr";
			else if (isKorean(cp)) script = "hang";
			else if (isIndic(cp)) script = getScriptTag(getScript(cp));
			else if (cp >= 0x0d80 && cp <= 0x0dff) script = "sinh";
			else if (isThai(cp)) script = "thai";
			else if (isLao(cp)) script = "lao ";
			else if (isKhmer(cp)) script = "khmr";
			else if (isMyanmar(cp)) script = "mymr";
			else if (cp >= 0xa840 && cp <= 0xa87f) script = "phag";
			else continue;
			break;
		}
	} else if (script !== "DFLT" && script[0] >= "A" && script[0] <= "Z") {
		script = getScriptTag(script as Script);
	}
	const language = options.language ?? buffer.language ?? null;
	const direction =
		options.direction ?? (buffer.direction === Direction.RTL ? "rtl" : "ltr");
	const features = options.features ?? [];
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

	if (reuse) glyphBuffer.reset();
	glyphBuffer.direction = options.direction
		? direction === "rtl"
			? Direction.RTL
			: Direction.LTR
		: buffer.direction;
	glyphBuffer.script = requestedScript;
	glyphBuffer.clusterLevel = buffer.clusterLevel;
	glyphBuffer.language = language;

	const indic = isIndicScript(script);
	const input = prepareInput(font, buffer, script, indic);
	const mayHaveSelectors = reuse
		? mapPooled(font, glyphBuffer, input)
		: mapFresh(font, glyphBuffer, input);

	const mergeMarks = buffer.clusterLevel === ClusterLevel.MonotoneGraphemes;
	const rtlScript = script === "arab" || script === "hebr";
	if (direction === "rtl" && glyphBuffer.infos.length) {
		const infos = glyphBuffer.infos;
		const lookup = mirrorLookup();
		const mergeRtl = mergeMarks && rtlScript;
		for (let i = 0; i < infos.length; i++) {
			const info = infos[i]!,
				cp = info.codepoint;
			if (cp < 0 || cp > 0x10ffff) continue;
			// The Hebrew and Arabic blocks have no mirrored characters.
			if (cp < 0x590 || cp > 0x8ff || !Number.isInteger(cp)) {
				const mirror = lookup(cp);
				if (mirror !== cp) info.glyphId = font.glyphId(mirror) || info.glyphId;
			}
			if (mergeRtl && i && (cp === 0x200d || isCombiningMark(cp)))
				info.cluster = infos[i - 1]!.cluster;
		}
	}
	// A mark shares its base cluster before any reordering or substitutions.
	if (
		mergeMarks &&
		((direction !== "rtl" && rtlScript) ||
			script === "phag" ||
			script === "thai" ||
			script === "lao " ||
			script === "khmr" ||
			script === "mymr" ||
			script === "deva")
	) {
		const infos = glyphBuffer.infos;
		for (let i = 1; i < infos.length; i++) {
			const info = infos[i]!;
			const cp = info.codepoint;
			const saraAmTail =
				(cp === 0xe32 || cp === 0xeb2) && infos[i - 1]!.codepoint === cp + 0x1b;
			if (
				saraAmTail ||
				(cp === 0x25cc &&
					input !== buffer &&
					input.clusters[i] === input.clusters[i - 1]) ||
				cp === 0x200d ||
				isCombiningMark(cp)
			)
				info.cluster = infos[i - 1]!.cluster;
		}
	}
	// Resolve <base, variation selector> pairs via cmap format 14
	const hasVariationSelectors =
		mayHaveSelectors && applyVariationSelectors(font, glyphBuffer);

	// Pre-shaping: Apply complex script analysis
	preShape(glyphBuffer, script, buffer.clusterLevel, indic, font, plan);

	// Apply GSUB
	const digest = applyGsub(font, glyphBuffer, plan);

	// Apply AAT morx substitutions if no GSUB
	if (!font.gsub && font.morx) {
		applyMorx(font, glyphBuffer);
	}

	// Variation selectors are default-ignorable. Keep them through the
	// substitution stages so GSUB/morx can match them, then remove paired selectors
	// before positioning so they cannot interrupt adjacent pairs.
	const leadingSelectors = hasVariationSelectors
		? hideVariationSelectors(glyphBuffer)
		: 0;

	// Initialize positions (using Face for variable font metrics)
	const hasGpos = plan.gposLookups.length > 0;
	const flags = initializePositions(face, glyphBuffer, digest, reuse, !hasGpos);
	const hasIgnorables =
		!!(flags & PositionFlags.HasIgnorables) || leadingSelectors > 0;

	// Apply GPOS or fallback positioning
	if (hasGpos) {
		// Rounding is a per-call choice, independent of the cached lookup list.
		const markDelta =
			options.markRounding === MarkRounding.PerAttachment
				? plan[nestedLookups]?.rawDelta
				: plan[nestedLookups]?.delta;
		applyGpos(font, glyphBuffer, plan, hasIgnorables, digest, markDelta);
	} else {
		if (fallbackKerningEnabled(features)) {
			applyFallbackKerning(font, glyphBuffer.infos, glyphBuffer.positions);
		}
		// Fallback mark positioning using combining classes
		if (flags & PositionFlags.HasFallbackMarks)
			positionFallbackMarks(font, glyphBuffer.infos, glyphBuffer.positions);
	}

	if (
		hasIgnorables &&
		!(buffer.flags & BufferFlags.PreserveDefaultIgnorables)
	) {
		for (let i = 0; i < glyphBuffer.length; i++) {
			const info = glyphBuffer.infos[i]!;
			const hidden =
				i < leadingSelectors
					? info.glyphId === font.glyphId(info.codepoint)
					: isHiddenControl(font, info);
			if (!hidden) continue;
			if (buffer.flags & BufferFlags.RemoveDefaultIgnorables)
				glyphBuffer.markDeleted(i);
			else {
				info.glyphId = font.glyphId(0x20);
				glyphBuffer.positions[i]!.xAdvance = 0;
			}
		}
		if (glyphBuffer.hasPendingDeletions()) glyphBuffer.compact();
	}
	// Reverse for RTL
	if (direction === "rtl") {
		glyphBuffer.reverse();
	}
}

// Pre-shaping for complex scripts

function preShape(
	buffer: GlyphBuffer,
	script: string,
	clusterLevel: ClusterLevel,
	indic: boolean,
	font: Font,
	plan: ShapePlan,
): void {
	// Arabic joining analysis
	if (
		script === "arab" ||
		script === "syrc" ||
		script === "mand" ||
		script === "nko " ||
		script === "phag"
	) {
		if (script === "phag") setupUseMasks(buffer.infos);
		setupArabicMasks(buffer.infos, true);
		return;
	}

	// Hebrew (RTL with marks)
	if (script === "hebr") {
		setupHebrewMasks(buffer.infos);
		return;
	}

	// Hangul (Korean)
	if (script === "hang" || script === "kore") {
		// Precomposed text needs neither composition nor Jamo feature masks.
		for (let i = 0; i < buffer.infos.length; i++) {
			if (!isHangulJamo(buffer.infos[i]!.codepoint)) continue;
			const normalized = normalizeHangul(buffer.infos, font);
			if (normalized.length !== buffer.infos.length)
				buffer.initFromInfos(normalized);
			setupHangulMasks(buffer.infos);
			break;
		}
		return;
	}

	// Indic scripts (syllable-based)
	if (indic) {
		shapeIndic(buffer.infos, clusterLevel !== ClusterLevel.Characters, plan);
		return;
	}

	// Thai and Lao (SARA AM decomposition and tone ordering)
	if (script === "thai" || script === "lao ") {
		setupThaiLaoMasks(buffer.infos);
		reorderThaiLao(buffer.infos);
		return;
	}

	// Khmer (subscript consonants, pre-base vowels)
	if (script === "khmr") {
		setupKhmerMasks(buffer.infos);
		reorderKhmer(buffer.infos, clusterLevel);
		return;
	}

	// Myanmar (medials, pre-base vowels, stacking)
	if (script === "mymr") {
		setupMyanmarMasks(buffer.infos);
		reorderMyanmar(buffer.infos, clusterLevel);
		return;
	}

	// Universal Shaping Engine (many other complex scripts)
	if (usesUSE(script)) {
		setupUseMasks(buffer.infos);
		reorderUSE(buffer.infos);
		return;
	}
}

// GSUB application
function applyGsub(
	font: Font,
	buffer: GlyphBuffer,
	plan: ShapePlan,
): SetDigest | undefined {
	const lookups = plan.gsubLookups;

	if (!lookups.length) return;
	// Add new glyph IDs as substitutions run. Stale bits can only cause extra
	// coverage checks, never a missed lookup, even after same-length changes.
	const bufferDigest = SetDigest.forBuffer(buffer.length);
	const infos = buffer.infos;
	for (let i = 0; i < buffer.length; i++) {
		bufferDigest.add(infos[i]!.glyphId);
	}

	for (let i = 0; i < lookups.length; i++) {
		const entry = lookups[i]!;
		// Skip entire lookup if no glyph in buffer could match
		const filter = entry.lookup.digest;
		if (!bufferDigest.mayIntersect(filter)) continue;
		// Short runs use coarse masks. Probe the lookup's wider filter before
		// decoding a possible match. Cap this extra scan at eight glyphs.
		if (infos.length <= 8 && filter.glyphSlots) {
			const slots = filter.glyphSlots;
			const mask = entry.featureMask;
			let n = 0;
			// Unrestricted lookups only need the glyph ID.
			if (!mask) {
				while (n < infos.length && !mayHaveGlyph(slots, infos[n]!.glyphId)) n++;
			} else {
				while (n < infos.length) {
					const info = infos[n]!;
					if (mayHaveGlyph(slots, info.glyphId) && info.mask & mask) break;
					n++;
				}
			}
			if (n === infos.length) continue;
		}
		if (entry.lookup.type === GsubLookupType.Context) {
			const required = entry.lookup[lastInput];
			if (required && !bufferDigest.mayIntersect(required)) continue;
		}

		// A contextual rule may inspect neighbors across a joiner without
		// allowing a ligature to consume input on both sides of it.
		const autoJoiner =
			entry.joinerPolicy === JoinerPolicy.Skip ||
			(entry.joinerPolicy === JoinerPolicy.ContextOnly &&
				entry.lookup.type === GsubLookupType.ChainingContext);
		if (entry.perSyllable && infos.length > 1) {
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
	return bufferDigest;
}

// Keep the entire lookup, including nested substitutions, inside each
// syllable. Reuse one scratch buffer and retain the original glyph objects.
function applyBySyllable(
	font: Font,
	buffer: GlyphBuffer,
	lookup: AnyGsubLookup,
	plan: ShapePlan,
	added: SetDigest,
	mask: number | undefined,
	autoJoiner: boolean,
): void {
	const run = new GlyphBuffer();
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

function maySubstitute(
	info: GlyphInfo,
	digest: SetDigest,
	featureMask: number,
): boolean {
	return (
		(!featureMask || (info.mask & featureMask) !== 0) &&
		digest.mayHave(info.glyphId)
	);
}

function applyGsubLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: AnyGsubLookup,
	plan: ShapePlan,
	added?: SetDigest,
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
				plan.script === devaTag,
			);
			break;
		case GsubLookupType.Context:
			applyContextSubstLookup(font, buffer, lookup, plan, added, featureMask);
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
			);
			break;
	}
}

function applySingleSubstLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: SingleSubstLookup,
	added?: SetDigest,
	featureMask = 0,
): void {
	const infos = buffer.infos;
	const len = infos.length;
	const digest = lookup.digest;

	// FAST PATH: No skip checking needed
	if (lookup.flag === 0 || !font.gdef) {
		// Super-fast path for single subtable (very common)
		if (lookup.subtables.length === 1) {
			const subtable = lookup.subtables[0]!;
			if (subtable.format === 1 && subtable.deltaGlyphId !== undefined) {
				const delta = subtable.deltaGlyphId;
				for (let i = 0; i < len; i++) {
					const info = infos[i]!;
					// Fast digest check before expensive Coverage lookup
					if (!maySubstitute(info, digest, featureMask)) continue;
					if (subtable.coverage.get(info.glyphId) !== null) {
						info.glyphId = (info.glyphId + delta) & 0xffff;
						added?.add(info.glyphId);
					}
				}
			} else if (subtable.format === 2 && subtable.substituteGlyphIds) {
				const subs = subtable.substituteGlyphIds;
				for (let i = 0; i < len; i++) {
					const info = infos[i]!;
					// Fast digest check before expensive Coverage lookup
					if (!maySubstitute(info, digest, featureMask)) continue;
					const idx = subtable.coverage.get(info.glyphId);
					if (idx !== null) {
						const rep = subs[idx];
						if (rep !== undefined) {
							info.glyphId = rep;
							added?.add(info.glyphId);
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
			if (!maySubstitute(info, digest, featureMask)) continue;
			const replacement = applySingleSubst(lookup, info.glyphId);
			if (replacement !== null) {
				info.glyphId = replacement;
				added?.add(info.glyphId);
			}
		}
		return;
	}

	// WITH SKIP: Need to check each glyph
	const props = lookupProps(lookup);
	for (let i = 0; i < len; i++) {
		const info = infos[i]!;
		// Fast digest check before expensive Coverage lookup
		if (!maySubstitute(info, digest, featureMask)) continue;
		if (shouldSkipGlyph(font, info.glyphId, props)) continue;
		const replacement = applySingleSubst(lookup, info.glyphId);
		if (replacement !== null) {
			info.glyphId = replacement;
			added?.add(info.glyphId);
		}
	}
}

function applyMultipleSubstLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: MultipleSubstLookup,
	added?: SetDigest,
	featureMask = 0,
	target = -1,
): void {
	const props = lookupProps(lookup);
	const digest = lookup.digest;
	let i = target < 0 ? 0 : target;
	while (i < buffer.infos.length && (target < 0 || i === target)) {
		const info = buffer.infos[i];
		if (
			!info ||
			!maySubstitute(info, digest, featureMask) ||
			(props && shouldSkipGlyph(font, info.glyphId, props))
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
				if (
					buffer.clusterLevel !== ClusterLevel.Characters &&
					i + 1 < buffer.length &&
					(i === 0 || buffer.isDeleted(i - 1))
				)
					buffer.mergeClusters(i, i + 1);
				buffer.markDeleted(i);
				i++;
				applied = true;
				break;
			}

			const firstGlyph = sequence[0];
			if (firstGlyph === undefined) continue;

			// Replace with first glyph
			info.glyphId = firstGlyph;
			added?.add(info.glyphId);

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
				added?.add(glyphId);
				buffer.insertGlyph(i + j, newInfo, newPos);
			}

			i += sequence.length;
			applied = true;
			break;
		}

		if (!applied) i++;
	}
}

function applyAlternateSubstLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: AlternateSubstLookup,
	added?: SetDigest,
	featureMask = 0,
): void {
	const props = lookupProps(lookup);
	// Alternate substitution allows selecting from multiple alternates
	// By default, use the first alternate (index 0)
	const infos = buffer.infos;
	const subtables = lookup.subtables;
	const digest = lookup.digest;
	for (let i = 0; i < infos.length; i++) {
		const info = infos[i]!;
		if (!maySubstitute(info, digest, featureMask)) continue;
		if (props && shouldSkipGlyph(font, info.glyphId, props)) continue;

		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			const coverageIndex = subtable.coverage.get(info.glyphId);
			if (coverageIndex === null) continue;

			const alternateSet = subtable.alternateSets[coverageIndex];
			if (!alternateSet || alternateSet.length === 0) continue;

			const firstAlternate = alternateSet[0];
			if (firstAlternate === undefined) continue;

			// Use first alternate by default
			info.glyphId = firstAlternate;
			added?.add(info.glyphId);
			break;
		}
	}
}

// A ligature that functions as a mark can attach independently. Like a
// following mark, it uses the last anchor in mark-to-ligature positioning.
const independentLigature = -1;

// A contextual input starting inside a ligature may not extend into
// another component. Lookahead and backtrack do not consume glyphs.
function sameInputComponent(
	buffer: GlyphBuffer,
	first: number,
	pos: number,
): boolean {
	const components = buffer.ligatureComponents;
	if (!components || first === pos) return true;
	const component = components.get(buffer.infos[first]!);
	return (
		component === undefined ||
		component === independentLigature ||
		components.get(buffer.infos[pos]!) === component
	);
}

function applyLigatureSubstLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: LigatureSubstLookup,
	added?: SetDigest,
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
			(featureMask && !(info.mask & featureMask)) ||
			!(slots
				? mayHaveGlyph(slots, info.glyphId)
				: digest.mayHave(info.glyphId)) ||
			(gdef && skipClass(gdef, info.glyphId, props))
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
					(gdef && skipClass(gdef, infos[first]!.glyphId, props)))
			)
				first++;
			const next = infos[first];
			const implicit =
				autoJoiner && next?.codepoint === 0x200d && isHiddenControl(font, next);
			const ligatures = set.ligatures;
			for (let l = 0; l < ligatures.length; l++) {
				const ligature = ligatures[l]!;
				const ids = ligature.componentGlyphIds;
				if (ids.length && !implicit && next?.glyphId !== ids[0]) continue;
				// A plain pair is fully matched here. Joiners, feature masks and
				// syllable boundaries still require the component checks below.
				const end =
					ids.length === 1 && !implicit && !sameSyllable && !featureMask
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
					(autoJoiner &&
						infos[end]!.codepoint === 0x200d &&
						infos[end]!.glyphId !== id &&
						isHiddenControl(font, infos[end]!)) ||
					(gdef && skipClass(gdef, infos[end]!.glyphId, props)))
			)
				end++;
			if (end >= len || infos[end]?.glyphId !== id) return -1;
		}
		if (featureMask && !(infos[end]!.mask & featureMask)) return -1;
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
	added?: SetDigest,
): void {
	const infos = buffer.infos,
		len = infos.length,
		info = infos[i]!,
		ids = ligature.componentGlyphIds;
	const classes = (gdef ?? font.gdef)?.glyphClassDef;
	const resultClass = classes?.get(ligature.ligatureGlyph);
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
	info.glyphId = ligature.ligatureGlyph;
	added?.add(info.glyphId);
	// Merge the entire last cluster, including marks after a consumed glyph.
	const last = infos[end - 1]!.cluster;
	const merge = buffer.clusterLevel !== ClusterLevel.Characters;
	let component = 0;
	for (let j = i + 1; j < end; j++) {
		if (buffer.isDeleted(j)) continue;
		if (
			(gdef && skipClass(gdef, infos[j]!.glyphId, props)) ||
			(autoJoiner &&
				infos[j]!.codepoint === 0x200d &&
				infos[j]!.glyphId !== ids[component] &&
				isHiddenControl(font, infos[j]!))
		) {
			if (!baseComposition) {
				buffer.ligatureComponents ??= new Map();
				buffer.ligatureComponents.set(infos[j]!, component);
			}
			// A skipped mark survives inside the ligature's source span.
			if (merge) infos[j]!.cluster = info.cluster;
			continue;
		}
		component++;
		if (merge) info.cluster = Math.min(info.cluster, infos[j]!.cluster);
		buffer.markDeleted(j);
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
	added?: SetDigest,
	featureMask = 0,
): void {
	const props = lookupProps(lookup);
	const gdef = filteringGdef(font, props);
	const infos = buffer.infos;

	const digest = lookup.digest;
	const slots = digest.glyphSlots;

	// Context substitution - matches input sequence and applies nested lookups
	const all = lookup.subtables;
	const indexMap = candidates(lookup);
	for (let i = 0; i < infos.length; i++) {
		const info = infos[i];
		if (
			!info ||
			(featureMask && !(info.mask & featureMask)) ||
			!(slots
				? mayHaveGlyph(slots, info.glyphId)
				: digest.mayHave(info.glyphId)) ||
			buffer.isDeleted(i)
		)
			continue;
		if (gdef && skipClass(gdef, info.glyphId, props)) continue;

		const subtables = indexMap
			? applicable(indexMap, lookup, info.glyphId)
			: all;
		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			let lookupRecords: SequenceLookupRecord[] | null = null;

			if (subtable.format === 1) {
				lookupRecords = matchContextFormat1(font, buffer, i, subtable, props);
			} else if (subtable.format === 2) {
				lookupRecords = matchContextFormat2(font, buffer, i, subtable, props);
			} else if (subtable.format === 3) {
				if (matchContextFormat3(font, buffer, i, subtable, props)) {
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
				);
				if (infos.length > before) {
					i += infos.length - before;
				}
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
	added?: SetDigest,
	featureMask = 0,
	skipZwnj = false,
): void {
	const props = lookupProps(lookup);
	const gdef = filteringGdef(font, props);
	const infos = buffer.infos;

	const { digest, subtables: all } = lookup;
	const slots = digest.glyphSlots;

	const indexMap = candidates(lookup);
	for (let i = 0; i < infos.length; i++) {
		const info = infos[i];
		if (
			!info ||
			(featureMask && !(info.mask & featureMask)) ||
			!(slots
				? mayHaveGlyph(slots, info.glyphId)
				: digest.mayHave(info.glyphId)) ||
			(gdef && skipClass(gdef, info.glyphId, props)) ||
			buffer.isDeleted(i)
		)
			continue;

		const subtables = indexMap
			? applicable(indexMap, lookup, info.glyphId)
			: all;
		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			let inputEnd = i + 1;
			let lookupRecords: SequenceLookupRecord[] | null = null;

			if (subtable.format === 1) {
				lookupRecords = matchChainingFormat1(
					font,
					buffer,
					i,
					subtable,
					props,
					skipZwnj,
				);
			} else if (subtable.format === 2) {
				lookupRecords = matchChainingFormat2(
					font,
					buffer,
					i,
					subtable,
					props,
					skipZwnj,
				);
			} else if (subtable.format === 3) {
				inputEnd = chainingInputEnd(font, buffer, i, subtable, props, skipZwnj);
				if (!inputEnd) continue;
				// A joiner in the following syllable cannot request a half form
				// from the reph moved to the end of this one.
				if (
					plan.script === devaTag &&
					inputEnd > i + 1 &&
					info.mask >>> 16 !== infos[inputEnd - 1]!.mask >>> 16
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
				);
				// A match consumes its input even if a nested lookup does nothing.
				// Expansion adds slots. Deleted glyphs stay in place until compaction.
				i = inputEnd - 1 + (infos.length - before);
				break;
			}
		}
	}
}

function applyReverseChainingSingleSubstLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: ReverseChainingSingleSubstLookup,
	added?: SetDigest,
	featureMask = 0,
): void {
	const props = lookupProps(lookup);
	const infos = buffer.infos;
	const subtables = lookup.subtables;
	const digest = lookup.digest;
	// Process in reverse order
	for (let i = infos.length - 1; i >= 0; i--) {
		const info = infos[i];
		if (!info) continue;
		if (!maySubstitute(info, digest, featureMask)) continue;
		if (props && shouldSkipGlyph(font, info.glyphId, props)) continue;

		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			const coverageIndex = subtable.coverage.get(info.glyphId);
			if (coverageIndex === null) continue;

			// Check backtrack (glyphs after current in reverse order)
			let backtrackMatch = true;
			let backtrackPos = i + 1;
			const backtrackCoverages = subtable.backtrackCoverages;
			for (let b = 0; b < backtrackCoverages.length; b++) {
				const backCov = backtrackCoverages[b]!;
				while (
					backtrackPos < infos.length &&
					shouldSkipGlyph(font, infos[backtrackPos]?.glyphId, props)
				) {
					backtrackPos++;
				}
				if (
					backtrackPos >= infos.length ||
					backCov.get(infos[backtrackPos]?.glyphId) === null
				) {
					backtrackMatch = false;
					break;
				}
				backtrackPos++;
			}
			if (!backtrackMatch) continue;

			// Check lookahead (glyphs before current)
			let lookaheadMatch = true;
			let lookaheadPos = i - 1;
			const lookaheadCoverages = subtable.lookaheadCoverages;
			for (let l = 0; l < lookaheadCoverages.length; l++) {
				const lookCov = lookaheadCoverages[l]!;
				while (
					lookaheadPos >= 0 &&
					shouldSkipGlyph(font, infos[lookaheadPos]?.glyphId, props)
				) {
					lookaheadPos--;
				}
				if (
					lookaheadPos < 0 ||
					lookCov.get(infos[lookaheadPos]?.glyphId) === null
				) {
					lookaheadMatch = false;
					break;
				}
				lookaheadPos--;
			}
			if (!lookaheadMatch) continue;

			// Apply substitution
			const substitute = subtable.substituteGlyphIds[coverageIndex];
			if (substitute !== undefined) {
				info.glyphId = substitute;
				added?.add(info.glyphId);
			}
			break;
		}
	}
}

// Note: Extension lookups (Type 7) are unwrapped during parsing,
// so no applyExtensionGsubLookup function is needed at runtime.

/** Match Context Format 1 - glyph-based rules */
function matchContextFormat1(
	font: Font,
	buffer: GlyphBuffer,
	startIndex: number,
	subtable: ContextSubstFormat1,
	lookupFlag: number,
): SequenceLookupRecord[] | null {
	const firstGlyph = buffer.infos[startIndex]?.glyphId;
	const coverageIndex = subtable.coverage.get(firstGlyph);
	if (coverageIndex === null) return null;

	const ruleSet = subtable.ruleSets[coverageIndex];
	if (!ruleSet) return null;

	for (let r = 0; r < ruleSet.length; r++) {
		const rule = ruleSet[r]!;
		if (
			matchGlyphSequence(
				font,
				buffer,
				startIndex + 1,
				rule.inputSequence,
				lookupFlag,
			)
		) {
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
): SequenceLookupRecord[] | null {
	const firstGlyph = buffer.infos[startIndex]?.glyphId;
	const coverageIndex = subtable.coverage.get(firstGlyph);
	if (coverageIndex === null) return null;

	const firstClass = subtable.classDef.get(firstGlyph);
	const classRuleSet = subtable.classRuleSets[firstClass];
	if (!classRuleSet) return null;

	for (let r = 0; r < classRuleSet.length; r++) {
		const rule = classRuleSet[r]!;
		if (
			matchClassSequence(
				font,
				buffer,
				startIndex + 1,
				rule.inputClasses,
				subtable.classDef,
				lookupFlag,
			)
		) {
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
): boolean {
	const infos = buffer.infos;
	const coverages = subtable.coverages;
	if (!lookupFlag && !buffer.ligatureComponents) {
		if (startIndex + coverages.length > infos.length) return false;
		for (let c = 0; c < coverages.length; c++)
			if (coverages[c]!.get(infos[startIndex + c]!.glyphId) === null)
				return false;
		return true;
	}
	let pos = startIndex;
	for (let c = 0; c < coverages.length; c++) {
		const coverage = coverages[c]!;
		while (
			lookupFlag &&
			pos < infos.length &&
			shouldSkipGlyph(font, infos[pos]?.glyphId, lookupFlag)
		) {
			pos++;
		}
		if (pos >= infos.length) return false;
		if (
			coverage.get(infos[pos]?.glyphId) === null ||
			!sameInputComponent(buffer, startIndex, pos)
		)
			return false;
		pos++;
	}
	return true;
}

/** Match Chaining Context Format 1 - glyph-based rules */
function matchChainingFormat1(
	font: Font,
	buffer: GlyphBuffer,
	startIndex: number,
	subtable: ChainingContextFormat1,
	lookupFlag: number,
	skipZwnj = true,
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

		// Check input (excluding first glyph which is in coverage)
		if (
			!matchGlyphSequence(
				font,
				buffer,
				startIndex + 1,
				rule.inputSequence,
				lookupFlag,
			)
		) {
			continue;
		}

		// Find where input sequence ends
		let inputEnd = startIndex + 1;
		for (let i = 0; i < rule.inputSequence.length; i++) {
			while (
				inputEnd < buffer.infos.length &&
				shouldSkipGlyph(font, buffer.infos[inputEnd]?.glyphId, lookupFlag)
			) {
				inputEnd++;
			}
			inputEnd++;
		}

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
	while (back >= 0 && shouldSkipGlyph(font, infos[back]!.glyphId, lookupFlag))
		back--;
	const previous = back >= 0 ? infos[back] : undefined;
	const backClass =
		previous && !isContextJoiner(previous.codepoint, skipZwnj)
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
): number {
	const infos = buffer.infos;
	// Both GSUB and GPOS already filtered the target. Only subsequent
	// inputs can skip glyphs or belong to a different ligature component.
	const inputCoverages = subtable.inputCoverages;
	const first = infos[startIndex];
	if (!first || !inputCoverages[0]?.covers(first.glyphId)) return 0;
	let inputPos = startIndex + 1;
	for (let i = 1; i < inputCoverages.length; i++) {
		while (
			lookupFlag &&
			inputPos < infos.length &&
			shouldSkipGlyph(font, infos[inputPos]!.glyphId, lookupFlag)
		)
			inputPos++;
		if (
			inputPos >= infos.length ||
			!inputCoverages[i]!.covers(infos[inputPos]!.glyphId) ||
			!sameInputComponent(buffer, startIndex, inputPos)
		)
			return 0;
		inputPos++;
	}

	// The same skip rules apply on either side of the matched input.
	// Check coverage before skipping a joiner so explicit matches win.
	for (let step = -1; step <= 1; step += 2) {
		const coverages =
			step < 0 ? subtable.backtrackCoverages : subtable.lookaheadCoverages;
		let pos = step < 0 ? startIndex - 1 : inputPos;
		for (let i = 0; i < coverages.length; ) {
			if (pos < 0 || pos >= infos.length) return 0;
			const info = infos[pos]!;
			pos += step;
			if (lookupFlag && shouldSkipGlyph(font, info.glyphId, lookupFlag))
				continue;
			if (coverages[i]!.covers(info.glyphId)) i++;
			else if (
				!isContextJoiner(info.codepoint, skipZwnj) ||
				!isHiddenControl(font, info)
			)
				return 0;
		}
	}
	return inputPos;
}

function applyNestedLookups(
	font: Font,
	buffer: GlyphBuffer,
	startIndex: number,
	lookupRecords: Array<{ sequenceIndex: number; lookupListIndex: number }>,
	plan: ShapePlan,
	added?: SetDigest,
	parentProps = 0,
	featureMask = 0,
): void {
	const table = plan[nestedLookups]?.gsub;
	const indexed = table ? layoutLookups(table) : null;
	for (const record of lookupRecords) {
		const lookup = indexed
			? indexed.get(record.lookupListIndex)
			: plan.gsubLookupMap.get(record.lookupListIndex)?.lookup;
		let pos = startIndex;
		for (let n = 0; n < record.sequenceIndex && pos < buffer.length; n++) {
			do {
				pos++;
			} while (
				pos < buffer.length &&
				(buffer.isDeleted(pos) ||
					(parentProps &&
						shouldSkipGlyph(font, buffer.infos[pos]!.glyphId, parentProps)))
			);
		}
		const info = buffer.infos[pos];
		if (
			!info ||
			!lookup ||
			buffer.isDeleted(pos) ||
			shouldSkipGlyph(font, info.glyphId, lookupProps(lookup))
		)
			continue;
		if (lookup.type === GsubLookupType.Single) {
			const replacement = applySingleSubst(lookup, info.glyphId);
			if (replacement !== null) {
				info.glyphId = replacement;
				added?.add(replacement);
			}
		} else if (lookup.type === GsubLookupType.Multiple) {
			applyMultipleSubstLookup(font, buffer, lookup, added, 0, pos);
		} else if (lookup.type === GsubLookupType.Ligature) {
			applyLigatureSubstLookup(
				font,
				buffer,
				lookup,
				added,
				featureMask,
				pos,
				false,
				plan.script === devaTag,
			);
		}
	}
}

// Context always skips an implicit ZWJ. Only GPOS and automatic
// GSUB features may also skip an implicit ZWNJ.
function isContextJoiner(cp: number, skipZwnj: boolean): boolean {
	return cp === 0x200d || (skipZwnj && cp === 0x200c);
}

// GPOS application

// Check for zero-width characters after substitution. Their final handling
// must wait until after pair and mark positioning.
// A GSUB ligature can start with a joiner. Its replacement is visible and
// can itself be an attachment target.
function isHiddenControl(font: Font, info: GlyphInfo): boolean {
	return (
		info.codepoint >= 0x200b &&
		info.codepoint <= 0x200d &&
		info.glyphId === font.glyphId(info.codepoint)
	);
}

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
		if (checkMarks) flags |= fallbackMarkBit(cp);
		if (cp >= 0x200b) {
			if (cp <= 0x200d) flags |= PositionFlags.HasIgnorables;
			else if (cp === 0x3000 && !info.glyphId) {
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
function classOf(font: Font, glyphId: GlyphId, classes: GlyphClasses) {
	return classes?.get(glyphId) ?? getGlyphClass(font.gdef, glyphId);
}

// A child mark may be positioned before another lookup moves its parent.
// Allocate the links only when a stack actually forms. Zero means no parent.
interface MarkAttachments {
	indices: number[];
	parents?: Int32Array;
	spacing?: boolean;
	manualBases?: Int32Array;
}

function applyGpos(
	font: Font,
	buffer: GlyphBuffer,
	plan: ShapePlan,
	hasIgnorables = false,
	substitutions?: SetDigest,
	markDelta?: VariationDelta,
): void {
	// Index bases while building the lookup digest. Allocate only when
	// the first mark appears. A non-mark always has a negative base index.
	const infos = buffer.infos;
	const len = infos.length;
	// GSUB adds every replacement, including nested and multiple substitutions.
	// A removed glyph can only cause an extra check. AAT and runs without
	// GSUB build their own filter from the final IDs.
	const bufferDigest = substitutions ?? SetDigest.forBuffer(len);
	const glyphClasses = font.gdef?.glyphClassDef;
	const classes = classIndex(glyphClasses, len),
		firstClass = classes ? glyphClasses![classStart] : 0;
	let baseIndexArray = _emptyBaseIndex;
	let manualBases: Int32Array | undefined;
	let lastJoiner = -1;
	let spacingMarks = false;
	let hasLigature = false;
	const zeroMarks = plan.script === myanmarTag;
	let lastBase = -1,
		lastMark = -2;
	let attachments: MarkAttachments | undefined;
	for (let i = 0; i < len; i++) {
		const id = infos[i]!.glyphId;
		if (!substitutions) bufferDigest.add(id);
		if (!glyphClasses) continue;
		if (hasIgnorables && isHiddenControl(font, infos[i]!)) {
			if (
				infos[i]!.codepoint === 0x200d &&
				glyphClasses.get(id) !== GlyphClass.Mark
			)
				lastJoiner = i;
			continue;
		}
		const cls = classes
			? (classes[id - firstClass] ?? 0)
			: glyphClasses.get(id);
		if (cls === GlyphClass.Mark) {
			if (zeroMarks) buffer.positions[i]!.xAdvance = 0;
			else if (!spacingMarks && buffer.positions[i]!.xAdvance)
				spacingMarks = true;
			if (lastMark < 0) baseIndexArray = new Int32Array(len).fill(-1);
			baseIndexArray[i] = lastBase;
			if (lastJoiner > lastBase) manualBases ??= baseIndexArray.slice();
			if (manualBases) manualBases[i] = lastJoiner > lastBase ? -1 : lastBase;

			// Keep candidates across controls until the lookup policy is known.
			if (
				lastMark === i - 1 ||
				(hasIgnorables &&
					lastMark > lastBase &&
					isHiddenControl(font, infos[i - 1]!))
			) {
				attachments ??= { indices: [] };
				attachments.indices.push(i);
			}
			lastMark = i;
		} else if (cls === GlyphClass.Ligature) {
			hasLigature = true;
			lastBase = i;
		} else if (cls === 0 || cls === GlyphClass.Base) lastBase = i;
	}
	if (attachments && manualBases) attachments.manualBases = manualBases;
	if (attachments && spacingMarks && plan.direction === "ltr")
		attachments.spacing = true;
	const hasMarks = lastMark >= 0;
	const lookups = plan.gposLookups;
	for (let i = 0; i < lookups.length; i++) {
		const entry = lookups[i]!;
		if (
			(!attachments && entry.lookup.type === GposLookupType.MarkToMark) ||
			(!hasMarks && entry.lookup.type === GposLookupType.MarkToBase) ||
			((!hasMarks || !hasLigature) &&
				entry.lookup.type === GposLookupType.MarkToLigature)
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

		applyGposLookup(
			font,
			buffer,
			entry.lookup,
			plan,
			glyphClasses,
			entry.joinerPolicy === JoinerPolicy.Block && manualBases
				? manualBases
				: baseIndexArray,
			hasMarks,
			-1,
			0,
			attachments,
			hasIgnorables,
			markDelta,
		);
	}
	const parents = attachments?.parents;
	if (parents) {
		// Each parent precedes its child. A single forward pass resolves
		// chains of any depth without recursion.
		const indices = attachments!.indices;
		const advances = attachments!.spacing ? new Float64Array(len) : undefined;
		const count = advances ? len : indices.length;
		for (let j = 0; j < count; j++) {
			// Only spacing marks can advance the pen between two anchors.
			if (advances && j)
				advances[j] = advances[j - 1]! + buffer.positions[j - 1]!.xAdvance;
			const i = advances ? j : indices[j]!;
			const parent = parents[i]! - 1;
			if (parent < 0) continue;
			const pos = buffer.positions[i]!;
			const anchor = buffer.positions[parent]!;
			pos.xOffset += anchor.xOffset;
			if (advances) pos.xOffset -= advances[i]! - advances[parent]!;
			pos.yOffset += anchor.yOffset;
		}
	}
}

// Empty placeholder for non-mark text to avoid allocation
const _emptyBaseIndex = new Int32Array(0);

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
	attachments?: MarkAttachments,
	hasIgnorables = true,
	markDelta?: VariationDelta,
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
			);
			break;
		// Extension (type 9) is unwrapped during parsing - no runtime case needed
	}
}

// With no marks, a lookup can still exclude base glyphs and ligatures.
function needsPositionFilter(
	font: Font,
	flag: number,
	hasMarks: boolean,
): boolean {
	return (
		flag !== 0 &&
		(hasMarks ||
			!!(flag & (LookupFlag.IgnoreBaseGlyphs | LookupFlag.IgnoreLigatures))) &&
		font.gdef !== null
	);
}

function applySinglePosLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: SinglePosLookup,
	hasMarks: boolean,
	target = -1,
	delta?: VariationDelta,
): void {
	const infos = buffer.infos;
	const positions = buffer.positions;
	const len = target < 0 ? infos.length : target + 1;
	const digest = lookup.digest;
	const subtables = lookup.subtables;

	// The parent lookup already checked a nested target.
	const needsSkip =
		target < 0 && needsPositionFilter(font, lookup.flag, hasMarks);

	// Optimized fast path: single subtable format 1 (common case)
	if (subtables.length === 1 && !needsSkip && !delta) {
		const subtable = subtables[0]!;
		if (subtable.format === 1 && subtable.value) {
			const value = subtable.value;
			const hasX = value.xPlacement !== undefined && value.xPlacement !== 0;
			const hasY = value.yPlacement !== undefined && value.yPlacement !== 0;
			const hasXAdv = value.xAdvance !== undefined && value.xAdvance !== 0;
			const hasYAdv = value.yAdvance !== undefined && value.yAdvance !== 0;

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
			if (value) adjustPosition(pos, value, delta);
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
): void {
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
			(infos[j]!.codepoint === 0x200d ||
				infos[j]!.codepoint === 0x200c ||
				shouldSkipGlyph(font, infos[j]!.glyphId, lookupProps(lookup)))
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
			);
		return;
	}

	// Join controls never participate in adjacent-pair positioning.
	const needsSkip =
		needsPositionFilter(font, lookup.flag, hasMarks) ||
		(hasIgnorables &&
			infos.some(
				(info) => info.codepoint === 0x200d || info.codepoint === 0x200c,
			));
	if (!needsSkip) {
		// A specific pair overrides the class matrix, even for a zero advance.
		const first = subtables[0];
		const second = subtables[1];
		if (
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
			applyPairSubtables(
				subtables,
				info1.glyphId,
				info2.glyphId,
				pos1,
				pos2,
				delta,
			);
		}
		return;
	}

	// A glyph needs filtering only if it can start a pair or finish one.
	// Skipped glyphs leave a pending pair open. An eligible glyph ends it
	// even if it cannot start another pair.
	const props = lookupProps(lookup);
	const gdef = props ? font.gdef : null;

	let left = -1;
	for (let right = 0; right < len; right++) {
		const info = infos[right]!;
		const startsPair = digest.mayHave(info.glyphId);
		if (left < 0 && !startsPair) continue;
		if (info.codepoint === 0x200c || info.codepoint === 0x200d) continue;
		if (gdef && skipClass(gdef, info.glyphId, props)) continue;
		if (left >= 0) {
			const glyphId = infos[left]!.glyphId;
			applyPairSubtables(
				subtables,
				glyphId,
				info.glyphId,
				positions[left]!,
				positions[right]!,
				delta,
			);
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
): void {
	const infos = buffer.infos;
	const positions = buffer.positions;
	const len = infos.length;
	const digest = lookup.digest;

	const subtables = lookup.subtables;
	// Helper to apply cursive positioning between glyphs at i and j
	const applyCursive = (i: number, j: number) => {
		const info1 = infos[i]!;
		const info2 = infos[j]!;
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

			const pos2 = positions[j];
			if (pos2) {
				pos2.yOffset = exitAnchor.yCoordinate - entryAnchor.yCoordinate;
				if (delta) pos2.yOffset += anchorYDelta(exitAnchor, entryAnchor, delta);
			}

			break;
		}
	};

	if (target >= 0) {
		let j = target + 1;
		while (
			j < len &&
			(infos[j]!.codepoint === 0x200d ||
				infos[j]!.codepoint === 0x200c ||
				shouldSkipGlyph(font, infos[j]!.glyphId, lookupProps(lookup)))
		)
			j++;
		if (j < len) applyCursive(target, j);
		return;
	}

	const needsSkip = needsPositionFilter(font, lookup.flag, hasMarks);
	if (!needsSkip) {
		for (let i = 0; i < len - 1; i++) {
			applyCursive(i, i + 1);
		}
		return;
	}

	// OPTIMIZED PATH: With skip markers
	const skip = precomputeSkipMarkers(font, buffer, lookupProps(lookup));
	const nextNonSkip = buildNextNonSkipArray(skip, len);

	for (let i = 0; i < len - 1; i++) {
		if (skip[i]) continue;

		const j = nextNonSkip[i];
		if (j < 0) break;

		applyCursive(i, j);
	}
}

function applyMarkBasePosLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: MarkBasePosLookup,
	baseIndexArray: Int16Array | Int32Array,
	direction: "ltr" | "rtl",
	target = -1,
	attachments?: MarkAttachments,
	delta?: VariationDelta,
): void {
	const props = lookupProps(lookup);
	const gdef = props ? font.gdef : null;
	const digest = lookup.digest;
	const infos = buffer.infos;
	const positions = buffer.positions;
	let subtables: typeof lookup.subtables | undefined;

	const end = target < 0 ? infos.length : target + 1;
	for (let i = target < 0 ? 0 : target; i < end; i++) {
		const markInfo = infos[i];
		if (!markInfo) continue;

		// Use pre-computed base index for O(1) lookup instead of O(n) backward scan
		const baseIndex = baseIndexArray[i];
		if (baseIndex < 0) continue;

		// Fast digest check before expensive glyph class lookup
		if (!digest.mayHave(markInfo.glyphId)) continue;

		if (gdef && skipMark(gdef, markInfo.glyphId, props)) continue;

		const baseInfo = infos[baseIndex];
		if (!baseInfo) continue;

		subtables ??= lookup.subtables;
		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			const markCoverageIndex = subtable.markCoverage.get(markInfo.glyphId);
			if (markCoverageIndex === null) continue;
			const baseCoverageIndex = subtable.baseCoverage.get(baseInfo.glyphId);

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

			markPos.xOffset = baseAnchor.xCoordinate - markAnchor.xCoordinate;
			markPos.yOffset = baseAnchor.yCoordinate - markAnchor.yCoordinate;
			if (delta) adjustMarkAnchor(markPos, baseAnchor, markAnchor, delta);
			if (attachments?.spacing && i > baseIndex + 1) {
				attachments.parents ??= new Int32Array(infos.length);
				attachments.parents[i] = baseIndex + 1;
			} else {
				if (attachments?.parents) attachments.parents[i] = 0;
				markPos.xOffset +=
					basePos.xOffset - (direction === "ltr" ? basePos.xAdvance : 0);
				markPos.yOffset += basePos.yOffset;
			}
			markPos.xAdvance = 0;
			markPos.yAdvance = 0;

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
	attachments?: MarkAttachments,
	delta?: VariationDelta,
): void {
	const props = lookupProps(lookup);
	const gdef = props ? font.gdef : null;
	const digest = lookup.digest;
	const infos = buffer.infos;
	const positions = buffer.positions;
	let subtables: typeof lookup.subtables | undefined;

	const end = target < 0 ? infos.length : target + 1;
	for (let i = target < 0 ? 0 : target; i < end; i++) {
		const markInfo = infos[i];
		if (!markInfo) continue;

		// Use pre-computed base index for O(1) lookup
		const ligIndex = baseIndexArray[i];
		if (ligIndex < 0) continue;

		// Fast digest check before expensive glyph class lookup
		if (!digest.mayHave(markInfo.glyphId)) continue;

		if (gdef && skipMark(gdef, markInfo.glyphId, props)) continue;

		const ligInfo = infos[ligIndex];
		if (!ligInfo) continue;

		// Must be a ligature
		if (classOf(font, ligInfo.glyphId, glyphClasses) !== GlyphClass.Ligature)
			continue;

		// Decode the anchors only when a covered mark follows a ligature.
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

			// A following mark belongs to the last component of the ligature.
			const component = ligAttach.componentRecords.at(
				buffer.ligatureComponents?.get(markInfo) ?? -1,
			);
			if (!component) continue;

			const ligAnchor = component.ligatureAnchors[markRecord.markClass];
			if (!ligAnchor) continue;

			const markAnchor = markRecord.markAnchor;
			const markPos = positions[i];
			const ligPos = positions[ligIndex];
			if (!markPos || !ligPos) continue;

			markPos.xOffset = ligAnchor.xCoordinate - markAnchor.xCoordinate;
			markPos.yOffset = ligAnchor.yCoordinate - markAnchor.yCoordinate;
			if (delta) adjustMarkAnchor(markPos, ligAnchor, markAnchor, delta);
			if (attachments?.spacing && i > ligIndex + 1) {
				attachments.parents ??= new Int32Array(infos.length);
				attachments.parents[i] = ligIndex + 1;
			} else {
				if (attachments?.parents) attachments.parents[i] = 0;
				markPos.xOffset +=
					ligPos.xOffset - (direction === "ltr" ? ligPos.xAdvance : 0);
				markPos.yOffset += ligPos.yOffset;
			}
			markPos.xAdvance = 0;
			markPos.yAdvance = 0;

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
	attachments?: MarkAttachments,
	delta?: VariationDelta,
	blockJoiner = false,
): void {
	const props = lookupProps(lookup);
	const gdef = props ? font.gdef : null;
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
		if (!mark1Info) continue;

		// Fast digest check before expensive glyph class lookup
		if (!digest.mayHave(mark1Info.glyphId)) continue;

		if (
			!indices &&
			classOf(font, mark1Info.glyphId, glyphClasses) !== GlyphClass.Mark
		)
			continue;
		if (filter === undefined)
			filter = gdef?.markGlyphSets?.[markSetCoverage]?.(props >>> 16) ?? null;
		if (
			filter
				? !filter.covers(mark1Info.glyphId)
				: gdef && skipMark(gdef, mark1Info.glyphId, props)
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
					classOf(font, prev.glyphId, glyphClasses) !== GlyphClass.Mark
				) {
					mark2Index = -1;
					break;
				}
				continue;
			}
			if (
				!prev ||
				((!indices || mark2Index !== i - 1) &&
					classOf(font, prev.glyphId, glyphClasses) !== GlyphClass.Mark)
			) {
				mark2Index = -1;
				break;
			}
			if (
				filter
					? filter.covers(prev.glyphId)
					: !gdef || !skipMark(gdef, prev.glyphId, props)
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
	attachments?: MarkAttachments,
	markDelta?: VariationDelta,
): void {
	const props = lookupProps(lookup);
	const infos = buffer.infos;

	const digest = lookup.digest;
	let subtables: typeof lookup.subtables | undefined;

	const end = target < 0 ? infos.length : target + 1;
	for (let i = target < 0 ? 0 : target; i < end; i++) {
		const info = infos[i];
		if (!info) continue;
		// Fast digest check before expensive Coverage lookup
		if (!digest.mayHave(info.glyphId)) continue;
		if (props && shouldSkipGlyph(font, info.glyphId, props)) continue;

		subtables ??= lookup.subtables;
		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			let lookupRecords: PosLookupRecord[] | null = null;

			if (subtable.format === 1) {
				lookupRecords = matchContextPosFormat1(
					font,
					buffer,
					i,
					subtable,
					props,
				);
			} else if (subtable.format === 2) {
				lookupRecords = matchContextPosFormat2(
					font,
					buffer,
					i,
					subtable,
					props,
				);
			} else if (subtable.format === 3) {
				if (matchContextFormat3(font, buffer, i, subtable, props)) {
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
				);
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
	attachments?: MarkAttachments,
	markDelta?: VariationDelta,
): void {
	const props = lookupProps(lookup);
	const gdef = filteringGdef(font, props);
	const infos = buffer.infos;

	const { digest, subtables: all } = lookup;
	const indexMap = target < 0 ? candidates(lookup) : null;

	const end = target < 0 ? infos.length : target + 1;
	for (let i = target < 0 ? 0 : target; i < end; i++) {
		const info = infos[i];
		if (!info) continue;
		// Fast digest check before expensive Coverage lookup
		if (!digest.mayHave(info.glyphId)) continue;
		if (gdef && skipClass(gdef, info.glyphId, props)) continue;

		const subtables = indexMap
			? applicable(indexMap, lookup, info.glyphId)
			: all;
		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			let inputEnd = i + 1;
			let lookupRecords: PosLookupRecord[] | null = null;

			if (subtable.format === 1) {
				lookupRecords = matchChainingFormat1(font, buffer, i, subtable, props);
			} else if (subtable.format === 2) {
				lookupRecords = matchChainingFormat2(font, buffer, i, subtable, props);
			} else if (subtable.format === 3) {
				inputEnd = chainingInputEnd(font, buffer, i, subtable, props);
				if (!inputEnd) continue;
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
				);
				i = inputEnd - 1;
				break;
			}
		}
	}
}

/** Match Context Pos Format 1 - glyph-based rules */
function matchContextPosFormat1(
	font: Font,
	buffer: GlyphBuffer,
	startIndex: number,
	subtable: ContextPosFormat1,
	lookupFlag: number,
): PosLookupRecord[] | null {
	const firstGlyph = buffer.infos[startIndex]?.glyphId;
	const coverageIndex = subtable.coverage.get(firstGlyph);
	if (coverageIndex === null) return null;

	const ruleSet = subtable.ruleSets[coverageIndex];
	if (!ruleSet) return null;

	for (let r = 0; r < ruleSet.length; r++) {
		const rule = ruleSet[r]!;
		if (
			matchGlyphSequence(
				font,
				buffer,
				startIndex + 1,
				rule.inputSequence,
				lookupFlag,
			)
		) {
			return rule.lookupRecords;
		}
	}
	return null;
}

/** Match Context Pos Format 2 - class-based rules */
function matchContextPosFormat2(
	font: Font,
	buffer: GlyphBuffer,
	startIndex: number,
	subtable: ContextPosFormat2,
	lookupFlag: number,
): PosLookupRecord[] | null {
	const firstGlyph = buffer.infos[startIndex]?.glyphId;
	const coverageIndex = subtable.coverage.get(firstGlyph);
	if (coverageIndex === null) return null;

	const firstClass = subtable.classDef.get(firstGlyph);
	const classRuleSet = subtable.classRuleSets[firstClass];
	if (!classRuleSet) return null;

	for (let r = 0; r < classRuleSet.length; r++) {
		const rule = classRuleSet[r]!;
		if (
			matchClassSequence(
				font,
				buffer,
				startIndex + 1,
				rule.inputClasses,
				subtable.classDef,
				lookupFlag,
			)
		) {
			return rule.lookupRecords;
		}
	}
	return null;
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
	attachments?: MarkAttachments,
	markDelta?: VariationDelta,
): void {
	// A sequence index counts matched input glyphs, excluding skipped marks.
	const table = plan[nestedLookups]?.gpos;
	const indexed = table ? layoutLookups(table) : null;
	for (const record of lookupRecords) {
		const lookup = indexed
			? indexed.get(record.lookupListIndex)
			: plan.gposLookupMap.get(record.lookupListIndex)?.lookup;
		if (!lookup) continue;
		let pos = startIndex;
		for (let n = 0; n < record.sequenceIndex && pos < buffer.length; n++) {
			do {
				pos++;
			} while (
				pos < buffer.length &&
				shouldSkipGlyph(font, buffer.infos[pos]!.glyphId, parentFlag)
			);
		}
		const target = buffer.infos[pos];
		if (!target || shouldSkipGlyph(font, target.glyphId, lookupProps(lookup)))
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
	font: Font,
	buffer: GlyphBuffer,
	startPos: number,
	glyphs: GlyphId[],
	lookupFlag: number,
	context = false,
	skipZwnj = true,
): boolean {
	let pos = startPos;
	for (let g = 0; g < glyphs.length; g++) {
		const glyph = glyphs[g]!;
		while (
			pos < buffer.infos.length &&
			(shouldSkipGlyph(font, buffer.infos[pos]?.glyphId, lookupFlag) ||
				(context &&
					isContextJoiner(buffer.infos[pos]!.codepoint, skipZwnj) &&
					glyph !== buffer.infos[pos]!.glyphId &&
					isHiddenControl(font, buffer.infos[pos]!)))
		) {
			pos++;
		}
		if (pos >= buffer.infos.length) return false;
		if (buffer.infos[pos]?.glyphId !== glyph) return false;
		if (!context && !sameInputComponent(buffer, startPos - 1, pos))
			return false;
		pos++;
	}
	return true;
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
			(shouldSkipGlyph(font, infos[pos]?.glyphId, lookupFlag) ||
				(isContextJoiner(infos[pos]!.codepoint, skipZwnj) &&
					glyph !== infos[pos]!.glyphId &&
					isHiddenControl(font, infos[pos]!)))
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
): number {
	const infos = buffer.infos;
	let pos = startPos;
	for (let c = 0; c < classes.length; c++) {
		const cls = classes[c]!;
		while (
			pos < infos.length &&
			(shouldSkipGlyph(font, infos[pos]?.glyphId, lookupFlag) ||
				(context &&
					isContextJoiner(infos[pos]!.codepoint, skipZwnj) &&
					classDef.get(infos[pos]!.glyphId) !== cls &&
					isHiddenControl(font, infos[pos]!)))
		) {
			pos++;
		}
		if (pos >= infos.length) return -1;
		if (classDef.get(infos[pos]?.glyphId) !== cls) return -1;
		if (!context && !sameInputComponent(buffer, startPos - 1, pos)) return -1;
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
			(shouldSkipGlyph(font, infos[pos]?.glyphId, lookupFlag) ||
				(isContextJoiner(infos[pos]!.codepoint, skipZwnj) &&
					classDef.get(infos[pos]!.glyphId) !== cls &&
					isHiddenControl(font, infos[pos]!)))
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
	glyphId: GlyphId,
	lookupFlag: number,
): boolean {
	const gdef = filteringGdef(font, lookupFlag);
	return gdef ? skipClass(gdef, glyphId, lookupFlag) : false;
}

// Only ignore flags, mark filters and attachment types need glyph classes.
function filteringGdef(font: Font, props: number) {
	return props & 0xff1e ? font.gdef : null;
}

function skipClass(
	gdef: GdefTable,
	glyphId: GlyphId,
	lookupFlag: number,
): boolean {
	const glyphClass = gdef.glyphClassDef.get(glyphId);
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

function applyMorx(font: Font, buffer: GlyphBuffer): void {
	const morx = font.morx;
	if (!morx) return;

	const chains = morx.chains;
	for (let c = 0; c < chains.length; c++) {
		const chain = chains[c]!;
		const chainSubtables = chain.subtables;
		for (let s = 0; s < chainSubtables.length; s++) {
			const subtable = chainSubtables[s]!;
			// Apply if subFeatureFlags match (default: all enabled)
			if ((chain.defaultFlags & subtable.subFeatureFlags) === 0) continue;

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
						if (replacement !== null) {
							info.glyphId = replacement;
						}
					}
					break;
				}

				case MorxSubtableType.Rearrangement:
					// Rearrangement (Type 0) - reorder glyphs
					processRearrangement(
						subtable as MorxRearrangementSubtable,
						buffer.infos,
					);
					break;

				case MorxSubtableType.Contextual:
					// Contextual substitution (Type 1)
					processContextual(subtable as MorxContextualSubtable, buffer.infos);
					break;

				case MorxSubtableType.Ligature: {
					// Ligature (Type 2)
					const newInfos = processLigature(
						subtable as MorxLigatureSubtable,
						buffer.infos,
					);
					// Update buffer with new infos (may be shorter due to ligatures)
					if (newInfos.length !== buffer.infos.length) {
						buffer.initFromInfos(newInfos);
					}
					break;
				}

				case MorxSubtableType.Insertion: {
					// Insertion (Type 5)
					const newInfos = processInsertion(
						subtable as MorxInsertionSubtable,
						buffer.infos,
					);
					// Update buffer with new infos (may be longer due to insertions)
					if (newInfos.length !== buffer.infos.length) {
						buffer.initFromInfos(newInfos);
					}
					break;
				}
			}
		}
	}

	// Non-contextual subtables substitute the deleted glyph (0xFFFF) to hide
	// glyphs from later subtables (state machines class it as deleted and pass
	// through); drop the survivors from the shaped output.
	const infos = buffer.infos;
	let hasDeleted = false;
	for (let i = 0; i < infos.length; i++) {
		if (infos[i]!.glyphId === MORX_DELETED_GLYPH) {
			hasDeleted = true;
			break;
		}
	}
	if (hasDeleted) {
		buffer.initFromInfos(
			infos.filter((info) => info.glyphId !== MORX_DELETED_GLYPH),
		);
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
	matchContextPosFormat1,
	matchContextPosFormat2,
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
