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
import type { Font } from "../font/font.ts";
import { type GdefTable, getGlyphClass } from "../font/tables/gdef.ts";
import {
	type AnyGposLookup,
	applyKerningDirect,
	type CursivePosLookup,
	classAdvances,
	GposLookupType,
	type MarkBasePosLookup,
	type MarkLigaturePosLookup,
	type MarkMarkPosLookup,
	type PairPosLookup,
	type SinglePosLookup,
} from "../font/tables/gpos.ts";
import type {
	ChainingContextPosFormat1,
	ChainingContextPosFormat2,
	ChainingContextPosLookup,
	ContextPosFormat1,
	ContextPosFormat2,
	ContextPosFormat3,
	ContextPosLookup,
	PosLookupRecord,
} from "../font/tables/gpos-contextual.ts";
import { baseRows } from "../font/tables/gpos-mark.ts";
import {
	type AlternateSubstLookup,
	type AnyGsubLookup,
	applySingleSubst,
	type ChainingContextSubstLookup,
	type ContextSubstLookup,
	GsubLookupType,
	type LigatureSubstLookup,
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
import type { ClassDef } from "../layout/structures/class-def.ts";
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
import { getMirror } from "../unicode/bidi.ts";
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
	applyFallbackMarkPositioning,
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

// Direct-mapped Unicode caches share storage across fonts. Verify the full
// key on every read so code points 512 apart cannot reuse one another's value.
const mirrors = new Uint32Array(512),
	mirrorKeys = new Uint32Array(512);
const markKeys = new Uint32Array(512),
	markValues = new Uint8Array(512);
function mirrorCached(cp: number): number {
	if (!Number.isInteger(cp)) return getMirror(cp);
	const slot = cp & 511;
	if (mirrorKeys[slot] !== cp) {
		mirrors[slot] = getMirror(cp);
		mirrorKeys[slot] = cp;
	}
	return mirrors[slot]!;
}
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

	const classes = classesForFont(font);
	for (let i = 0; i < buffer.infos.length; i++) {
		const info = buffer.infos[i];
		if (!info) continue;
		const id = info.glyphId;
		if (skipClass(gdef, id, getCachedGlyphClass(font, id, classes), lookupFlag))
			markers[i] = 1;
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
function signClass(cp: number, myanmar: boolean): number {
	if (myanmar)
		return cp === 0x1037 ? 7 : cp === 0x1039 || cp === 0x103a ? 9 : 0;
	if (cp === 0x93c) return 7;
	if (cp === 0x94d) return 9;
	return cp >= 0x951 && cp <= 0x954 ? getCombiningClass(cp) : 0;
}

function orderCombiningSigns(
	buffer: UnicodeBuffer,
	myanmar: boolean,
): Pick<UnicodeBuffer, "codepoints" | "clusters"> {
	const { codepoints, clusters } = buffer;
	let result: Pick<UnicodeBuffer, "codepoints" | "clusters"> | undefined;
	let start = 0,
		prev = 0;
	for (let i = 0; i < codepoints.length; i++) {
		const rank = signClass(codepoints[i]!, myanmar);
		if (!rank) start = i + 1;
		else if (rank < prev) {
			let end = i + 1;
			while (end < codepoints.length && signClass(codepoints[end]!, myanmar))
				end++;
			result ??= { codepoints: codepoints.slice(), clusters: clusters.slice() };
			let at = start;
			for (const value of [7, 9, 220, 230]) {
				for (let j = start; j < end; j++) {
					if (signClass(codepoints[j]!, myanmar) !== value) continue;
					result.codepoints[at] = codepoints[j]!;
					result.clusters[at++] =
						clusters[
							buffer.clusterLevel === ClusterLevel.Characters ? j : start
						]!;
				}
				if (at === end) break;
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
	if (!myanmar && !indic) {
		const first = codepoints[0];
		if (
			!beginning ||
			first === undefined ||
			first !== buffer.codepoints[0] ||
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
		if (baseIndex >= 0 || orphan) {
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
	let base = "",
		marks = "";
	let previousClass = 0;
	for (const mark of ordered) {
		if (!base) {
			base = mark;
			continue;
		}
		const cls = getCombiningClass(mark.codePointAt(0)!);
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
	return base + marks;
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
			for (const char of normalizeCluster(font, codepoints, i, end)) {
				result.codepoints.push(char.codePointAt(0)!);
				result.clusters.push(clusters[i]!);
			}
		}
		i = end;
	}
	return result;
}

function canRender(font: Font, text: string): boolean {
	for (const char of text)
		if (!font.glyphId(char.codePointAt(0)!)) return false;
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
	else if (script === "mymr" || script === "deva")
		input = orderCombiningSigns(buffer, script === "mymr");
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
	if (indic || script === "mymr" || buffer.flags & BufferFlags.BeginningOfText)
		input = insertDottedCircles(font, buffer, script, indic, input);
	return input;
}

// Fresh and pooled results both fill their arrays in a single pass.
// Only the fresh path can rule out variation selectors while mapping.
function mapFresh(
	font: Font,
	glyphBuffer: GlyphBuffer,
	input: Pick<UnicodeBuffer, "codepoints" | "clusters">,
): boolean {
	let mayHaveSelectors = false;
	const length = input.codepoints.length;
	const infos = new Array<GlyphInfo>(length);
	const positions = new Array<GlyphPosition>(length);
	for (let i = 0; i < length; i++) {
		const cp = input.codepoints[i]!;
		if (cp >= 0xfe00) mayHaveSelectors = true;
		infos[i] = {
			glyphId: font.glyphId(cp),
			cluster: input.clusters[i]!,
			mask: 0xffffffff,
			codepoint: cp,
		};
		positions[i] = { xAdvance: 0, yAdvance: 0, xOffset: 0, yOffset: 0 };
	}
	glyphBuffer.infos = infos;
	glyphBuffer.positions = positions;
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
	// The pooled initializer owns its loop, so keep the full check for reused buffers.
	let mayHaveSelectors = reuse;
	if (reuse) {
		glyphBuffer.initFromCodepointsWithFont(
			input.codepoints,
			input.clusters,
			font,
		);
	} else {
		mayHaveSelectors = mapFresh(font, glyphBuffer, input);
	}

	if (direction === "rtl") {
		for (const info of glyphBuffer.infos) {
			if (info.codepoint < 0 || info.codepoint > 0x10ffff) continue;
			const mirror = mirrorCached(info.codepoint);
			if (mirror !== info.codepoint)
				info.glyphId = font.glyphId(mirror) || info.glyphId;
		}
	}
	// A mark shares its base cluster before any reordering or substitutions.
	if (
		buffer.clusterLevel === ClusterLevel.MonotoneGraphemes &&
		(script === "arab" ||
			script === "hebr" ||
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
	preShape(glyphBuffer, script, buffer.clusterLevel, indic, font);

	// Apply GSUB
	const digest = applyGsub(font, glyphBuffer, plan);

	// Apply AAT morx substitutions if no GSUB
	if (!font.gsub && font.morx) {
		applyMorx(font, glyphBuffer);
	}

	// Variation selectors are default-ignorable. Keep them through the
	// substitution stages so GSUB/morx can match them, then remove survivors
	// before positioning so they cannot interrupt adjacent pairs.
	if (hasVariationSelectors) {
		hideVariationSelectors(glyphBuffer);
	}

	// Initialize positions (using Face for variable font metrics)
	const hasIgnorables = initializePositions(face, glyphBuffer, digest);

	// Apply GPOS or fallback positioning
	if (plan.gposLookups.length) {
		applyGpos(font, glyphBuffer, plan, hasIgnorables, digest);
	} else {
		if (fallbackKerningEnabled(features)) {
			applyFallbackKerning(font, glyphBuffer.infos, glyphBuffer.positions);
		}
		// Fallback mark positioning using combining classes
		applyFallbackMarkPositioning(
			font,
			glyphBuffer.infos,
			glyphBuffer.positions,
		);
	}

	if (
		hasIgnorables &&
		!(buffer.flags & BufferFlags.PreserveDefaultIgnorables)
	) {
		for (let i = 0; i < glyphBuffer.length; i++) {
			const info = glyphBuffer.infos[i]!;
			if (!isHiddenControl(font, info)) continue;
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
): void {
	// Arabic joining analysis
	if (
		script === "arab" ||
		script === "syrc" ||
		script === "mand" ||
		script === "nko "
	) {
		setupArabicMasks(buffer.infos);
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
		shapeIndic(buffer.infos, clusterLevel !== ClusterLevel.Characters);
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
			let n = 0;
			while (n < infos.length && !mayHaveGlyph(slots, infos[n]!.glyphId)) n++;
			if (n === infos.length) continue;
		}
		if (entry.lookup.type === GsubLookupType.Context) {
			const required = entry.lookup[lastInput];
			if (required && !bufferDigest.mayIntersect(required)) continue;
		}

		applyGsubLookup(
			font,
			buffer,
			entry.lookup,
			plan,
			bufferDigest,
			entry.featureMask,
			entry.joinerPolicy === JoinerPolicy.Skip,
		);
		// Subsequent contextual rules must see the actual neighbors.
		if (buffer.hasPendingDeletions()) buffer.compact();
	}
	return bufferDigest;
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
	// Match only components required by a covered ligature. Keep indices as
	// numbers so that a long paragraph cannot wrap a 16-bit scratch index.
	nextGlyph: for (
		let i = target < 0 ? 0 : target;
		i < (target < 0 ? len : target + 1);
		i++
	) {
		const info = infos[i];
		if (
			!info ||
			(featureMask && !(info.mask & featureMask)) ||
			!(slots
				? mayHaveGlyph(slots, info.glyphId)
				: digest.mayHave(info.glyphId)) ||
			(props && shouldSkipGlyph(font, info.glyphId, props))
		)
			continue;
		for (let si = 0; si < subtables.length; si++) {
			const subtable = subtables[si]!;
			const index = subtable.coverage.get(info.glyphId);
			if (index === null) continue;
			const set = subtable.ligatureSets[index];
			if (!set) continue;

			// All alternatives start at the same next eligible component.
			// An explicit ZWJ can still select a different starting position.
			let first = i + 1;
			while (
				first < len &&
				(buffer.isDeleted(first) ||
					(props && shouldSkipGlyph(font, infos[first]!.glyphId, props)))
			)
				first++;
			const next = infos[first];
			const implicit =
				autoJoiner && next?.codepoint === 0x200d && isHiddenControl(font, next);
			const ligatures = set.ligatures;
			nextLigature: for (let l = 0; l < ligatures.length; l++) {
				const ligature = ligatures[l]!;
				const ids = ligature.componentGlyphIds;
				if (ids.length && !implicit && next?.glyphId !== ids[0]) continue;
				let end = ids.length ? first : i + 1;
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
								(props && shouldSkipGlyph(font, infos[end]!.glyphId, props)))
						)
							end++;
						if (end >= len || infos[end]?.glyphId !== id) continue nextLigature;
					}
					if (featureMask && !(infos[end]!.mask & featureMask))
						continue nextLigature;
					if (
						sameSyllable &&
						info.mask >>> 16 !== infos[end]!.mask >>> 16 &&
						!ligature.componentGlyphIds.includes(font.glyphId(0x200d))
					)
						continue nextLigature;
					end++;
				}

				if (
					getGlyphClass(font.gdef, ligature.ligatureGlyph) ===
						GlyphClass.Mark &&
					(getGlyphClass(font.gdef, info.glyphId) !== GlyphClass.Mark ||
						ligature.componentGlyphIds.some(
							(id) => getGlyphClass(font.gdef, id) !== GlyphClass.Mark,
						))
				) {
					buffer.ligatureComponents ??= new Map();
					buffer.ligatureComponents.set(info, independentLigature);
				}
				info.glyphId = ligature.ligatureGlyph;
				added?.add(info.glyphId);
				// Merge the entire last cluster, including marks after a consumed glyph.
				const last = infos[end - 1]!.cluster;
				let component = 0;
				for (let j = i + 1; j < end; j++) {
					if (buffer.isDeleted(j)) continue;
					if (
						(props && shouldSkipGlyph(font, infos[j]!.glyphId, props)) ||
						(autoJoiner &&
							infos[j]!.codepoint === 0x200d &&
							infos[j]!.glyphId !== ligature.componentGlyphIds[component] &&
							isHiddenControl(font, infos[j]!))
					) {
						buffer.ligatureComponents ??= new Map();
						buffer.ligatureComponents.set(infos[j]!, component);
						// A skipped mark survives inside the ligature's source span.
						if (buffer.clusterLevel !== ClusterLevel.Characters)
							infos[j]!.cluster = info.cluster;
						continue;
					}
					component++;
					if (buffer.clusterLevel !== ClusterLevel.Characters)
						info.cluster = Math.min(info.cluster, infos[j]!.cluster);
					buffer.markDeleted(j);
				}
				if (
					last !== info.cluster &&
					buffer.clusterLevel !== ClusterLevel.Characters
				) {
					for (let j = end; j < len && infos[j]!.cluster === last; j++)
						infos[j]!.cluster = info.cluster;
				}
				i = end - 1;
				continue nextGlyph;
			}
		}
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
		if (props && shouldSkipGlyph(font, info.glyphId, props)) continue;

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
const lookupIndexes = new WeakMap<CandidateList, CandidateCache>();

function candidates(lookup: ContextualLookup): CandidateCache | null {
	const tables = lookup.subtables;
	if (tables.length < 3) return null;
	let map = lookupIndexes.get(tables);
	if (!map) {
		map = new Map();
		lookupIndexes.set(tables, map);
	}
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
): void {
	const props = lookupProps(lookup);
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
			(props && shouldSkipGlyph(font, info.glyphId, props)) ||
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
				lookupRecords = matchChainingFormat1(font, buffer, i, subtable, props);
			} else if (subtable.format === 2) {
				lookupRecords = matchChainingFormat2(font, buffer, i, subtable, props);
			} else if (subtable.format === 3) {
				if (matchChainingFormat3(font, buffer, i, subtable, props)) {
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
): SequenceLookupRecord[] | null {
	const firstGlyph = buffer.infos[startIndex]?.glyphId;
	const coverageIndex = subtable.coverage.get(firstGlyph);
	if (coverageIndex === null) return null;

	const chainRuleSet = subtable.chainRuleSets[coverageIndex];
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
	subtable: ChainingContextFormat2 | ChainingContextPosFormat2,
	lookupFlag: number,
): SequenceLookupRecord[] | null {
	const firstGlyph = buffer.infos[startIndex]?.glyphId;
	const coverageIndex = subtable.coverage.get(firstGlyph);
	if (coverageIndex === null) return null;

	const firstClass = subtable.inputClassDef.get(firstGlyph);
	const chainClassRuleSet = subtable.chainClassRuleSets[firstClass];
	if (!chainClassRuleSet) return null;

	// Every rule starts at the same preceding glyph after lookup filtering.
	// A ZWJ may match explicitly or be skipped depending on the requested
	// class, so leave that decision to the individual rule.
	const infos = buffer.infos;
	let back = startIndex - 1;
	while (back >= 0 && shouldSkipGlyph(font, infos[back]!.glyphId, lookupFlag))
		back--;
	const previous = back >= 0 ? infos[back] : undefined;
	const backClass =
		previous && previous.codepoint !== 0x200d
			? subtable.backtrackClassDef.get(previous.glyphId)
			: undefined;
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
			)
		) {
			continue;
		}

		return rule.lookupRecords;
	}
	return null;
}

/** Match Chaining Context Format 3 - coverage-based */
function matchChainingFormat3(
	font: Font,
	buffer: GlyphBuffer,
	startIndex: number,
	subtable: ChainingContextFormat3,
	lookupFlag: number,
): boolean {
	const infos = buffer.infos;
	// Most subtables do not cover the current glyph. Reject them before
	// walking backwards through context or checking mark classes.
	// Check input sequence
	let inputPos = startIndex;
	const inputCoverages = subtable.inputCoverages;
	for (let i = 0; i < inputCoverages.length; i++) {
		const coverage = inputCoverages[i]!;
		while (
			lookupFlag &&
			inputPos < infos.length &&
			shouldSkipGlyph(font, infos[inputPos]?.glyphId, lookupFlag)
		) {
			inputPos++;
		}
		if (inputPos >= infos.length) return false;
		if (
			coverage.get(infos[inputPos]?.glyphId) === null ||
			!sameInputComponent(buffer, startIndex, inputPos)
		)
			return false;
		inputPos++;
	}

	// Check backtrack (in reverse order, before startIndex)
	let backtrackPos = startIndex - 1;
	const backtrackCoverages = subtable.backtrackCoverages;
	for (let b = 0; b < backtrackCoverages.length; b++) {
		const coverage = backtrackCoverages[b]!;
		while (
			backtrackPos >= 0 &&
			((lookupFlag &&
				shouldSkipGlyph(font, infos[backtrackPos]?.glyphId, lookupFlag)) ||
				(infos[backtrackPos]!.codepoint === 0x200d &&
					!coverage.covers(infos[backtrackPos]!.glyphId) &&
					isHiddenControl(font, infos[backtrackPos]!)))
		) {
			backtrackPos--;
		}
		if (backtrackPos < 0) return false;
		if (coverage.get(infos[backtrackPos]?.glyphId) === null) return false;
		backtrackPos--;
	}

	// Check lookahead
	let lookaheadPos = inputPos;
	const lookaheadCoverages = subtable.lookaheadCoverages;
	for (let l = 0; l < lookaheadCoverages.length; l++) {
		const coverage = lookaheadCoverages[l]!;
		while (
			lookaheadPos < infos.length &&
			((lookupFlag &&
				shouldSkipGlyph(font, infos[lookaheadPos]?.glyphId, lookupFlag)) ||
				(infos[lookaheadPos]!.codepoint === 0x200d &&
					!coverage.covers(infos[lookaheadPos]!.glyphId) &&
					isHiddenControl(font, infos[lookaheadPos]!)))
		) {
			lookaheadPos++;
		}
		if (lookaheadPos >= infos.length) return false;
		if (coverage.get(infos[lookaheadPos]?.glyphId) === null) return false;
		lookaheadPos++;
	}

	return true;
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
	digest?: SetDigest,
): boolean {
	const infos = buffer.infos;
	const positions = buffer.positions;
	const len = infos.length;
	const font = face.font;
	if (!len) {
		// Preserve required-table validation even if substitutions removed every glyph.
		void font.hmtx;
		return false;
	}
	const variable = face.normalizedCoords.length > 0;
	let hasIgnorables = false;
	for (let i = 0; i < len; i++) {
		const info = infos[i]!;
		const cp = info.codepoint;
		let width = variable
			? face.advanceWidth(info.glyphId)
			: (font.advanceWidth(info.glyphId) ?? 0);
		if (cp >= 0x200b) {
			if (cp <= 0x200d) hasIgnorables = true;
			else if (cp === 0x3000 && !info.glyphId) {
				const space = font.glyphId(0x20);
				if (space) {
					info.glyphId = space;
					digest?.add(space);
					width = font.unitsPerEm;
				}
			}
		}
		positions[i]!.xAdvance = width;
	}
	return hasIgnorables;
}

// Store class + 1 so zero is always a miss. Large glyph IDs fall back to
// GDEF directly, keeping storage bounded even for fonts with 65k glyphs.
const fontClasses = new WeakMap<Font, Uint8Array>();
function classesForFont(font: Font): Uint8Array {
	let classes = fontClasses.get(font);
	if (!classes) {
		classes = new Uint8Array(Math.min(font.numGlyphs, 4096));
		fontClasses.set(font, classes);
	}
	return classes;
}

type GlyphClassCache = Uint8Array | Map<GlyphId, number>;
function getCachedGlyphClass(
	font: Font,
	glyphId: GlyphId,
	cache: GlyphClassCache,
): number {
	if (cache instanceof Map) {
		const entry = cache.get(glyphId);
		if (entry !== undefined) return entry;
		const cls = getGlyphClass(font.gdef, glyphId);
		cache.set(glyphId, cls);
		return cls;
	}
	const entry = cache[glyphId];
	if (entry) return entry - 1;
	const cls = getGlyphClass(font.gdef, glyphId);
	if (cls < 255) cache[glyphId] = cls + 1;
	return cls;
}

// A child mark may be positioned before another lookup moves its parent.
// Allocate the links only when a stack actually forms. Zero means no parent.
interface MarkAttachments {
	indices: number[];
	parents?: Int32Array;
	spacing?: boolean;
}

function applyGpos(
	font: Font,
	buffer: GlyphBuffer,
	plan: ShapePlan,
	hasIgnorables = false,
	substitutions?: SetDigest,
): void {
	// Index bases while building the lookup digest. Allocate only when
	// the first mark appears. A non-mark always has a negative base index.
	const infos = buffer.infos;
	const len = infos.length;
	// GSUB adds every replacement, including nested and multiple substitutions.
	// A removed glyph can only cause an extra check. AAT and runs without
	// GSUB build their own filter from the final IDs.
	const bufferDigest = substitutions ?? SetDigest.forBuffer(len);
	const gdef = font.gdef;
	const glyphClassCache = gdef ? classesForFont(font) : _emptyGlyphClassCache;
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
		if (!gdef) continue;
		if (hasIgnorables && isHiddenControl(font, infos[i]!)) {
			if (
				infos[i]!.codepoint === 0x200d &&
				getCachedGlyphClass(font, id, glyphClassCache) !== GlyphClass.Mark
			)
				lastJoiner = i;
			continue;
		}
		const cls = glyphClassCache[id]
			? glyphClassCache[id]! - 1
			: getCachedGlyphClass(font, id, glyphClassCache);
		if (cls === GlyphClass.Mark) {
			if (zeroMarks) buffer.positions[i]!.xAdvance = 0;
			else if (!spacingMarks && buffer.positions[i]!.xAdvance)
				spacingMarks = true;
			if (lastMark < 0) baseIndexArray = new Int32Array(len).fill(-1);
			baseIndexArray[i] = lastBase;
			if (lastJoiner > lastBase) manualBases ??= baseIndexArray.slice();
			if (manualBases) manualBases[i] = lastJoiner > lastBase ? -1 : lastBase;

			// Hidden controls between two marks do not interrupt attachment.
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
		if (entry.lookup.type === GposLookupType.Context) {
			const required = entry.lookup[lastInput];
			if (required && !bufferDigest.mayIntersect(required)) continue;
		}

		applyGposLookup(
			font,
			buffer,
			entry.lookup,
			plan,
			glyphClassCache,
			entry.joinerPolicy === JoinerPolicy.Block && manualBases
				? manualBases
				: baseIndexArray,
			hasMarks,
			-1,
			0,
			attachments,
			hasIgnorables,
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

// Empty placeholders for non-mark text to avoid allocation
const _emptyBaseIndex = new Int32Array(0);
const _emptyGlyphClassCache = new Uint8Array();

function applyGposLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: AnyGposLookup,
	plan: ShapePlan,
	glyphClassCache: GlyphClassCache,
	baseIndexArray: Int16Array | Int32Array,
	hasMarks: boolean,
	target = -1,
	depth = 0,
	attachments?: MarkAttachments,
	hasIgnorables = true,
): void {
	// Nested contextual rules may reference themselves.
	if (depth > 8) return;
	switch (lookup.type) {
		case GposLookupType.Single:
			applySinglePosLookup(font, buffer, lookup, hasMarks, target);
			break;
		case GposLookupType.Pair:
			applyPairPosLookup(font, buffer, lookup, hasMarks, target, hasIgnorables);
			break;
		case GposLookupType.Cursive:
			applyCursivePosLookup(font, buffer, lookup, hasMarks, target);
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
			);
			break;
		case GposLookupType.MarkToLigature:
			// Skip mark-to-ligature if no marks in buffer
			if (!hasMarks) break;
			applyMarkLigaturePosLookup(
				font,
				buffer,
				lookup,
				glyphClassCache,
				baseIndexArray,
				target,
				plan.direction,
				attachments,
			);
			break;
		case GposLookupType.MarkToMark:
			// Skip mark-to-mark if no marks in buffer
			if (!hasMarks) break;
			applyMarkMarkPosLookup(
				font,
				buffer,
				lookup,
				glyphClassCache,
				target,
				attachments,
			);
			break;
		case GposLookupType.Context:
			applyContextPosLookup(
				font,
				buffer,
				lookup as ContextPosLookup,
				plan,
				glyphClassCache,
				baseIndexArray,
				hasMarks,
				target,
				depth,
				attachments,
			);
			break;
		case GposLookupType.ChainingContext:
			applyChainingContextPosLookup(
				font,
				buffer,
				lookup as ChainingContextPosLookup,
				plan,
				glyphClassCache,
				baseIndexArray,
				hasMarks,
				target,
				depth,
				attachments,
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
	if (subtables.length === 1 && !needsSkip) {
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
			if (value) {
				if (value.xPlacement) pos.xOffset += value.xPlacement;
				if (value.yPlacement) pos.yOffset += value.yPlacement;
				if (value.xAdvance) pos.xAdvance += value.xAdvance;
				if (value.yAdvance) pos.yAdvance += value.yAdvance;
			}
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

function applyPairPosLookup(
	font: Font,
	buffer: GlyphBuffer,
	lookup: PairPosLookup,
	hasMarks: boolean,
	target = -1,
	hasIgnorables = true,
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
			applyKerningDirect(
				lookup,
				infos[target]!.glyphId,
				infos[j]!.glyphId,
				positions[target]!,
				positions[j]!,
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
		// SUPER-FAST PATH: Single subtable (very common for kerning)
		// Inline all logic to avoid function call overhead
		if (
			subtableCount === 1 &&
			!(subtables[0]!.valueFormat1 & ~4) &&
			!subtables[0]!.valueFormat2
		) {
			const subtable = subtables[0]!;
			const coverage = subtable.coverage;

			if (subtable.format === 1) {
				// Format 1: Per-glyph pair sets with binary search
				const pairSets = subtable.pairSets;
				for (let i = 0; i < len - 1; i++) {
					const gid1 = infos[i]!.glyphId;
					if (!digest.mayHave(gid1)) continue;
					const coverageIndex = coverage.get(gid1);
					if (coverageIndex === null) continue;
					const pairSet = pairSets[coverageIndex];
					if (!pairSet) continue;

					const gid2 = infos[i + 1]!.glyphId;
					const records = pairSet.pairValueRecords;
					// Binary search for secondGlyph
					let low = 0;
					let high = records.length - 1;
					while (low <= high) {
						const mid = (low + high) >>> 1;
						const record = records[mid]!;
						const sg = record.secondGlyph;
						if (sg < gid2) {
							low = mid + 1;
						} else if (sg > gid2) {
							high = mid - 1;
						} else {
							const xAdv1 = record.value1.xAdvance;
							if (xAdv1) positions[i]!.xAdvance += xAdv1;
							break;
						}
					}
				}
				return;
			}
			// Format 2: Class-based kerning
			const classDef1 = subtable.classDef1;
			const classDef2 = subtable.classDef2;
			const matrix = subtable[classAdvances];
			if (matrix) {
				const width = subtable.class2Count;
				for (let i = 0; i < len - 1; i++) {
					const gid1 = infos[i]!.glyphId;
					if (!digest.mayHave(gid1) || coverage.get(gid1) === null) continue;
					const row = classDef1.get(gid1);
					const col = classDef2.get(infos[i + 1]!.glyphId);
					if (row >= subtable.class1Count || col >= width) continue;
					const delta = matrix[row * width + col];
					if (delta) positions[i]!.xAdvance += delta;
				}
				return;
			}
		}

		// FAST PATH: Two subtables (Format 1 + Format 2) - common for kerning
		// Inline both lookups to avoid function call overhead
		if (subtableCount === 2) {
			const st0 = subtables[0]!;
			const st1 = subtables[1]!;

			// Common case: Format 1 (specific pairs) + Format 2 (class-based)
			if (
				st0.format === 1 &&
				st1.format === 2 &&
				!((st0.valueFormat1 | st1.valueFormat1) & ~4) &&
				!st0.valueFormat2 &&
				!st1.valueFormat2 &&
				st1[classAdvances]
			) {
				const cov0 = st0.coverage;
				const pairSets = st0.pairSets;
				const cov1 = st1.coverage;
				const classDef1 = st1.classDef1;
				const classDef2 = st1.classDef2;
				const matrix = st1[classAdvances],
					width = st1.class2Count;
				for (let i = 0; i < len - 1; i++) {
					const gid1 = infos[i]!.glyphId;
					if (!digest.mayHave(gid1)) continue;

					const gid2 = infos[i + 1]!.glyphId;

					// Try Format 1 first (specific pairs)
					const covIdx0 = cov0.get(gid1);
					if (covIdx0 !== null) {
						const pairSet = pairSets[covIdx0];
						if (pairSet) {
							const records = pairSet.pairValueRecords;
							let low = 0;
							let high = records.length - 1;
							let found = false;
							while (low <= high) {
								const mid = (low + high) >>> 1;
								const record = records[mid]!;
								const sg = record.secondGlyph;
								if (sg < gid2) {
									low = mid + 1;
								} else if (sg > gid2) {
									high = mid - 1;
								} else {
									const xAdv1 = record.value1.xAdvance;
									if (xAdv1) positions[i]!.xAdvance += xAdv1;
									found = true;
									break;
								}
							}
							if (found) continue;
						}
					}

					// Fall back to Format 2 (class-based)
					if (cov1.get(gid1) !== null) {
						const row = classDef1.get(gid1),
							col = classDef2.get(gid2);
						if (row >= st1.class1Count || col >= width) continue;
						const delta = matrix[row * width + col];
						if (delta) positions[i]!.xAdvance += delta;
					}
				}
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
			applyKerningDirect(lookup, info1.glyphId, info2.glyphId, pos1, pos2);
		}
		return;
	}

	// A glyph needs filtering only if it can start a pair or finish one.
	// Skipped glyphs leave a pending pair open. An eligible glyph ends it
	// even if it cannot start another pair.
	const props = lookupProps(lookup);
	const gdef = props ? font.gdef : null;
	const classes = gdef ? classesForFont(font) : _emptyGlyphClassCache;
	let left = -1;
	for (let right = 0; right < len; right++) {
		const info = infos[right]!;
		const startsPair = digest.mayHave(info.glyphId);
		if (left < 0 && !startsPair) continue;
		if (info.codepoint === 0x200c || info.codepoint === 0x200d) continue;
		if (gdef) {
			const id = info.glyphId;
			const cls = classes[id]
				? classes[id]! - 1
				: getCachedGlyphClass(font, id, classes);
			if (skipClass(gdef, id, cls, props)) continue;
		}
		if (left >= 0) {
			const glyphId = infos[left]!.glyphId;
			applyKerningDirect(
				lookup,
				glyphId,
				info.glyphId,
				positions[left]!,
				positions[right]!,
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
): void {
	const props = lookupProps(lookup);
	const gdef = props ? font.gdef : null;
	const digest = lookup.digest;
	const infos = buffer.infos;
	const positions = buffer.positions;
	const subtables = lookup.subtables;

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

		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			const markCoverageIndex = subtable.markCoverage.get(markInfo.glyphId);
			if (markCoverageIndex === null) continue;
			const baseCoverageIndex = subtable.baseCoverage.get(baseInfo.glyphId);

			if (baseCoverageIndex === null) continue;

			const markRecord = subtable.markArray.markRecords[markCoverageIndex];
			const matrix = subtable[baseRows];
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
	glyphClassCache: GlyphClassCache,
	baseIndexArray: Int16Array | Int32Array,
	target = -1,
	direction: "ltr" | "rtl" = "ltr",
	attachments?: MarkAttachments,
): void {
	const props = lookupProps(lookup);
	const gdef = props ? font.gdef : null;
	const digest = lookup.digest;
	const infos = buffer.infos;
	const positions = buffer.positions;
	const subtables = lookup.subtables;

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
		if (
			getCachedGlyphClass(font, ligInfo.glyphId, glyphClassCache) !==
			GlyphClass.Ligature
		)
			continue;

		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			const markCoverageIndex = subtable.markCoverage.get(markInfo.glyphId);
			if (markCoverageIndex === null) continue;
			const ligCoverageIndex = subtable.ligatureCoverage.get(ligInfo.glyphId);

			if (ligCoverageIndex === null) continue;

			const markRecord = subtable.markArray.markRecords[markCoverageIndex];
			const ligAttach = subtable.ligatureArray[ligCoverageIndex];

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
	glyphClassCache: GlyphClassCache,
	target = -1,
	attachments?: MarkAttachments,
): void {
	const props = lookupProps(lookup);
	const gdef = props ? font.gdef : null;
	const digest = lookup.digest;
	const infos = buffer.infos;
	const positions = buffer.positions;
	const subtables = lookup.subtables;

	// Only adjacent visible marks can start a stack. The index was
	// built once while classifying glyphs, independently of lookup filters.
	const indices = target < 0 ? attachments?.indices : undefined;
	const end = target < 0 ? (indices?.length ?? infos.length) : target + 1;
	for (let n = target < 0 ? 0 : target; n < end; n++) {
		const i = indices ? indices[n]! : n;
		const mark1Info = infos[i];
		if (!mark1Info) continue;

		// Fast digest check before expensive glyph class lookup
		if (!digest.mayHave(mark1Info.glyphId)) continue;

		if (
			(!indices &&
				getCachedGlyphClass(font, mark1Info.glyphId, glyphClassCache) !==
					GlyphClass.Mark) ||
			(gdef && skipMark(gdef, mark1Info.glyphId, props))
		)
			continue;

		// Skip excluded marks and hidden controls. Each search stops at the
		// previous eligible mark or a non-mark, so skipped spans are disjoint.
		let mark2Index = i - 1;
		for (; mark2Index >= 0; mark2Index--) {
			const prev = infos[mark2Index];
			if (prev && isHiddenControl(font, prev)) continue;
			if (
				!prev ||
				((!indices || mark2Index !== i - 1) &&
					getCachedGlyphClass(font, prev.glyphId, glyphClassCache) !==
						GlyphClass.Mark)
			) {
				mark2Index = -1;
				break;
			}
			if (!gdef || !skipMark(gdef, prev.glyphId, props)) break;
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

		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			const mark1CoverageIndex = subtable.mark1Coverage.get(mark1Info.glyphId);
			if (mark1CoverageIndex === null) continue;
			const mark2CoverageIndex = subtable.mark2Coverage.get(mark2Info.glyphId);

			if (mark2CoverageIndex === null) continue;

			const mark1Record = subtable.mark1Array.markRecords[mark1CoverageIndex];
			const mark2Record = subtable.mark2Array[mark2CoverageIndex];

			if (!mark1Record || !mark2Record) continue;

			const mark2Anchor = mark2Record.mark2Anchors[mark1Record.markClass];
			if (!mark2Anchor) continue;

			const mark1Anchor = mark1Record.markAnchor;
			const mark1Pos = positions[i];
			const mark2Pos = positions[mark2Index];
			if (!mark1Pos || !mark2Pos) continue;

			mark1Pos.xOffset = mark2Anchor.xCoordinate - mark1Anchor.xCoordinate;
			mark1Pos.yOffset = mark2Anchor.yCoordinate - mark1Anchor.yCoordinate;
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
	glyphClassCache: GlyphClassCache,
	baseIndexArray: Int16Array | Int32Array,
	hasMarks: boolean,
	target = -1,
	depth = 0,
	attachments?: MarkAttachments,
): void {
	const props = lookupProps(lookup);
	const infos = buffer.infos;

	const digest = lookup.digest;
	const subtables = lookup.subtables;

	const end = target < 0 ? infos.length : target + 1;
	for (let i = target < 0 ? 0 : target; i < end; i++) {
		const info = infos[i];
		if (!info) continue;
		// Fast digest check before expensive Coverage lookup
		if (!digest.mayHave(info.glyphId)) continue;
		if (props && shouldSkipGlyph(font, info.glyphId, props)) continue;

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
					glyphClassCache,
					baseIndexArray,
					hasMarks,
					props,
					depth,
					attachments,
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
	glyphClassCache: GlyphClassCache,
	baseIndexArray: Int16Array | Int32Array,
	hasMarks: boolean,
	target = -1,
	depth = 0,
	attachments?: MarkAttachments,
): void {
	const props = lookupProps(lookup);
	const infos = buffer.infos;

	const { digest, subtables: all } = lookup;
	const indexMap = target < 0 ? candidates(lookup) : null;

	const end = target < 0 ? infos.length : target + 1;
	for (let i = target < 0 ? 0 : target; i < end; i++) {
		const info = infos[i];
		if (!info) continue;
		// Fast digest check before expensive Coverage lookup
		if (!digest.mayHave(info.glyphId)) continue;
		if (props && shouldSkipGlyph(font, info.glyphId, props)) continue;

		const subtables = indexMap
			? applicable(indexMap, lookup, info.glyphId)
			: all;
		for (let s = 0; s < subtables.length; s++) {
			const subtable = subtables[s]!;
			let lookupRecords: PosLookupRecord[] | null = null;

			if (subtable.format === 1) {
				lookupRecords = matchChainingContextPosFormat1(
					font,
					buffer,
					i,
					subtable,
					props,
				);
			} else if (subtable.format === 2) {
				lookupRecords = matchChainingFormat2(font, buffer, i, subtable, props);
			} else if (subtable.format === 3) {
				if (matchChainingFormat3(font, buffer, i, subtable, props)) {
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
					glyphClassCache,
					baseIndexArray,
					hasMarks,
					props,
					depth,
					attachments,
				);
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

/** Match Chaining Context Pos Format 1 - glyph-based rules */
function matchChainingContextPosFormat1(
	font: Font,
	buffer: GlyphBuffer,
	startIndex: number,
	subtable: ChainingContextPosFormat1,
	lookupFlag: number,
): PosLookupRecord[] | null {
	const firstGlyph = buffer.infos[startIndex]?.glyphId;
	const coverageIndex = subtable.coverage.get(firstGlyph);
	if (coverageIndex === null) return null;

	const chainRuleSet = subtable.chainRuleSets[coverageIndex];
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
			)
		) {
			continue;
		}

		return rule.lookupRecords;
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
	glyphClassCache: GlyphClassCache,
	baseIndexArray: Int16Array | Int32Array,
	hasMarks: boolean,
	parentFlag = 0,
	depth = 0,
	attachments?: MarkAttachments,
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
			glyphClassCache,
			baseIndexArray,
			hasMarks,
			pos,
			depth + 1,
			attachments,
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
): boolean {
	let pos = startPos;
	for (let g = 0; g < glyphs.length; g++) {
		const glyph = glyphs[g]!;
		while (
			pos < buffer.infos.length &&
			(shouldSkipGlyph(font, buffer.infos[pos]?.glyphId, lookupFlag) ||
				(context &&
					buffer.infos[pos]!.codepoint === 0x200d &&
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
): boolean {
	const infos = buffer.infos;
	let pos = startPos;
	for (let g = 0; g < glyphs.length; g++) {
		const glyph = glyphs[g]!;
		while (
			pos >= 0 &&
			(shouldSkipGlyph(font, infos[pos]?.glyphId, lookupFlag) ||
				(infos[pos]!.codepoint === 0x200d &&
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
): number {
	const infos = buffer.infos;
	let pos = startPos;
	for (let c = 0; c < classes.length; c++) {
		const cls = classes[c]!;
		while (
			pos < infos.length &&
			(shouldSkipGlyph(font, infos[pos]?.glyphId, lookupFlag) ||
				(context &&
					infos[pos]!.codepoint === 0x200d &&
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
): boolean {
	const infos = buffer.infos;
	let pos = startPos;
	for (let c = first; c < classes.length; c++) {
		const cls = classes[c]!;
		while (
			pos >= 0 &&
			(shouldSkipGlyph(font, infos[pos]?.glyphId, lookupFlag) ||
				(infos[pos]!.codepoint === 0x200d &&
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
	// Fast path: if no ignore flags are set, nothing to skip
	// This avoids GDEF lookup for the common case of lookupFlag === 0
	if ((lookupFlag & 0xff1e) === 0) return false;

	const gdef = font.gdef;
	if (!gdef) return false;

	return skipClass(gdef, glyphId, getGlyphClass(gdef, glyphId), lookupFlag);
}

function skipClass(
	gdef: GdefTable,
	glyphId: GlyphId,
	glyphClass: number,
	lookupFlag: number,
): boolean {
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
	matchChainingContextPosFormat1,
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
