import { ClusterLevel, type GlyphInfo } from "../../types.ts";

/**
 * Myanmar shaper
 * Handles Myanmar script syllable structure and reordering
 */

// Myanmar Unicode ranges
const MYANMAR_START = 0x1000;
const MYANMAR_END = 0x109f;
const MYANMAR_EXT_A_START = 0xaa60;
const MYANMAR_EXT_A_END = 0xaa7f;
const MYANMAR_EXT_B_START = 0xa9e0;
const MYANMAR_EXT_B_END = 0xa9ff;

/**
 * Myanmar character categories
 */
export enum MyanmarCategory {
	Other = 0,
	Consonant = 1,
	IndependentVowel = 2,
	DependentVowel = 3,
	Medial = 4,
	Asat = 5, // Killer (္)
	Anusvara = 6, // Dot below
	Visarga = 7, // Visarga
	Sign = 8,
	Number = 9,
	Placeholder = 10, // Placeholder for visible virama
}

/**
 * Get Myanmar character category
 */
export function getMyanmarCategory(cp: number): MyanmarCategory {
	// Main Myanmar block
	if (cp >= MYANMAR_START && cp <= MYANMAR_END) {
		// Consonants (က-အ)
		if (cp >= 0x1000 && cp <= 0x1021) return MyanmarCategory.Consonant;
		if (cp >= 0x1023 && cp <= 0x1027) return MyanmarCategory.IndependentVowel;
		if (cp >= 0x1029 && cp <= 0x102a) return MyanmarCategory.IndependentVowel;

		// Dependent vowels
		if (cp >= 0x102b && cp <= 0x1035) return MyanmarCategory.DependentVowel;

		// Anusvara
		if (cp === 0x1036) return MyanmarCategory.Anusvara;

		// Dot below (asat indicator)
		if (cp === 0x1037) return MyanmarCategory.Sign;

		// Visarga
		if (cp === 0x1038) return MyanmarCategory.Visarga;

		// Asat (killer/virama)
		if (cp === 0x1039) return MyanmarCategory.Asat;
		if (cp === 0x103a) return MyanmarCategory.Asat;

		// Medials (ျ ြ ွ ှ)
		if (cp >= 0x103b && cp <= 0x103e) return MyanmarCategory.Medial;

		// More consonants (ဿ, etc.)
		if (cp >= 0x103f && cp <= 0x1049) {
			if (cp === 0x103f) return MyanmarCategory.Consonant;
			return MyanmarCategory.Number;
		}

		// Signs and digits
		if (cp >= 0x104a && cp <= 0x104f) return MyanmarCategory.Sign;
		if (cp >= 0x1050 && cp <= 0x1059) return MyanmarCategory.Consonant;

		// Extended consonants
		if (cp >= 0x105a && cp <= 0x105d) return MyanmarCategory.Consonant;
		if (cp >= 0x1060 && cp <= 0x1061) return MyanmarCategory.Consonant;
		if (cp >= 0x1062 && cp <= 0x1064) return MyanmarCategory.DependentVowel;
		if (cp >= 0x1065 && cp <= 0x1066) return MyanmarCategory.Consonant;
		if (cp >= 0x1067 && cp <= 0x106d) return MyanmarCategory.DependentVowel;
		if (cp >= 0x106e && cp <= 0x1070) return MyanmarCategory.Consonant;
		if (cp >= 0x1071 && cp <= 0x1074) return MyanmarCategory.DependentVowel;
		if (cp >= 0x1075 && cp <= 0x1081) return MyanmarCategory.Consonant;
		if (cp >= 0x1082 && cp <= 0x1082) return MyanmarCategory.Medial;
		if (cp >= 0x1083 && cp <= 0x108c) return MyanmarCategory.DependentVowel;
		if (cp === 0x108d) return MyanmarCategory.Sign;
		if (cp === 0x108e) return MyanmarCategory.Consonant;
		if (cp === 0x108f) return MyanmarCategory.Sign;
		if (cp >= 0x1090 && cp <= 0x1099) return MyanmarCategory.Number;
	}

	// Myanmar Extended-A
	if (cp >= MYANMAR_EXT_A_START && cp <= MYANMAR_EXT_A_END) {
		if (cp >= 0xaa60 && cp <= 0xaa76) return MyanmarCategory.Consonant;
		if (cp >= 0xaa77 && cp <= 0xaa79) return MyanmarCategory.Sign;
		if (cp === 0xaa7a) return MyanmarCategory.Consonant;
		if (cp === 0xaa7b) return MyanmarCategory.Sign;
		if (cp === 0xaa7c) return MyanmarCategory.Sign;
		if (cp === 0xaa7d) return MyanmarCategory.Sign;
		if (cp >= 0xaa7e && cp <= 0xaa7f) return MyanmarCategory.Consonant;
	}

	// Myanmar Extended-B
	if (cp >= MYANMAR_EXT_B_START && cp <= MYANMAR_EXT_B_END) {
		if (cp >= 0xa9e0 && cp <= 0xa9e4) return MyanmarCategory.Consonant;
		if (cp === 0xa9e5) return MyanmarCategory.DependentVowel;
		if (cp >= 0xa9e6 && cp <= 0xa9ef) return MyanmarCategory.Consonant;
		if (cp >= 0xa9f0 && cp <= 0xa9f9) return MyanmarCategory.Number;
		if (cp >= 0xa9fa && cp <= 0xa9fe) return MyanmarCategory.Consonant;
	}

	return MyanmarCategory.Other;
}

/**
 * Myanmar feature masks
 */
export const MyanmarFeatureMask = {
	rphf: 0x0001, // Reph forms
	pref: 0x0002, // Pre-base forms
	blwf: 0x0004, // Below-base forms
	pstf: 0x0008, // Post-base forms
	pres: 0x0010, // Pre-base substitutions
	abvs: 0x0020, // Above-base substitutions
	blws: 0x0040, // Below-base substitutions
	psts: 0x0080, // Post-base substitutions
} as const;

/**
 * Check if codepoint is Myanmar
 */
export function isMyanmar(cp: number): boolean {
	return (
		(cp >= MYANMAR_START && cp <= MYANMAR_END) ||
		(cp >= MYANMAR_EXT_A_START && cp <= MYANMAR_EXT_A_END) ||
		(cp >= MYANMAR_EXT_B_START && cp <= MYANMAR_EXT_B_END)
	);
}

// Unicode gives both vowel signs the Left positional category.
function isPreBaseVowel(cp: number): boolean {
	return cp === 0x1031 || cp === 0x1084;
}

/**
 * Setup Myanmar masks for feature application
 */
export function setupMyanmarMasks(infos: GlyphInfo[]): void {
	let inSyllable = false;
	for (let i = 0; i < infos.length; i++) {
		const info = infos[i];
		if (!info) continue;
		const cp = info.codepoint;
		const category = getMyanmarCategory(cp);
		if (!inSyllable || category === MyanmarCategory.Other) {
			inSyllable = category !== MyanmarCategory.Other;
			continue;
		}
		switch (category) {
			case MyanmarCategory.Asat: {
				info.mask |= MyanmarFeatureMask.blwf;
				const next = infos[i + 1];
				if (
					next &&
					getMyanmarCategory(next.codepoint) === MyanmarCategory.Consonant
				) {
					next.mask |= MyanmarFeatureMask.blwf;
					i++;
				}
				break;
			}
			case MyanmarCategory.Medial:
				if (cp === 0x103b || cp === 0x103c)
					info.mask |= MyanmarFeatureMask.pref;
				else if (cp === 0x103d || cp === 0x103e)
					info.mask |= MyanmarFeatureMask.blwf;
				break;
			case MyanmarCategory.DependentVowel:
				if (isPreBaseVowel(cp)) info.mask |= MyanmarFeatureMask.pref;
				else if (cp === 0x102d || cp === 0x102e || cp === 0x1032)
					info.mask |= MyanmarFeatureMask.abvs;
				else if (cp === 0x102f || cp === 0x1030)
					info.mask |= MyanmarFeatureMask.blws;
				else info.mask |= MyanmarFeatureMask.psts;
				break;
			case MyanmarCategory.Anusvara:
			case MyanmarCategory.Sign:
				info.mask |= MyanmarFeatureMask.abvs;
				break;
		}
	}
}

function isKinziStart(cp: number): boolean {
	return cp === 0x1004 || cp === 0x101b || cp === 0x105a;
}

function isMyanmarBase(cp: number): boolean {
	if (cp === 0x25cc) return true;
	const category = getMyanmarCategory(cp);
	return (
		category === MyanmarCategory.Consonant ||
		category === MyanmarCategory.IndependentVowel
	);
}

function isMyanmarPlaceholder(cp: number): boolean {
	return (
		(cp >= 0x30 && cp <= 0x39) ||
		(cp >= 0x1040 && cp <= 0x104b) ||
		cp === 0x104e ||
		cp === 0x2d ||
		cp === 0xa0 ||
		(cp >= 0x2010 && cp <= 0x2014)
	);
}

function isKinzi(codepoints: number[], start: number): boolean {
	return (
		isKinziStart(codepoints[start] ?? 0) && codepoints[start - 1] !== 0x1039
	);
}

// Within the main vowel group, repeated signs of the same kind are valid.
enum VowelOrder {
	Other,
	Pre,
	Above,
	Below,
	Anusvara,
	Dot,
}
function vowelOrder(cp: number): VowelOrder {
	if (isPreBaseVowel(cp)) return VowelOrder.Pre;
	if (cp === 0x102d || cp === 0x102e || (cp >= 0x1033 && cp <= 0x1035))
		return VowelOrder.Above;
	if (cp === 0x102f || cp === 0x1030) return VowelOrder.Below;
	if (cp === 0x1032 || cp === 0x1036) return VowelOrder.Anusvara;
	if (cp === 0x1037) return VowelOrder.Dot;
	return VowelOrder.Other;
}

/** Return the source index for a missing base, or -1 for a valid continuation. */
export function myanmarBaseIndex(codepoints: number[], i: number): number {
	const previousScalar = codepoints[i - 1] ?? 0;
	const scalar = codepoints[i] ?? 0;
	// Shan E follows the same syllable rules as E. Keep the original scalar
	// for glyph mapping and reordering.
	const previous = isPreBaseVowel(previousScalar) ? 0x1031 : previousScalar;
	const cp = isPreBaseVowel(scalar) ? 0x1031 : scalar;
	if (previous === 0x1039) {
		if (codepoints[i - 2] === 0x103a && isKinzi(codepoints, i - 3))
			return isMyanmarBase(cp) || isMyanmarPlaceholder(cp) ? -1 : i - 3;
		return cp >= 0x102b && cp <= 0x103e ? i : -1;
	}
	if (cp < 0x102b || cp > 0x103e) return -1;
	if (!isMyanmar(previous))
		return previous === 0x25cc ||
			isMyanmarPlaceholder(previous) ||
			(previous >= 0xfe00 && previous <= 0xfe0f)
			? -1
			: i;
	if (previous === 0x104c || previous === 0x104d || previous === 0x104f)
		return i;
	// Asat can close a medial group, a post-base vowel or a dot below.
	// Each permits a different continuation.
	if (previous === 0x103a) {
		const before = codepoints[i - 2];
		if (before === 0x1037 && cp !== 0x1038 && cp !== 0x102b && cp !== 0x102c)
			return i;
		if (cp >= 0x103b || cp === 0x1031 || cp === 0x102f || cp === 0x1030) {
			let j = i - 2;
			while (codepoints[j] === 0x103a) j--;
			if (codepoints[j] === 0x102b || codepoints[j] === 0x102c) return i;
		}
		// A post-base vowel can include medial Ha followed by multiple
		// Asats. Without the vowel the medial takes only one Asat.
		if (
			before === 0x103e &&
			cp === 0x103a &&
			(codepoints[i - 3] === 0x102b || codepoints[i - 3] === 0x102c)
		)
			return -1;
		if ((before === 0x103d || before === 0x103e) && cp >= 0x103a) return i;
		if (before === 0x103b && (cp === 0x103a || cp === 0x103b)) return i;
	}
	if (previous < 0x102b || previous > 0x103e) return -1;
	if (cp === 0x1039)
		return previous === 0x103a && isKinzi(codepoints, i - 2) ? -1 : i;
	if (cp === 0x103a)
		return previous === 0x103c ||
			previous === 0x1038 ||
			(previous >= 0x102d && previous <= 0x1036)
			? i
			: -1;
	// Medials occur in Ya, Ra, Wa, Ha order. Ha can also follow a post vowel.
	if (cp >= 0x103b) {
		if (previous === 0x103a) return -1;
		if (previous >= 0x103b) return previous >= cp ? i : -1;
		return cp === 0x103e && previous <= 0x102c ? -1 : i;
	}
	if (previous === 0x1038) return cp === 0x1038 ? -1 : i;
	const order = vowelOrder(cp);
	if (!order) return -1;
	if (previous <= 0x102c)
		return order === VowelOrder.Pre || order === VowelOrder.Below ? i : -1;
	// Above vowels and medial Ha can extend a post vowel group.
	if (order === VowelOrder.Pre || order === VowelOrder.Below) {
		let j = i - 1;
		while (j > 0 && vowelOrder(codepoints[j]!) === VowelOrder.Above) j--;
		if (codepoints[j] === 0x103a) j--;
		if (codepoints[j] === 0x103e) j--;
		if (codepoints[j] === 0x102b || codepoints[j] === 0x102c) return i;
	}
	const last = vowelOrder(previous);
	return order < last || (order === VowelOrder.Dot && last === order) ? i : -1;
}

function myanmarKinzi(infos: GlyphInfo[], i: number): boolean {
	return (
		isKinziStart(infos[i]!.codepoint) &&
		infos[i + 1]?.codepoint === 0x103a &&
		infos[i + 2]?.codepoint === 0x1039 &&
		(isMyanmarBase(infos[i + 3]?.codepoint ?? 0) ||
			isMyanmarPlaceholder(infos[i + 3]?.codepoint ?? 0))
	);
}

function extendMyanmarStack(infos: GlyphInfo[], end: number): number {
	while (
		infos[end]?.codepoint === 0x1039 &&
		infos[end + 1]?.codepoint !== 0x25cc &&
		isMyanmarBase(infos[end + 1]?.codepoint ?? 0)
	)
		end += 2;
	return end;
}

function endsMyanmarSyllable(cp: number): boolean {
	const category = getMyanmarCategory(cp);
	return (
		category === MyanmarCategory.Other ||
		category === MyanmarCategory.Consonant ||
		category === MyanmarCategory.IndependentVowel ||
		isMyanmarPlaceholder(cp)
	);
}

// Label logical syllables before composition and localization can change
// the glyphs that the reordering pass will see.
export function setupMyanmarSyllables(infos: GlyphInfo[]): void {
	for (let start = 0, syllable = 0; start < infos.length; syllable++) {
		const cp = infos[start]!.codepoint;
		let end = start + 1;
		if (
			getMyanmarCategory(cp) !== MyanmarCategory.Other ||
			isMyanmarPlaceholder(cp) ||
			cp === 0x25cc
		) {
			end = extendMyanmarStack(
				infos,
				myanmarKinzi(infos, start) ? start + 4 : end,
			);
			while (end < infos.length && !endsMyanmarSyllable(infos[end]!.codepoint))
				end++;
			const trailing = infos[end]?.codepoint;
			if (trailing === 0x200c || trailing === 0x200d) end++;
		}
		const mask = (syllable & 0xffff) << 16;
		for (; start < end; start++) {
			const info = infos[start]!;
			info.mask = (info.mask & 0xffff) | mask;
		}
	}
}

/**
 * Reorder Myanmar pre-base vowels and medials
 * ေ and ြ should visually appear before the base consonant
 */
export function reorderMyanmar(
	infos: GlyphInfo[],
	clusterLevel = ClusterLevel.MonotoneGraphemes,
	backwards = false,
): void {
	const preBase: GlyphInfo[] = [];
	let i = 0;

	while (i < infos.length) {
		const info = infos[i];
		if (
			!info ||
			(!isMyanmarBase(info.codepoint) && !isMyanmarPlaceholder(info.codepoint))
		) {
			i++;
			continue;
		}

		let j = i + 1;
		// Kinzi (nga + asat + virama) follows the base in visual order.
		if (myanmarKinzi(infos, i)) {
			// The moved virama ends the kinzi. It cannot start a below-base
			// substitution with a consonant from the following syllable.
			infos[i + 2]!.mask &= ~MyanmarFeatureMask.blwf;
			const consonant = infos[i + 3]!;
			const cluster = consonant.cluster;
			for (
				let k = i + 3;
				clusterLevel !== ClusterLevel.Characters &&
				k < infos.length &&
				infos[k]!.cluster === cluster;
				k++
			)
				infos[k]!.cluster = info.cluster;
			infos.copyWithin(i + 1, i, i + 3);
			infos[i] = consonant;
			j += 3;
		}
		// A subjoined consonant belongs to the same base. A pre-base vowel
		// following the stack must move in front of the entire stack.
		j = extendMyanmarStack(infos, j);
		const stacked = j > i + 1;
		let lastMoved = i;
		// Compact only this syllable. Splicing each vowel out of the run would
		// repeatedly move every subsequent syllable in the paragraph.
		let write = j;
		let belowStart = j;
		for (; j < infos.length; j++) {
			const glyph = infos[j];
			if (glyph) {
				const cp = glyph.codepoint;
				if (isPreBaseVowel(cp) || cp === 0x103c) {
					lastMoved = j;
					preBase.push(glyph);
					continue;
				}
				if (endsMyanmarSyllable(cp)) break;
				// Rotate adjacent groups once. Both signs above the base
				// precede the full group of below-base vowels.
				if (cp !== 0x102f && cp !== 0x1030) {
					if ((cp === 0x1032 || cp === 0x1036) && belowStart < write) {
						const start = belowStart;
						const cluster = infos[start]!.cluster;
						const saved = preBase.length;
						do {
							preBase.push(infos[j++]!);
						} while (
							infos[j]?.codepoint === 0x1032 ||
							infos[j]?.codepoint === 0x1036
						);
						const count = preBase.length - saved;
						infos.copyWithin(start + count, start, write);
						for (let k = 0; k < count; k++)
							infos[start + k] = preBase[saved + k]!;
						preBase.length = saved;
						write += count;
						if (clusterLevel === ClusterLevel.MonotoneCharacters) {
							for (let k = start; k < write; k++) infos[k]!.cluster = cluster;
						}
						belowStart = write;
						j--;
						continue;
					}
					belowStart = write + 1;
				}
			} else belowStart = write + 1;
			if (write !== j) infos[write] = glyph!;
			write++;
		}

		if (preBase.length) {
			infos.copyWithin(i + preBase.length, i, write);
			// Vowels go first in reverse order. Medial ra keeps input order.
			let left = i,
				right = i + preBase.length - 1;
			for (let k = preBase.length - 1; k >= 0; k--) {
				const glyph = preBase[k]!;
				if (isPreBaseVowel(glyph.codepoint)) infos[left++] = glyph;
				else infos[right--] = glyph;
			}
			// Merge the crossed span even when vertical reversal put
			// the original cluster indices in descending order.
			if (
				clusterLevel === ClusterLevel.MonotoneCharacters ||
				((stacked || backwards) &&
					clusterLevel === ClusterLevel.MonotoneGraphemes)
			) {
				let end = lastMoved + 1;
				if (stacked && clusterLevel === ClusterLevel.MonotoneGraphemes) {
					end = j;
					const tail = infos[end - 1]!.cluster;
					if (tail !== info.cluster)
						while (end < infos.length && infos[end]!.cluster === tail) end++;
				}
				let cluster = info.cluster;
				if (backwards) {
					for (let k = i; k < end; k++) {
						const glyph = infos[k];
						if (glyph) cluster = Math.min(cluster, glyph.cluster);
					}
				}
				for (let k = i; k < end; k++) {
					const glyph = infos[k];
					if (glyph) glyph.cluster = cluster;
				}
			}
			preBase.length = 0;
		}
		i = j;
	}
}
