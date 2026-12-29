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
	// Only characters after the start of a syllable get feature masks.
	// An ordinary consonant begins a new one. COENG consumes the following
	// consonant before it can start a syllable of its own.
	let inSyllable = false;
	for (let i = 0; i < infos.length; i++) {
		const info = infos[i];
		if (!info) continue;
		const cp = info.codepoint;
		const category = getKhmerCategory(cp);
		if (!inSyllable || category === KhmerCategory.Other) {
			inSyllable = category !== KhmerCategory.Other;
			continue;
		}
		switch (category) {
			case KhmerCategory.Coeng: {
				const next = infos[i + 1];
				if (
					next &&
					getKhmerCategory(next.codepoint) === KhmerCategory.Consonant
				) {
					info.mask |= KhmerFeatureMask.blwf;
					next.mask |= KhmerFeatureMask.blwf;
					i++;
				}
				break;
			}
			case KhmerCategory.DependentVowel:
				if (cp >= 0x17c1 && cp <= 0x17c3) info.mask |= KhmerFeatureMask.pref;
				else if (cp >= 0x17b7 && cp <= 0x17ba)
					info.mask |= KhmerFeatureMask.abvf;
				else if (cp >= 0x17bb && cp <= 0x17bd)
					info.mask |= KhmerFeatureMask.blwf;
				else info.mask |= KhmerFeatureMask.pstf;
				break;
			case KhmerCategory.Register:
			case KhmerCategory.Robat:
				info.mask |= KhmerFeatureMask.abvs;
				break;
		}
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

function isKhmerConsonant(cp: number): boolean {
	// Consonants and independent vowels can both follow COENG.
	return cp >= 0x1780 && cp <= 0x17b3;
}

// The vowel slots are optional but must occur in order. Intervening
// signs do not reset the last occupied slot.
enum KhmerStage {
	None,
	Base,
	Register,
	Stack,
	Signs,
	Pre,
	Below,
	Above,
	Post,
	Final,
}

function isRegister(cp: number): boolean {
	return cp === 0x17c9 || cp === 0x17ca || cp === 0x17cc;
}

function followsKhmerJoiner(cp: number): boolean {
	return (
		(cp >= 0x17b7 && cp <= 0x17ba) ||
		cp === 0x17c6 ||
		(cp >= 0x17c9 && cp <= 0x17d1)
	);
}

function vowelStage(cp: number): KhmerStage {
	if (cp >= 0x17c1 && cp <= 0x17c3) return KhmerStage.Pre;
	if (cp >= 0x17bb && cp <= 0x17bd) return KhmerStage.Below;
	if ((cp >= 0x17b7 && cp <= 0x17ba) || cp === 0x17be) return KhmerStage.Above;
	return KhmerStage.Post;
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
	let stage: KhmerStage = KhmerStage.None;
	let joinStart = -1;
	let result: Pick<UnicodeBuffer, "codepoints" | "clusters"> | undefined;
	for (let i = 0; i < codepoints.length; i++) {
		const cp = codepoints[i]!;
		const split =
			hasPrebaseVowel &&
			((cp >= 0x17be && cp <= 0x17c0) || cp === 0x17c4 || cp === 0x17c5);
		let orphan = false;
		if (insertCircle) {
			if (isKhmerConsonant(cp)) {
				if (codepoints[i - 1] !== 0x17d2) stage = KhmerStage.Base;
			} else if (cp === 0x200c || cp === 0x200d) {
				if (codepoints[i - 1] !== 0x200d && codepoints[i - 1] !== 0x200c)
					joinStart = i;
				const next = codepoints[i + 1] ?? 0;
				// A run can introduce a sign. An above vowel takes one joiner.
				if (
					next !== 0x200c &&
					next !== 0x200d &&
					(!followsKhmerJoiner(next) ||
						(i > joinStart && next !== 0x17c6) ||
						(isRegister(next) && !isKhmerConsonant(codepoints[i - 1] ?? 0)))
				)
					stage = KhmerStage.None;
			} else if (cp < 0x17b6 || (cp > 0x17d3 && cp !== 0x17dd)) {
				stage = isKhmerPlaceholder(cp) ? KhmerStage.Register : KhmerStage.None;
			} else {
				orphan = stage === KhmerStage.None;
				if (cp <= 0x17c5) {
					const slot = vowelStage(cp);
					orphan ||= stage >= (split ? KhmerStage.Pre : slot);
					stage = slot;
				} else if (cp === 0x17d2) {
					// A subscript after a vowel closes the vowel group. A bare
					// COENG is allowed only before that group has started.
					const pair = isKhmerConsonant(codepoints[i + 1] ?? 0);
					orphan ||=
						stage === KhmerStage.Final || (!pair && stage >= KhmerStage.Signs);
					stage = !pair
						? KhmerStage.None
						: !orphan && stage >= KhmerStage.Signs
							? KhmerStage.Final
							: KhmerStage.Register;
				} else if (isRegister(cp)) {
					orphan ||= stage > KhmerStage.Register;
					stage =
						stage === KhmerStage.Base ? KhmerStage.Register : KhmerStage.Stack;
				} else if (
					cp === 0x17c7 ||
					cp === 0x17c8 ||
					cp === 0x17d3 ||
					cp === 0x17dd
				) {
					stage = KhmerStage.Final;
				} else {
					orphan ||= stage === KhmerStage.Final;
					if (orphan || stage < KhmerStage.Signs) stage = KhmerStage.Signs;
				}
			}
		}
		if (split || orphan) {
			result ??= {
				codepoints: codepoints.slice(0, i),
				clusters: clusters.slice(0, i),
			};
			if (orphan) {
				// An above-base vowel or sign can start with a joiner. Keep
				// them together when supplying the missing base.
				const prev = codepoints[i - 1];
				const joined =
					(prev === 0x200c || prev === 0x200d) &&
					followsKhmerJoiner(cp) &&
					!isRegister(cp);
				if (joined) {
					const from = cp === 0x17c6 ? joinStart : i - 1;
					const length = result.codepoints.length - (i - from);
					result.codepoints.length = result.clusters.length = length;
					const cluster =
						buffer.clusterLevel === ClusterLevel.MonotoneGraphemes &&
						codepoints[from] === 0x200d &&
						from > 0
							? clusters[from - 1]!
							: clusters[from]!;
					result.codepoints.push(0x25cc);
					result.clusters.push(cluster);
					for (let j = from; j < i; j++) {
						result.codepoints.push(codepoints[j]!);
						result.clusters.push(j === from ? cluster : clusters[j]!);
					}
				} else {
					result.codepoints.push(0x25cc);
					// The inserted base inherits the orphan mark's grapheme cluster.
					result.clusters.push(
						buffer.clusterLevel === ClusterLevel.MonotoneGraphemes && i > 0
							? clusters[i - 1]!
							: clusters[i]!,
					);
				}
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

function setKhmerSyllable(info: GlyphInfo, syllable: number, afterRo: boolean) {
	const cfar = KhmerFeatureMask.cfar;
	info.mask = (info.mask & (0xffff ^ cfar)) | syllable | (afterRo ? cfar : 0);
}

/** Keep COENG pairs together while moving RO and pre-base vowels. */
export function reorderKhmer(
	infos: GlyphInfo[],
	clusterLevel = ClusterLevel.MonotoneGraphemes,
	trackSyllables = false,
): void {
	const moved: GlyphInfo[] = [];
	let syllable = 0;
	let i = 0;
	while (i < infos.length) {
		const start = i;
		const base = infos[i++];
		if (!base) continue;
		if (trackSyllables) {
			syllable = (syllable + 0x10000) | 0;
			setKhmerSyllable(base, syllable, false);
		}
		if (
			!isKhmerConsonant(base.codepoint) &&
			!isKhmerPlaceholder(base.codepoint)
		)
			continue;
		let write = i,
			mergeEnd = start,
			tail = base.cluster;
		// Mark the logical tail before COENG RO moves in front of the base.
		let afterRo = false;
		while (i < infos.length) {
			const glyph = infos[i];
			if (!glyph) break;
			const cp = glyph.codepoint;
			if (cp === 0x200c || cp === 0x200d) {
				const next = infos[i + 1]?.codepoint ?? 0;
				if (next !== 0x200c && next !== 0x200d && !followsKhmerJoiner(next))
					break;
			} else if (cp < 0x17b6 || cp > 0x17d2) break;
			if (cp === 0x17d2) {
				const next = infos[i + 1];
				if (!next || !isKhmerConsonant(next.codepoint)) break;
				const ro = next.codepoint === 0x179a;
				if (trackSyllables) {
					setKhmerSyllable(glyph, syllable, afterRo);
					setKhmerSyllable(next, syllable, afterRo);
					afterRo ||= ro;
				}
				if (
					(clusterLevel === ClusterLevel.MonotoneGraphemes &&
						(ro || glyph.cluster === base.cluster)) ||
					(ro && clusterLevel === ClusterLevel.MonotoneCharacters)
				) {
					mergeEnd = i + 2;
					tail = next.cluster;
				}
				if (ro) moved.push(next, glyph);
				else {
					if (write !== i) {
						infos[write] = glyph;
						infos[write + 1] = next;
					}
					write += 2;
				}
				i += 2;
				continue;
			}
			if (trackSyllables) setKhmerSyllable(glyph, syllable, afterRo);
			if (cp >= 0x17c1 && cp <= 0x17c3) {
				moved.push(glyph);
				if (clusterLevel !== ClusterLevel.Characters) {
					mergeEnd = i + 1;
					tail = glyph.cluster;
				}
			} else {
				if (write !== i) infos[write] = glyph;
				write++;
			}
			i++;
		}
		if (moved.length) {
			// Each later pre-base form goes in front of the preceding ones.
			// Shift the remaining glyphs only once, even for repeated COENG RO.
			infos.copyWithin(start + moved.length, start, write);
			for (let j = 0; j < moved.length; j++)
				infos[start + j] = moved[moved.length - j - 1]!;
			moved.length = 0;
		}
		if (mergeEnd > start) {
			// Include the rest of a split vowel or a subscript's grapheme.
			if (tail !== base.cluster)
				while (mergeEnd < infos.length && infos[mergeEnd]?.cluster === tail)
					mergeEnd++;
			for (let k = start; k < mergeEnd; k++) infos[k]!.cluster = base.cluster;
		}
	}
}
