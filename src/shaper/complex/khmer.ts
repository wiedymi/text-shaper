import type { UnicodeBuffer } from "../../buffer/unicode-buffer.ts";
import { BufferFlags, ClusterLevel, type GlyphInfo } from "../../types.ts";

/**
 * Khmer shaper
 * Handles Khmer script syllable structure and reordering
 */

// Khmer Unicode range
const KHMER_START = 0x1780;
const KHMER_END = 0x17ff;
const KHMER_SYMBOLS_START = 0x19e0;
const KHMER_SYMBOLS_END = 0x19ff;

/**
 * Khmer character categories
 */
export enum KhmerCategory {
	Other = 0,
	Consonant = 1,
	IndependentVowel = 2,
	DependentVowel = 3,
	Coeng = 4, // Subscript sign (្)
	Register = 5, // Register shifters
	Robat = 6, // Consonant shifter (៌)
	Sign = 7,
	Anusvara = 8, // Nikahit (ំ)
	Visarga = 9, // Reahmuk (ះ)
}

/**
 * Get Khmer character category
 */
export function getKhmerCategory(cp: number): KhmerCategory {
	if (cp < KHMER_START || cp > KHMER_END) return KhmerCategory.Other;

	// Consonants (ក-ស)
	if (cp >= 0x1780 && cp <= 0x17a2) return KhmerCategory.Consonant;
	if (cp === 0x17a3 || cp === 0x17a4) return KhmerCategory.IndependentVowel;

	// Independent vowels (ឣ-ឱ)
	if (cp >= 0x17a5 && cp <= 0x17b3) return KhmerCategory.IndependentVowel;

	// Dependent vowels (ា-ៅ)
	if (cp >= 0x17b6 && cp <= 0x17c5) return KhmerCategory.DependentVowel;

	// Signs
	if (cp === 0x17c6) return KhmerCategory.Anusvara; // Nikahit
	if (cp === 0x17c7) return KhmerCategory.Visarga; // Reahmuk
	if (cp === 0x17c8) return KhmerCategory.Sign; // Yuukaleapintu

	// Register shifters
	if (cp === 0x17c9 || cp === 0x17ca) return KhmerCategory.Register;

	// Coeng (subscript marker)
	if (cp === 0x17d2) return KhmerCategory.Coeng;

	// Robat
	if (cp === 0x17cc) return KhmerCategory.Robat;

	// Other signs
	if (cp >= 0x17cb && cp <= 0x17d1) return KhmerCategory.Sign;
	if (cp >= 0x17d3 && cp <= 0x17dd) return KhmerCategory.Sign;

	return KhmerCategory.Other;
}

/**
 * Khmer feature masks
 */
export const KhmerFeatureMask = {
	pref: 0x0001, // Pre-base forms
	blwf: 0x0002, // Below-base forms
	abvf: 0x0004, // Above-base forms
	pstf: 0x0008, // Post-base forms
	cfar: 0x0010, // Conjunct form after Ra
	pres: 0x0020, // Pre-base substitutions
	abvs: 0x0040, // Above-base substitutions
	blws: 0x0080, // Below-base substitutions
	psts: 0x0100, // Post-base substitutions
	clig: 0x0200, // Contextual ligatures
} as const;

/**
 * Check if codepoint is Khmer
 */
export function isKhmer(cp: number): boolean {
	return (
		(cp >= KHMER_START && cp <= KHMER_END) ||
		(cp >= KHMER_SYMBOLS_START && cp <= KHMER_SYMBOLS_END)
	);
}

/**
 * Setup Khmer masks for feature application
 */
export function setupKhmerMasks(infos: GlyphInfo[]): void {
	let i = 0;

	while (i < infos.length) {
		const info = infos[i];
		if (!info) {
			i++;
			continue;
		}
		const cat = getKhmerCategory(info.codepoint);

		if (cat === KhmerCategory.Other) {
			i++;
			continue;
		}

		// Process syllable
		let j = i + 1;
		while (j < infos.length) {
			const nextInfo = infos[j];
			if (!nextInfo) {
				j++;
				continue;
			}
			const nextCat = getKhmerCategory(nextInfo.codepoint);

			if (nextCat === KhmerCategory.Other) break;
			if (nextCat === KhmerCategory.Consonant) {
				// Check if followed by coeng
				const prevInfo = infos[j - 1];
				if (
					prevInfo &&
					getKhmerCategory(prevInfo.codepoint) !== KhmerCategory.Coeng
				) {
					break;
				}
			}

			// Coeng + consonant = subscript consonant
			if (nextCat === KhmerCategory.Coeng && j + 1 < infos.length) {
				const afterCoeng = infos[j + 1];
				if (
					afterCoeng &&
					getKhmerCategory(afterCoeng.codepoint) === KhmerCategory.Consonant
				) {
					// Mark for below-base forms
					nextInfo.mask |= KhmerFeatureMask.blwf;
					afterCoeng.mask |= KhmerFeatureMask.blwf;
					j += 2;
					continue;
				}
			}

			// Dependent vowels
			if (nextCat === KhmerCategory.DependentVowel) {
				// Pre-base vowels: ◌េ ◌ែ ◌ៃ
				if (nextInfo.codepoint >= 0x17c1 && nextInfo.codepoint <= 0x17c3) {
					nextInfo.mask |= KhmerFeatureMask.pref;
				}
				// Above-base vowels
				else if (nextInfo.codepoint >= 0x17b7 && nextInfo.codepoint <= 0x17ba) {
					nextInfo.mask |= KhmerFeatureMask.abvf;
				}
				// Below-base vowels
				else if (
					nextInfo.codepoint === 0x17bb ||
					nextInfo.codepoint === 0x17bc ||
					nextInfo.codepoint === 0x17bd
				) {
					nextInfo.mask |= KhmerFeatureMask.blwf;
				}
				// Post-base vowels
				else {
					nextInfo.mask |= KhmerFeatureMask.pstf;
				}
			}

			// Register shifters (above)
			if (nextCat === KhmerCategory.Register) {
				nextInfo.mask |= KhmerFeatureMask.abvs;
			}

			// Robat (above)
			if (nextCat === KhmerCategory.Robat) {
				nextInfo.mask |= KhmerFeatureMask.abvs;
			}

			j++;
		}

		i = j;
	}
}

function isKhmerPlaceholder(cp: number): boolean {
	return (
		cp === 0x25cc ||
		cp === 0x2d ||
		cp === 0xa0 ||
		(cp >= 0x2010 && cp <= 0x2014) ||
		(cp >= 0x25fb && cp <= 0x25fe) ||
		(cp >= 0x30 && cp <= 0x39) ||
		(cp >= 0x17e0 && cp <= 0x17e9)
	);
}

// COENG must take a consonant. A second pre-base vowel starts a
// new syllable, including the pre-base half of a split vowel.
function needsKhmerBase(previous: number, cp: number, split: boolean): boolean {
	if (previous === 0x17d2) return true;
	if (previous < 0x1780 || previous > 0x17d3)
		return !isKhmerPlaceholder(previous);
	if (
		previous >= 0x17b6 &&
		previous <= 0x17c5 &&
		(split || (cp >= 0x17c1 && cp <= 0x17c3))
	)
		return true;
	return false;
}

/** Khmer split vowels use the original glyph for the second part. */
export function preprocessKhmer(
	buffer: UnicodeBuffer,
	hasDottedCircle = true,
	hasPrebaseVowel = true,
) {
	const { codepoints, clusters } = buffer;
	const insertCircle =
		hasDottedCircle && !(buffer.flags & BufferFlags.DoNotInsertDottedCircle);
	let result: Pick<UnicodeBuffer, "codepoints" | "clusters"> | undefined;
	for (let i = 0; i < codepoints.length; i++) {
		const cp = codepoints[i]!;
		const split =
			hasPrebaseVowel &&
			((cp >= 0x17be && cp <= 0x17c0) || cp === 0x17c4 || cp === 0x17c5);
		const previous = codepoints[i - 1] ?? 0;
		const orphan =
			insertCircle &&
			cp >= 0x17b6 &&
			(cp <= 0x17d3 || cp === 0x17dd) &&
			needsKhmerBase(previous, cp, split);
		if (split || orphan) {
			result ??= {
				codepoints: codepoints.slice(0, i),
				clusters: clusters.slice(0, i),
			};
			if (orphan) {
				result.codepoints.push(0x25cc);
				// The inserted base inherits the orphan mark's grapheme cluster.
				result.clusters.push(
					buffer.clusterLevel === ClusterLevel.MonotoneGraphemes && i > 0
						? clusters[i - 1]!
						: clusters[i]!,
				);
			}
			if (split) {
				result.codepoints.push(0x17c1);
				result.clusters.push(clusters[i]!);
			}
		}
		if (result) {
			result.codepoints.push(cp);
			result.clusters.push(clusters[i]!);
		}
	}
	return result ?? buffer;
}

function isKhmerBase(cp: number): boolean {
	if (cp === 0x25cc) return true;
	const category = getKhmerCategory(cp);
	return (
		category === KhmerCategory.Consonant ||
		category === KhmerCategory.IndependentVowel
	);
}

/** Keep COENG pairs together while moving RO and pre-base vowels. */
export function reorderKhmer(
	infos: GlyphInfo[],
	clusterLevel = ClusterLevel.MonotoneGraphemes,
): void {
	let i = 0;
	while (i < infos.length) {
		const start = i;
		const base = infos[i++];
		if (!base || !isKhmerBase(base.codepoint)) continue;

		// A Khmer syllable has at most two subscripts.
		for (let n = 0; n < 2 && infos[i]?.codepoint === 0x17d2; n++) {
			const coeng = infos[i]!;
			const next = infos[i + 1];
			if (!next || !isKhmerBase(next.codepoint)) break;
			if (clusterLevel === ClusterLevel.MonotoneGraphemes) {
				coeng.cluster = base.cluster;
				const cluster = next.cluster;
				for (
					let j = i + 1;
					j < infos.length && infos[j]!.cluster === cluster;
					j++
				)
					infos[j]!.cluster = base.cluster;
			}
			if (next.codepoint === 0x179a) {
				// The pref lookup expects COENG RO before the base.
				infos.copyWithin(start + 2, start, i);
				infos[start] = coeng;
				infos[start + 1] = next;
				if (clusterLevel !== ClusterLevel.Characters) {
					for (let j = start; j <= i + 1; j++) infos[j]!.cluster = base.cluster;
				}
			}
			i += 2;
		}

		if (infos[i]?.codepoint === 0x17c9 || infos[i]?.codepoint === 0x17ca) i++;
		const vowel = infos[i];
		if (vowel && vowel.codepoint >= 0x17c1 && vowel.codepoint <= 0x17c3) {
			infos.copyWithin(start + 1, start, i);
			infos[start] = vowel;
			if (clusterLevel !== ClusterLevel.Characters) {
				const cluster = vowel.cluster;
				for (let j = start; j <= i; j++) infos[j]!.cluster = base.cluster;
				// Include the second half of a split vowel.
				for (
					let j = i + 1;
					j < infos.length && infos[j]!.cluster === cluster;
					j++
				)
					infos[j]!.cluster = base.cluster;
			}
			i++;
		}
	}
}
