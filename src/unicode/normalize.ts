import type { GlyphInfo } from "../types.ts";
import { compositionRows } from "./normalization-data.ts";

/**
 * Normalization mode for shaping
 */
export enum NormalizationMode {
	/** No normalization */
	None = 0,
	/** Decompose (NFD-like) */
	Decompose = 1,
	/** Compose (NFC-like) */
	Compose = 2,
	/** Auto-detect based on script */
	Auto = 3,
}

/**
 * Canonical Combining Class (ccc) for combining marks
 * Based on Unicode 15.0
 *
 * Optimized with early-exit for common non-combining ranges:
 * - Basic Latin (0000-007F)
 * - Latin-1 Supplement (0080-00FF)
 * - Latin Extended-A/B (0100-024F)
 * - IPA Extensions (0250-02AF)
 * - Spacing Modifier Letters (02B0-02FF) - most are spacing
 * - Greek and Coptic (0370-03FF) - base chars only
 * - Cyrillic (0400-04FF)
 * - Cyrillic Supplement (0500-052F)
 * - CJK ranges (3000+)
 * - Hangul (AC00-D7AF)
 * @param cp Unicode codepoint to check
 * @returns Canonical combining class (0 for non-combining characters, 1-255 for combining marks)
 */
export function getCombiningClass(cp: number): number {
	// FAST PATH: Most common scripts have no combining marks
	// Check ranges that are guaranteed CCC 0 first

	// Basic Latin, Latin-1, Latin Extended (0000-024F) - no combining marks
	if (cp < 0x0300) return 0;

	// Greek base characters (0370-03FF) and Cyrillic (0400-052F)
	// Skip the combining diacritical marks range (0300-036F)
	if (cp >= 0x0370 && cp < 0x0530) return 0;

	// CJK and East Asian scripts (3000+) - no combining marks in base ranges
	if (cp >= 0x3000) {
		// Hangul syllables (AC00-D7AF) - precomposed, no combining
		if (cp >= 0xac00 && cp <= 0xd7af) return 0;
		// CJK Unified Ideographs and related (4E00-9FFF, 3400-4DBF, etc.)
		if (cp >= 0x4e00 && cp <= 0x9fff) return 0;
		if (cp >= 0x3400 && cp <= 0x4dbf) return 0;
		// Hiragana/Katakana (3040-30FF) - base chars
		if (cp >= 0x3040 && cp < 0x3099) return 0;
		if (cp >= 0x309b && cp <= 0x30ff) return 0;
		// Bopomofo, CJK symbols
		if (cp >= 0x3100 && cp <= 0x312f) return 0;
		if (cp >= 0x3200 && cp <= 0x32ff) return 0;
	}

	// General combining marks (0300-036F) - check this range
	if (cp >= 0x0300 && cp <= 0x036f) return getLatinCcc(cp);

	// Hebrew combining marks (0591-05BD, 05BF, 05C1-05C2, 05C4-05C5, 05C7)
	if (cp >= 0x0591 && cp <= 0x05bd) return getHebrewCcc(cp);
	if (cp === 0x05bf) return 23;
	if (cp === 0x05c1) return 24;
	if (cp === 0x05c2) return 25;
	if (cp === 0x05c4) return 230;
	if (cp === 0x05c5) return 220;
	if (cp === 0x05c7) return 18;

	// Arabic combining marks (064B-065F, 0670)
	if (cp >= 0x064b && cp <= 0x065f) return getArabicCcc(cp);
	if (cp === 0x0670) return 35;
	// Extended Arabic marks
	if (cp >= 0x0610 && cp <= 0x061a) return 230;
	if (cp >= 0x06d6 && cp <= 0x06dc) return 230;
	if (cp >= 0x06df && cp <= 0x06e4) return 230;
	if (cp >= 0x06e7 && cp <= 0x06e8) return 230;
	if (cp >= 0x06ea && cp <= 0x06ed) return 220;
	if (cp === 0x08d4) return 230;
	if (cp >= 0x08e3 && cp <= 0x08ff) return 220;

	// Devanagari nukta and signs
	if (cp === 0x093c) return 7; // Nukta
	if (cp === 0x094d) return 9; // Virama
	if (cp === 0x0952) return 220; // Anudatta below
	if (cp >= 0x0951 && cp <= 0x0954) return 230; // Accent marks
	if (cp === 0x0955) return 0;
	if (cp >= 0x0956 && cp <= 0x0957) return 0;

	// Bengali nukta and virama
	if (cp === 0x09bc) return 7;
	if (cp === 0x09cd) return 9;
	if (cp === 0x09fe) return 230;

	// Gurmukhi
	if (cp === 0x0a3c) return 7; // Nukta
	if (cp === 0x0a4d) return 9; // Virama

	// Gujarati
	if (cp === 0x0abc) return 7; // Nukta
	if (cp === 0x0acd) return 9; // Virama

	// Oriya
	if (cp === 0x0b3c) return 7; // Nukta
	if (cp === 0x0b4d) return 9; // Virama

	// Tamil
	if (cp === 0x0bcd) return 9; // Virama

	// Telugu
	if (cp === 0x0c4d) return 9; // Virama
	if (cp === 0x0c55) return 84;
	if (cp === 0x0c56) return 91;

	// Kannada
	if (cp === 0x0cbc) return 7; // Nukta
	if (cp === 0x0ccd) return 9; // Virama

	// Malayalam
	if (cp === 0x0d4d) return 9; // Virama

	// Sinhala
	if (cp === 0x0dca) return 9; // Virama

	// Thai/Lao vowels and tone marks
	if (cp >= 0x0e31 && cp <= 0x0e3a) return 0; // Positioned, not reordered
	if (cp >= 0x0e47 && cp <= 0x0e4e) return getThaiCcc(cp);
	if (cp >= 0x0eb1 && cp <= 0x0ebc) return 0;
	if (cp >= 0x0ec8 && cp <= 0x0ecd) return getThaiCcc(cp);

	// Tibetan
	if (cp >= 0x0f18 && cp <= 0x0f19) return 220;
	if (cp === 0x0f35) return 220;
	if (cp === 0x0f37) return 220;
	if (cp === 0x0f39) return 216;
	if (cp >= 0x0f71 && cp <= 0x0f7e) return getTibetanCcc(cp);
	if (cp >= 0x0f80 && cp <= 0x0f84) return getTibetanCcc(cp);
	if (cp >= 0x0f86 && cp <= 0x0f87) return 230;

	// Myanmar
	if (cp === 0x1037) return 7; // Nukta
	if (cp === 0x1039) return 9; // Virama
	if (cp === 0x103a) return 9;

	// Hangul Jamo (combining)
	if (cp >= 0x302a && cp <= 0x302f) return getHangulCcc(cp);
	if (cp >= 0x3099 && cp <= 0x309a) return 8; // Kana voicing

	// Note: General combining marks (0300-036F) already handled in fast path above

	// Combining Diacritical Marks Extended (1AB0-1AFF)
	if (cp >= 0x1ab0 && cp <= 0x1aff) return getCdmeClass(cp);

	// Combining Diacritical Marks Supplement (1DC0-1DFF)
	if (cp >= 0x1dc0 && cp <= 0x1dff) return getCdmsClass(cp);

	// Combining Half Marks (FE20-FE2F)
	if (cp >= 0xfe20 && cp <= 0xfe2f) return 230;

	return 0;
}

function getThaiCcc(cp: number): number {
	// Thai tone marks and vowel signs above
	if (cp >= 0x0e48 && cp <= 0x0e4b) return 107; // Tone marks
	if (cp === 0x0e4c) return 0; // Thanthakhat
	if (cp === 0x0e4d) return 0; // Nikhahit
	if (cp === 0x0e4e) return 0; // Yamakkan
	// Lao tone marks
	if (cp >= 0x0ec8 && cp <= 0x0ecb) return 122;
	return 0;
}

function getTibetanCcc(cp: number): number {
	// Called only for ranges 0x0f71-0x0f7e and 0x0f80-0x0f84
	if (cp === 0x0f71) return 129;
	if (cp === 0x0f72) return 130;
	if (cp === 0x0f73) return 0; // Composed
	if (cp === 0x0f74) return 132;
	if (cp === 0x0f75) return 0; // Composed
	if (cp === 0x0f76) return 0; // Composed
	if (cp === 0x0f77) return 0; // Composed
	if (cp === 0x0f78) return 0; // Composed
	if (cp === 0x0f79) return 0; // Composed
	if (cp === 0x0f7a) return 130;
	if (cp === 0x0f7b) return 130;
	if (cp === 0x0f7c) return 130;
	if (cp === 0x0f7d) return 130;
	if (cp === 0x0f7e) return 0;
	if (cp === 0x0f80) return 130;
	if (cp === 0x0f81) return 0; // Composed
	if (cp === 0x0f82) return 230;
	if (cp === 0x0f83) return 230;
	// cp === 0x0f84
	return 9;
}

function getHangulCcc(cp: number): number {
	// Called only for range 0x302a-0x302f
	if (cp === 0x302a) return 218;
	if (cp === 0x302b) return 228;
	if (cp === 0x302c) return 232;
	if (cp === 0x302d) return 222;
	if (cp === 0x302e) return 224;
	// cp === 0x302f
	return 224;
}

function getCdmeClass(cp: number): number {
	// Combining Diacritical Marks Extended
	if (cp >= 0x1ab0 && cp <= 0x1abe) return 230;
	if (cp === 0x1abf) return 220;
	if (cp === 0x1ac0) return 220;
	return 230;
}

function getCdmsClass(cp: number): number {
	// Combining Diacritical Marks Supplement
	if (cp >= 0x1dc0 && cp <= 0x1dc1) return 230;
	if (cp === 0x1dc2) return 220;
	if (cp >= 0x1dc3 && cp <= 0x1dca) return 230;
	if (cp === 0x1dcb) return 230;
	if (cp === 0x1dcc) return 230;
	if (cp === 0x1dcd) return 234;
	if (cp === 0x1dce) return 214;
	if (cp === 0x1dcf) return 220;
	if (cp === 0x1dd0) return 202;
	if (cp >= 0x1dd1 && cp <= 0x1df5) return 230;
	if (cp >= 0x1df6 && cp <= 0x1df8) return 232;
	if (cp === 0x1df9) return 220;
	if (cp === 0x1dfa) return 218;
	// cp >= 0x1dfb && cp <= 0x1dff
	return 230;
}

function getHebrewCcc(cp: number): number {
	// Called only for range 0x0591-0x05bd
	// Hebrew accents and marks have specific combining classes
	if (cp >= 0x0591 && cp <= 0x05a1) return 220; // Below marks
	if (cp >= 0x05a2 && cp <= 0x05af) return 230; // Above marks
	if (cp >= 0x05b0 && cp <= 0x05b9) {
		// Vowel points
		if (cp === 0x05b0) return 10; // Sheva
		if (cp === 0x05b1) return 11; // Hataf Segol
		if (cp === 0x05b2) return 12; // Hataf Patah
		if (cp === 0x05b3) return 13; // Hataf Qamats
		if (cp === 0x05b4) return 14; // Hiriq
		if (cp === 0x05b5) return 15; // Tsere
		if (cp === 0x05b6) return 16; // Segol
		if (cp === 0x05b7) return 17; // Patah
		if (cp === 0x05b8) return 18; // Qamats
		// cp === 0x05b9
		return 19; // Holam
	}
	if (cp === 0x05ba) return 19; // Holam Haser
	if (cp === 0x05bb) return 20; // Qubuts
	if (cp === 0x05bc) return 21; // Dagesh
	// cp === 0x05bd
	return 22; // Meteg
}

function getArabicCcc(cp: number): number {
	if (cp === 0x064b) return 27; // Fathatan
	if (cp === 0x064c) return 28; // Dammatan
	if (cp === 0x064d) return 29; // Kasratan
	if (cp === 0x064e) return 30; // Fatha
	if (cp === 0x064f) return 31; // Damma
	if (cp === 0x0650) return 32; // Kasra
	if (cp === 0x0651) return 33; // Shadda
	if (cp === 0x0652) return 34; // Sukun
	if (cp >= 0x0653 && cp <= 0x0655) return 230; // Maddah, Hamza above
	if (cp === 0x0656) return 220; // Subscript Alef
	if (cp === 0x0657) return 230; // Inverted Damma
	if (cp === 0x0658) return 230; // Mark Noon Ghunna
	// cp >= 0x0659 && cp <= 0x065f
	return 230;
}

function getLatinCcc(cp: number): number {
	// Combining diacritical marks
	if (cp >= 0x0300 && cp <= 0x0314) return 230; // Above marks
	if (cp >= 0x0315 && cp <= 0x0315) return 232; // Above right
	if (cp >= 0x0316 && cp <= 0x0319) return 220; // Below marks
	if (cp >= 0x031a && cp <= 0x031a) return 232; // Above right
	if (cp >= 0x031b && cp <= 0x031b) return 216; // Attached above right
	if (cp >= 0x031c && cp <= 0x0320) return 220; // Below
	if (cp >= 0x0321 && cp <= 0x0322) return 202; // Attached below
	if (cp >= 0x0323 && cp <= 0x0326) return 220; // Below
	if (cp >= 0x0327 && cp <= 0x0328) return 202; // Attached below
	if (cp >= 0x0329 && cp <= 0x0333) return 220; // Below
	if (cp >= 0x0334 && cp <= 0x0338) return 1; // Overlay
	if (cp >= 0x0339 && cp <= 0x033c) return 220; // Below
	if (cp >= 0x033d && cp <= 0x0344) return 230; // Above
	if (cp === 0x0345) return 240; // Iota subscript
	if (cp === 0x0346 || (cp >= 0x034a && cp <= 0x034c)) return 230; // Above
	if ((cp >= 0x0347 && cp <= 0x0349) || cp === 0x034d || cp === 0x034e)
		return 220; // Below
	if (cp === 0x034f) return 0; // CGJ
	if (cp >= 0x0350 && cp <= 0x0352) return 230; // Above
	if (cp >= 0x0353 && cp <= 0x0356) return 220; // Below
	if (cp === 0x0357) return 230; // Above
	if (cp === 0x0358) return 232; // Above right
	if (cp >= 0x0359 && cp <= 0x035a) return 220; // Below
	if (cp >= 0x035b && cp <= 0x035b) return 230; // Above
	if (cp >= 0x035c && cp <= 0x035c) return 233; // Double below
	if (cp >= 0x035d && cp <= 0x035e) return 234; // Double above
	if (cp >= 0x035f && cp <= 0x035f) return 233; // Double below
	if (cp >= 0x0360 && cp <= 0x0361) return 234; // Double above
	if (cp >= 0x0362 && cp <= 0x0362) return 233; // Double below
	if (cp >= 0x0363 && cp <= 0x036f) return 230; // Above
	return 0;
}

/**
 * Reorder combining marks according to canonical combining class
 * @param infos Array of glyph information objects (modified in place)
 */
export function reorderMarks(infos: GlyphInfo[]): void {
	let start = 0;
	let previous = 0;
	for (let i = 0; i < infos.length; i++) {
		const info = infos[i];
		const ccc = info ? getCombiningClass(info.codepoint) : 0;
		if (!ccc) {
			start = i + 1;
		} else if (ccc < previous) {
			// Insert short, out-of-order marks without allocating. The largest
			// class stays at the end until the next starter or gap.
			if (i - start < 32) {
				let j = i;
				do {
					infos[j] = infos[j - 1]!;
					j--;
				} while (j > start && getCombiningClass(infos[j - 1]!.codepoint) > ccc);
				infos[j] = info!;
				continue;
			}
			i = orderLongRun(infos, start, i);
			start = i + 1;
			previous = 0;
			continue;
		}
		previous = ccc;
	}
}

// Combining classes fit in a byte. Place equal classes in input order and
// stop at the next starter. Returns the index of that starter or the end.
function orderLongRun(infos: GlyphInfo[], start: number, at: number): number {
	let end = at + 1;
	while (
		end < infos.length &&
		infos[end] &&
		getCombiningClass(infos[end]!.codepoint)
	)
		end++;
	const counts = new Uint32Array(256);
	const marks = infos.slice(start, end);
	for (const mark of marks) counts[getCombiningClass(mark.codepoint)]!++;
	let offset = start;
	for (let i = 1; i < counts.length; i++) {
		const count = counts[i]!;
		counts[i] = offset;
		offset += count;
	}
	for (const mark of marks) {
		const ccc = getCombiningClass(mark.codepoint);
		infos[counts[ccc]!++] = mark;
	}
	return end;
}

// Build both directions from the same reversible pairs. A starter such as
// Â can itself be a composition, so retain its full decomposition for Ấ.
const DECOMPOSITIONS = new Map<number, number[]>();
const COMPOSITIONS = new Map<number, Map<number, number>>();
// Normal shaping only needs combining classes. Build the indexes when a
// caller first requests decomposition or composition.
function indexCompositions(): void {
	for (const [mark, text] of compositionRows) {
		let starters = COMPOSITIONS.get(mark);
		if (!starters) {
			starters = new Map();
			COMPOSITIONS.set(mark, starters);
		}
		const pairs = Array.from(text, (c) => c.codePointAt(0)!);
		for (let i = 0; i < pairs.length; i += 2) {
			const base = pairs[i]!;
			const composed = pairs[i + 1]!;
			starters.set(base, composed);
			const prefix = DECOMPOSITIONS.get(base);
			DECOMPOSITIONS.set(composed, prefix ? [...prefix, mark] : [base, mark]);
		}
	}
}

/**
 * Decompose a codepoint if it has a canonical decomposition
 * @param cp Unicode codepoint to decompose
 * @returns Array of decomposed codepoints, or null if character has no decomposition
 */
export function decompose(cp: number): number[] | null {
	if (!DECOMPOSITIONS.size) indexCompositions();
	return DECOMPOSITIONS.get(cp) ?? null;
}

/**
 * Try to compose a base character with a combining mark
 * Returns the composed character or null if no composition exists
 * @param base Base character codepoint
 * @param combining Combining mark codepoint
 * @returns Composed character codepoint, or null if no composition exists
 */
export function tryCompose(base: number, combining: number): number | null {
	if (!COMPOSITIONS.size) indexCompositions();
	return COMPOSITIONS.get(combining)?.get(base) ?? null;
}

/**
 * Compose combining marks with their bases where possible (NFC-like)
 */
function composeMarks(infos: GlyphInfo[]): void {
	let starter: GlyphInfo | undefined;
	let previous = 0;
	let write = 0;
	for (const info of infos) {
		const ccc = getCombiningClass(info.codepoint);
		if (ccc === 0) {
			// The decomposition pass can share a starter with the caller.
			starter = {
				glyphId: info.glyphId,
				cluster: info.cluster,
				mask: info.mask,
				codepoint: info.codepoint,
			};
			infos[write++] = starter;
		} else {
			// Only a mark that remains in the output blocks later composition.
			if (starter && ccc > previous) {
				const composed = tryCompose(starter.codepoint, info.codepoint);
				if (composed !== null) {
					starter.codepoint = composed;
					continue;
				}
			}
			infos[write++] = info;
		}
		previous = ccc;
	}
	infos.length = write;
}

/**
 * Apply normalization to glyph infos
 * @param infos Array of glyph information objects
 * @param mode Normalization mode (None, Decompose, Compose, or Auto)
 * @returns Normalized array of glyph information objects
 */
export function normalize(
	infos: GlyphInfo[],
	mode: NormalizationMode,
): GlyphInfo[] {
	if (
		mode !== NormalizationMode.Decompose &&
		mode !== NormalizationMode.Compose &&
		mode !== NormalizationMode.Auto
	)
		return infos;

	const result: GlyphInfo[] = [];
	for (const info of infos) {
		const parts = decompose(info.codepoint);
		if (!parts) {
			result.push(info);
			continue;
		}
		for (const codepoint of parts) {
			result.push({
				glyphId: info.glyphId,
				cluster: info.cluster,
				mask: info.mask,
				codepoint,
			});
		}
	}
	reorderMarks(result);
	if (mode === NormalizationMode.Compose) composeMarks(result);
	return result;
}
