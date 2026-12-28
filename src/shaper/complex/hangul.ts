import type { UnicodeBuffer } from "../../buffer/unicode-buffer.ts";
import type { Font } from "../../font/font.ts";
import { BufferFlags, ClusterLevel, type GlyphInfo } from "../../types.ts";

/**
 * Hangul shaper for Korean text
 * Handles Jamo composition and syllable block formation
 */

// Hangul Unicode ranges
const HANGUL_BASE = 0xac00; // First precomposed syllable (가)
const HANGUL_END = 0xd7a3; // Last precomposed syllable (힣)

const JAMO_L_BASE = 0x1100; // Leading consonant (choseong) base
const JAMO_V_BASE = 0x1161; // Vowel (jungseong) base
const JAMO_T_BASE = 0x11a7; // Trailing consonant (jongseong) base - 0x11a8 is first real one

const JAMO_L_COUNT = 19; // Number of leading consonants
const JAMO_V_COUNT = 21; // Number of vowels
const JAMO_T_COUNT = 28; // Number of trailing consonants (including none)

const JAMO_VT_COUNT = JAMO_V_COUNT * JAMO_T_COUNT; // 588
const _JAMO_LVT_COUNT = JAMO_L_COUNT * JAMO_VT_COUNT; // 11172

// Compatibility Jamo (for conversion)
const COMPAT_JAMO_START = 0x3131;
const COMPAT_JAMO_END = 0x318e;

// Hangul Jamo Extended-A (old Korean)
const JAMO_EXT_A_START = 0xa960;
const JAMO_EXT_A_END = 0xa97c;

// Hangul Jamo Extended-B (old Korean)
const JAMO_EXT_B_START = 0xd7b0;
const JAMO_EXT_B_END = 0xd7fb;

/**
 * Check if codepoint is a Hangul syllable
 */
export function isHangulSyllable(cp: number): boolean {
	return cp >= HANGUL_BASE && cp <= HANGUL_END;
}

export function isHangulTone(cp: number): boolean {
	return cp === 0x302e || cp === 0x302f;
}

/**
 * Check if codepoint is a Hangul Jamo (conjoining)
 */
export function isHangulJamo(cp: number): boolean {
	return (
		(cp >= JAMO_L_BASE && cp <= 0x11ff) ||
		(cp >= JAMO_EXT_A_START && cp <= JAMO_EXT_A_END) ||
		(cp >= JAMO_EXT_B_START && cp <= JAMO_EXT_B_END)
	);
}

/**
 * Check if codepoint is a leading consonant (L)
 */
export function isJamoL(cp: number): boolean {
	return (
		(cp >= JAMO_L_BASE && cp < JAMO_L_BASE + JAMO_L_COUNT) ||
		(cp >= JAMO_EXT_A_START && cp <= JAMO_EXT_A_END)
	);
}

/**
 * Check if codepoint is a vowel (V)
 */
export function isJamoV(cp: number): boolean {
	return (
		(cp >= JAMO_V_BASE && cp < JAMO_V_BASE + JAMO_V_COUNT) ||
		(cp >= 0xd7b0 && cp <= 0xd7c6)
	);
}

/**
 * Check if codepoint is a trailing consonant (T)
 */
export function isJamoT(cp: number): boolean {
	return (
		(cp > JAMO_T_BASE && cp <= JAMO_T_BASE + JAMO_T_COUNT - 1) ||
		(cp >= 0xd7cb && cp <= 0xd7fb)
	);
}

/**
 * Decompose a precomposed Hangul syllable into Jamo
 */
export function decomposeHangul(cp: number): number[] {
	if (!isHangulSyllable(cp)) return [cp];

	const syllableIndex = cp - HANGUL_BASE;
	const l = Math.floor(syllableIndex / JAMO_VT_COUNT);
	const v = Math.floor((syllableIndex % JAMO_VT_COUNT) / JAMO_T_COUNT);
	const t = syllableIndex % JAMO_T_COUNT;

	const result = [JAMO_L_BASE + l, JAMO_V_BASE + v];
	if (t > 0) {
		result.push(JAMO_T_BASE + t);
	}
	return result;
}

/**
 * Compose Jamo into a precomposed Hangul syllable
 */
export function composeHangul(
	l: number,
	v: number,
	t: number = 0,
): number | null {
	// Normalize indices
	const lIndex = l - JAMO_L_BASE;
	const vIndex = v - JAMO_V_BASE;
	const tIndex = t === 0 ? 0 : t - JAMO_T_BASE;

	if (lIndex < 0 || lIndex >= JAMO_L_COUNT) return null;
	if (vIndex < 0 || vIndex >= JAMO_V_COUNT) return null;
	if (tIndex < 0 || tIndex >= JAMO_T_COUNT) return null;

	return HANGUL_BASE + lIndex * JAMO_VT_COUNT + vIndex * JAMO_T_COUNT + tIndex;
}

/**
 * Hangul syllable types
 */
export enum HangulSyllableType {
	NotApplicable = 0,
	LeadingJamo = 1, // L
	VowelJamo = 2, // V
	TrailingJamo = 3, // T
	LVSyllable = 4, // LV (no trailing)
	LVTSyllable = 5, // LVT (with trailing)
}

/**
 * Get the syllable type of a codepoint
 */
export function getHangulSyllableType(cp: number): HangulSyllableType {
	// Old Korean letters and fillers can join a syllable even when there
	// is no precomposed character for the sequence.
	if (cp >= JAMO_L_BASE && cp <= 0x11ff) {
		if (cp < 0x1160) return HangulSyllableType.LeadingJamo;
		if (cp <= JAMO_T_BASE) return HangulSyllableType.VowelJamo;
		return HangulSyllableType.TrailingJamo;
	}
	if (isJamoL(cp)) return HangulSyllableType.LeadingJamo;
	if (isJamoV(cp)) return HangulSyllableType.VowelJamo;
	if (isJamoT(cp)) return HangulSyllableType.TrailingJamo;

	if (isHangulSyllable(cp)) {
		const syllableIndex = cp - HANGUL_BASE;
		const t = syllableIndex % JAMO_T_COUNT;
		return t === 0
			? HangulSyllableType.LVSyllable
			: HangulSyllableType.LVTSyllable;
	}

	return HangulSyllableType.NotApplicable;
}

/**
 * Feature masks for Hangul
 */
export const HangulFeatureMask = {
	ljmo: 0x0001, // Leading jamo forms
	vjmo: 0x0002, // Vowel jamo forms
	tjmo: 0x0004, // Trailing jamo forms
} as const;

/**
 * Setup Hangul masks for feature application
 */
export function setupHangulMasks(
	infos: GlyphInfo[],
	start = 0,
	mergeClusters = false,
): void {
	for (let i = start; i < infos.length; i++) {
		const info = infos[i]!;
		if (mergeClusters) info.cluster = infos[start]!.cluster;
		const type = getHangulSyllableType(info.codepoint);

		switch (type) {
			case HangulSyllableType.LeadingJamo:
				info.mask |= HangulFeatureMask.ljmo;
				break;
			case HangulSyllableType.VowelJamo:
				info.mask |= HangulFeatureMask.vjmo;
				break;
			case HangulSyllableType.TrailingJamo:
				info.mask |= HangulFeatureMask.tjmo;
				break;
			case HangulSyllableType.LVSyllable:
			case HangulSyllableType.LVTSyllable:
				// Precomposed syllables don't need special features
				break;
		}
	}
}

/**
 * Normalize Hangul - compose Jamo sequences into syllables where possible
 */
export function normalizeHangul(
	infos: GlyphInfo[],
	font?: Pick<Font, "glyphId"> & Partial<Pick<Font, "advanceWidth">>,
	mergeClusters = false,
	context?: UnicodeBuffer,
): GlyphInfo[] {
	const result: GlyphInfo[] = [];
	let syllableStart = -1;
	for (let i = 0; i < infos.length; i++) {
		const info = infos[i];
		if (!info) continue;
		const cp = info.codepoint;
		if (isHangulTone(cp) && info.glyphId && font?.advanceWidth) {
			// A spacing tone belongs to the left of the syllable. A zero-width
			// tone is already designed to overprint from the right.
			const spacing = font.advanceWidth(info.glyphId) !== 0;
			if (syllableStart >= 0) {
				if (spacing) {
					if (context?.clusterLevel !== ClusterLevel.Characters) {
						info.cluster = result[syllableStart]!.cluster;
						for (let j = syllableStart + 1; j < result.length; j++)
							result[j]!.cluster = info.cluster;
					}
					result.splice(syllableStart, 0, info);
				} else result.push(info);
			} else {
				const id =
					!((context?.flags ?? 0) & BufferFlags.DoNotInsertDottedCircle) &&
					font.glyphId(0x25cc);
				if (id) {
					const circle = { ...info, codepoint: 0x25cc, glyphId: id };
					if (spacing) result.push(info, circle);
					else result.push(circle, info);
				} else result.push(info);
			}
			syllableStart = -1;
			continue;
		}
		const type = getHangulSyllableType(cp);
		const next = infos[i + 1];
		const pair =
			type === HangulSyllableType.LeadingJamo &&
			next &&
			getHangulSyllableType(next.codepoint) === HangulSyllableType.VowelJamo;
		const tail = pair
			? infos[i + 2]
			: type === HangulSyllableType.LVSyllable
				? next
				: undefined;
		const trailing =
			tail &&
			getHangulSyllableType(tail.codepoint) === HangulSyllableType.TrailingJamo
				? tail
				: undefined;
		const start = result.length;
		syllableStart = start;
		if (pair || trailing) {
			// Marks following the last Jamo already share its cluster. Keep
			// them with the syllable even if that Jamo is composed away.
			const last = (trailing ?? next)!.cluster;
			if (mergeClusters && last !== info.cluster) {
				const end = i + (pair && trailing ? 3 : 2);
				for (
					let j = i + 1;
					j < infos.length && (j < end || infos[j]!.cluster === last);
					j++
				)
					infos[j]!.cluster = info.cluster;
			}
			const composed = pair
				? composeHangul(cp, next.codepoint, trailing?.codepoint)
				: trailing!.codepoint < JAMO_T_BASE + JAMO_T_COUNT
					? cp + (trailing!.codepoint - JAMO_T_BASE)
					: null;
			if (composed !== null) {
				const glyphId = font ? font.glyphId(composed) : info.glyphId;
				if (!font || glyphId) {
					result.push({ ...info, glyphId, codepoint: composed });
					i += pair && trailing ? 2 : 1;
					continue;
				}
			}
			if (pair) {
				result.push(info, next);
				i++;
				if (trailing) {
					result.push(trailing);
					i++;
				}
				setupHangulMasks(result, start);
				continue;
			}
		}
		// Keep the original glyph unless all of its parts are available.
		// A supported LV can also need this fallback when followed by a T.
		if (font && isHangulSyllable(cp) && (!info.glyphId || trailing)) {
			const parts = decomposeHangul(cp);
			for (const codepoint of parts) {
				const glyphId = font.glyphId(codepoint);
				if (!glyphId) break;
				result.push({ ...info, glyphId, codepoint });
			}
			if (result.length - start === parts.length) {
				if (trailing) {
					result.push(trailing);
					i++;
				}
				setupHangulMasks(result, start);
				continue;
			}
			result.length = start;
		}
		if (!info.glyphId || !isHangulSyllable(cp)) syllableStart = -1;
		result.push(info);
	}
	return result;
}

/**
 * Check if codepoint is Korean (Hangul or Jamo)
 */
export function isKorean(cp: number): boolean {
	return (
		isHangulSyllable(cp) ||
		isHangulJamo(cp) ||
		(cp >= COMPAT_JAMO_START && cp <= COMPAT_JAMO_END)
	);
}
