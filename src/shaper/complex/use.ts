import type { GlyphBuffer } from "../../buffer/glyph-buffer.ts";
import type { Font } from "../../font/font.ts";
import { ClusterLevel, type GlyphInfo } from "../../types.ts";
import { getScript, getScriptTag, usesUSE } from "../../unicode/script.ts";
import {
	GraphemeBreakProperty,
	getGraphemeBreakProperty,
} from "../../unicode/segmentation.ts";
import { isCombiningMark, isIgnorable } from "../glyph-properties.ts";

export { usesUSE };

/**
 * Universal Shaping Engine (USE) categories
 * Based on Unicode USE specification
 */
export enum UseCategory {
	O = 0, // Other
	B = 1, // Base
	CGJ = 2, // Combining Grapheme Joiner
	CM = 3, // Consonant modifier
	CS = 4, // Consonant with stacker
	F = 5, // Final
	FM = 6, // Final modifier
	GB = 7, // Generic base
	H = 8, // Halant/Virama
	HN = 9, // Halant or Nukta
	IND = 10, // Independent
	J = 11, // Joiner
	N = 12, // Nukta
	R = 13, // Repha
	S = 14, // Symbol
	SB = 15, // Symbol modifier
	SE = 16, // Syllable ending
	SUB = 17, // Subjoined
	VS = 18, // Variation selector
	WJ = 19, // Word joiner
	ZWJ = 20, // Zero Width Joiner
	ZWNJ = 21, // Zero Width Non-Joiner
	V = 22, // Vowel (independent)
	VD = 23, // Vowel dependent
	VMAbv = 24, // Vowel modifier above
	VMBlw = 25, // Vowel modifier below
	VMPre = 26, // Vowel modifier pre
	VMPst = 27, // Vowel modifier post
	VAbv = 28, // Vowel above
	VBlw = 29, // Vowel below
	VPre = 30, // Vowel pre
	VPst = 31, // Vowel post
	SMAbv = 32, // Syllable modifier above
	SMBlw = 33, // Syllable modifier below
	FAbv = 34, // Final above
	FBlw = 35, // Final below
	FPst = 36, // Final post
	MAbv = 37, // Medial above
	MBlw = 38, // Medial below
	MPre = 39, // Medial pre
	MPst = 40, // Medial post
	RK = 41, // Reordering killer
}

// Unicode 17 IndicPositionalCategory and IndicSyllabicCategory.
// A pre-base vowel can also be the left part of a split vowel.
const preBaseVowels = new Set([
	0x0dd9, 0x0ddb, 0x1a19, 0x1b3e, 0x1b3f, 0x1ba6, 0xa9ba, 0xa9bb, 0xaa2f,
	0xaa30, 0xaaeb, 0xaaee, 0x110b1, 0x1112c, 0x111b4, 0x111ce, 0x112e1, 0x11347,
	0x11348, 0x113c2, 0x113c5, 0x11436, 0x114b1, 0x114b9, 0x115b0, 0x115b8,
	0x115b9, 0x116ae, 0x11726, 0x1182d, 0x11935, 0x11937, 0x119d2, 0x119e4,
	0x11cb1, 0x11ef5, 0x11f3e, 0x11f3f,
]);
const halants = new Set([
	0x0dca, 0x1a60, 0x1b44, 0x1bab, 0xa806, 0xa8c4, 0xa9c0, 0xaaf6, 0x10a3f,
	0x11046, 0x110b9, 0x11133, 0x111c0, 0x11235, 0x1134d, 0x113d0, 0x11442,
	0x114c2, 0x115bf, 0x1163f, 0x116b6, 0x11839, 0x1193e, 0x119e0, 0x11f42,
]);
const nuktas = new Set([
	0x1b34, 0x1be6, 0x1c37, 0xa9b3, 0x10a38, 0x10a39, 0x10a3a, 0x110ba, 0x11173,
	0x111ca, 0x11236, 0x112e9, 0x1133b, 0x1133c, 0x11446, 0x114c3, 0x115c0,
	0x116b7, 0x1183a,
]);
const tifinaghJoiner = 0x2d7f;
const tuluTigalariConjoiner = 0x113d0;

// Sharada encodes these two rephs as single characters.
function isEncodedReph(cp: number): boolean {
	return cp === 0x111c2 || cp === 0x111c3;
}

/**
 * Get USE category for a codepoint
 */
export function getUseCategory(cp: number): UseCategory {
	// Zero-width characters
	if (cp === 0x200c) return UseCategory.ZWNJ;
	if (cp === 0x200d) return UseCategory.ZWJ;
	if (cp === 0x034f) return UseCategory.CGJ; // Combining Grapheme Joiner
	if (cp === 0x200b || cp === 0x2060 || cp === 0xfeff) return UseCategory.WJ;
	if (cp >= 0xfe00 && cp <= 0xfe0f) return UseCategory.VS; // Variation Selectors
	if (cp >= 0xe0100 && cp <= 0xe01ef) return UseCategory.VS; // VS 17-256

	if (preBaseVowels.has(cp)) return UseCategory.VPre;
	if (cp === tifinaghJoiner) return UseCategory.H;
	if (halants.has(cp)) return UseCategory.H;
	if (nuktas.has(cp)) return UseCategory.N;
	if (isEncodedReph(cp)) return UseCategory.R;
	if ((cp >= 0x1ba1 && cp <= 0x1ba3) || cp === 0x1bac || cp === 0x1bad)
		return UseCategory.SUB;
	if (cp === 0x25cc) return UseCategory.GB;
	if (cp === 0x0d82 || cp === 0x0d83) return UseCategory.VMPst;
	if (
		(cp >= 0x0dcf && cp <= 0x0dd1) ||
		cp === 0x0dd8 ||
		cp === 0x0ddf ||
		cp === 0x0df2 ||
		cp === 0x0df3
	)
		return UseCategory.VPst;
	// These Tai Tham right vowels lack an extending grapheme property.
	if (cp === 0x1a61 || cp === 0x1a63 || cp === 0x1a64) return UseCategory.VPst;
	if (cp === 0x0dd2 || cp === 0x0dd3) return UseCategory.VAbv;
	if (cp === 0x0dd4 || cp === 0x0dd6) return UseCategory.VBlw;
	// Javanese dependent vowels, vowel modifiers, medials and final consonant.
	if (cp === 0xa980 || cp === 0xa981) return UseCategory.VMAbv;
	if (cp === 0xa982) return UseCategory.FAbv;
	if (cp === 0xa983) return UseCategory.VMPst;
	if (cp === 0xa9b4 || cp === 0xa9b5) return UseCategory.VPst;
	if (cp === 0xa9b6 || cp === 0xa9b7 || cp === 0xa9bc) return UseCategory.VAbv;
	if (cp === 0xa9b8 || cp === 0xa9b9) return UseCategory.VBlw;
	if (cp === 0xa9bd || cp === 0xa9bf) return UseCategory.MBlw;
	if (cp === 0xa9be) return UseCategory.MPst;
	// Cham dependent vowels, vowel modifier, medials and final consonants.
	if (cp === 0xaa29) return UseCategory.VMAbv;
	if ((cp >= 0xaa2a && cp <= 0xaa2c) || cp === 0xaa2e || cp === 0xaa31)
		return UseCategory.VAbv;
	if (cp === 0xaa2d || cp === 0xaa32) return UseCategory.VBlw;
	if (cp === 0xaa33) return UseCategory.MPst;
	if (cp === 0xaa34) return UseCategory.MPre;
	if (cp === 0xaa35) return UseCategory.MAbv;
	if (cp === 0xaa36) return UseCategory.MBlw;
	if (cp === 0xaa43 || cp === 0xaa4c) return UseCategory.FAbv;
	if (cp === 0xaa4d) return UseCategory.FPst;
	if (cp === 0x1b82) return UseCategory.VMAbv;
	if (cp === 0x1ba4) return UseCategory.VBlw;
	if (cp === 0x1baa) return UseCategory.VPst;
	if (
		(cp >= 0x0d9a && cp <= 0x0db1) ||
		(cp >= 0x0db3 && cp <= 0x0dbb) ||
		cp === 0x0dbd ||
		(cp >= 0x0dc0 && cp <= 0x0dc6) ||
		(cp >= 0x1a00 && cp <= 0x1a16) ||
		(cp >= 0x1a20 && cp <= 0x1a54) ||
		(cp >= 0x1b05 && cp <= 0x1b33) ||
		(cp >= 0x1b45 && cp <= 0x1b4c) ||
		(cp >= 0x1b83 && cp <= 0x1ba0) ||
		(cp >= 0x1bae && cp <= 0x1baf) ||
		(cp >= 0x1bbb && cp <= 0x1bbd) ||
		(cp >= 0xa807 && cp <= 0xa80a) ||
		(cp >= 0xa80c && cp <= 0xa822) ||
		(cp >= 0xa892 && cp <= 0xa8b3) ||
		(cp >= 0xa984 && cp <= 0xa9b2) ||
		(cp >= 0xaa00 && cp <= 0xaa28) ||
		(cp >= 0xaae0 && cp <= 0xaaea) ||
		(cp >= 0xabc0 && cp <= 0xabda) ||
		cp === 0x10a00 ||
		(cp >= 0x10a10 && cp <= 0x10a13) ||
		(cp >= 0x10a15 && cp <= 0x10a17) ||
		(cp >= 0x10a19 && cp <= 0x10a35) ||
		(cp >= 0x11005 && cp <= 0x11037) ||
		(cp >= 0x11083 && cp <= 0x110af) ||
		(cp >= 0x11103 && cp <= 0x11126) ||
		cp === 0x11144 ||
		cp === 0x11147 ||
		(cp >= 0x11183 && cp <= 0x111b2) ||
		(cp >= 0x11200 && cp <= 0x11211) ||
		(cp >= 0x11213 && cp <= 0x1122b) ||
		cp === 0x1123f ||
		cp === 0x11240 ||
		(cp >= 0x112b0 && cp <= 0x112de) ||
		(cp >= 0x11305 && cp <= 0x1130c) ||
		(cp >= 0x1130f && cp <= 0x11310) ||
		(cp >= 0x11313 && cp <= 0x11328) ||
		(cp >= 0x1132a && cp <= 0x11330) ||
		(cp >= 0x11332 && cp <= 0x11333) ||
		(cp >= 0x11335 && cp <= 0x11339) ||
		cp === 0x11360 ||
		cp === 0x11361 ||
		(cp >= 0x11481 && cp <= 0x114af) ||
		(cp >= 0x11580 && cp <= 0x115ae) ||
		(cp >= 0x115d8 && cp <= 0x115db) ||
		(cp >= 0x11600 && cp <= 0x1162f) ||
		(cp >= 0x11680 && cp <= 0x116aa) ||
		cp === 0x116b8
	)
		return UseCategory.B;

	// Hanunoo, Buhid and Tagbanwa have one above and one below vowel.
	if (cp === 0x1732 || cp === 0x1752 || cp === 0x1772) return UseCategory.VAbv;
	if (cp === 0x1733 || cp === 0x1753 || cp === 0x1773) return UseCategory.VBlw;

	// USE treats all three Buginese nonspacing vowels as above vowels.
	if (cp === 0x1a17 || cp === 0x1a18 || cp === 0x1a1b) return UseCategory.VAbv;
	if (cp === 0x1a1a) return UseCategory.VPst;

	// Batak distinguishes above vowels, spacing vowels and final consonants.
	if ((cp >= 0x1be8 && cp <= 0x1be9) || cp === 0x1bed || cp === 0x1bef)
		return UseCategory.VAbv;
	if (cp === 0x1be7 || (cp >= 0x1bea && cp <= 0x1bec) || cp === 0x1bee)
		return UseCategory.VPst;
	if (cp === 0x1bf0 || cp === 0x1bf1) return UseCategory.FAbv;
	if (cp === 0x1bf2 || cp === 0x1bf3) return UseCategory.RK;

	// Lepcha letters can serve as bases.
	if ((cp >= 0x1c00 && cp <= 0x1c23) || (cp >= 0x1c4d && cp <= 0x1c4f))
		return UseCategory.B;
	if (cp === 0x1c24 || cp === 0x1c25) return UseCategory.SUB;
	if (cp >= 0x1c27 && cp <= 0x1c29) return UseCategory.VPre;
	if (cp === 0x1c26 || (cp >= 0x1c2a && cp <= 0x1c2b)) return UseCategory.VPst;
	if (cp === 0x1c2c) return UseCategory.VBlw;
	if (cp >= 0x1c2d && cp <= 0x1c33) return UseCategory.FAbv;
	if (cp === 0x1c34 || cp === 0x1c35) return UseCategory.VMPre;
	if (cp === 0x1c36) return UseCategory.FM;

	if ((cp >= 0x2d30 && cp <= 0x2d67) || cp === 0x2d6f) return UseCategory.B;

	// Pahawh Hmong letters and tone marks.
	if (cp >= 0x16b00 && cp <= 0x16b2f) return UseCategory.B;
	if (cp >= 0x16b30 && cp <= 0x16b36) return UseCategory.VMAbv;

	// Newa letters and dependent signs.
	if (cp >= 0x11400 && cp <= 0x11434) return UseCategory.B;
	if (cp >= 0x11438 && cp <= 0x1143d) return UseCategory.VBlw;
	if (cp >= 0x1143e && cp <= 0x1143f) return UseCategory.VAbv;
	if ((cp >= 0x11435 && cp <= 0x11437) || cp === 0x11440 || cp === 0x11441)
		return UseCategory.VPst;
	if (cp === 0x11443 || cp === 0x11444) return UseCategory.VMAbv;
	if (cp === 0x11445) return UseCategory.VMPst;
	if (cp === 0x1145e) return UseCategory.FM;

	// Myanmar (1000-109F)
	if (cp >= 0x1000 && cp <= 0x109f) {
		// Consonants
		if (cp >= 0x1000 && cp <= 0x1020) return UseCategory.B;
		// Independent vowels
		if (cp >= 0x1021 && cp <= 0x102a) return UseCategory.IND;
		// Dependent vowels
		if (cp >= 0x102b && cp <= 0x1032) return UseCategory.VPst;
		// Anusvara etc
		if (cp >= 0x1036 && cp <= 0x1037) return UseCategory.SMAbv;
		// Virama
		if (cp === 0x1039) return UseCategory.H;
		// Asat (visible virama)
		if (cp === 0x103a) return UseCategory.H;
		// Medial consonants
		if (cp >= 0x103b && cp <= 0x103e) return UseCategory.MBlw;
		// Digits
		if (cp >= 0x1040 && cp <= 0x1049) return UseCategory.GB;
		return UseCategory.O;
	}

	// Khmer (1780-17FF)
	if (cp >= 0x1780 && cp <= 0x17ff) {
		// Consonants
		if (cp >= 0x1780 && cp <= 0x17a2) return UseCategory.B;
		// Independent vowels
		if (cp >= 0x17a3 && cp <= 0x17b3) return UseCategory.IND;
		// Dependent vowels
		if (cp >= 0x17b6 && cp <= 0x17c5) return UseCategory.VPst;
		// Coeng (stacking virama)
		if (cp === 0x17d2) return UseCategory.H;
		// Anusvara, Visarga
		if (cp >= 0x17c6 && cp <= 0x17c8) return UseCategory.SMAbv;
		return UseCategory.O;
	}

	// Tibetan (0F00-0FFF)
	if (cp >= 0x0f00 && cp <= 0x0fff) {
		// Syllable markers
		if (cp >= 0x0f00 && cp <= 0x0f17) return UseCategory.S;
		// Vowel signs
		if (cp >= 0x0f71 && cp <= 0x0f7d) return UseCategory.VAbv;
		// Subjoined consonants
		if (cp >= 0x0f90 && cp <= 0x0fbc) return UseCategory.SUB;
		// Base consonants
		if (cp >= 0x0f40 && cp <= 0x0f6c) return UseCategory.B;
		return UseCategory.O;
	}

	// Thai (0E00-0E7F)
	if (cp >= 0x0e00 && cp <= 0x0e7f) {
		// Consonants
		if (cp >= 0x0e01 && cp <= 0x0e2e) return UseCategory.B;
		// Vowels
		if (cp >= 0x0e30 && cp <= 0x0e3a) return UseCategory.VPst;
		if (cp >= 0x0e40 && cp <= 0x0e44) return UseCategory.VPre;
		// Tone marks
		if (cp >= 0x0e48 && cp <= 0x0e4b) return UseCategory.SMAbv;
		return UseCategory.O;
	}

	// Lao (0E80-0EFF)
	if (cp >= 0x0e80 && cp <= 0x0eff) {
		// Consonants
		if (cp >= 0x0e81 && cp <= 0x0ea3) return UseCategory.B;
		// Vowels
		if (cp >= 0x0eb0 && cp <= 0x0ebc) return UseCategory.VPst;
		if (cp >= 0x0ec0 && cp <= 0x0ec4) return UseCategory.VPre;
		// Tone marks
		if (cp >= 0x0ec8 && cp <= 0x0ecd) return UseCategory.SMAbv;
		return UseCategory.O;
	}

	// Digits of USE scripts with pre-base vowels use the same base category
	// as their letters. The ranges have Indic_Syllabic_Category=Number.
	if (
		(cp >= 0x1b50 && cp <= 0x1b59) ||
		(cp >= 0x1bb0 && cp <= 0x1bb9) ||
		(cp >= 0x1c40 && cp <= 0x1c49) ||
		(cp >= 0xa9d0 && cp <= 0xa9d9) ||
		(cp >= 0xaa50 && cp <= 0xaa59) ||
		(cp >= 0xabf0 && cp <= 0xabf9) ||
		(cp >= 0x11136 && cp <= 0x1113f) ||
		(cp >= 0x111d0 && cp <= 0x111d9) ||
		(cp >= 0x112f0 && cp <= 0x112f9) ||
		(cp >= 0x11450 && cp <= 0x11459) ||
		(cp >= 0x114d0 && cp <= 0x114d9) ||
		(cp >= 0x116c0 && cp <= 0x116c9)
	)
		return UseCategory.B;

	// Ahom bases and dependent signs.
	if (cp >= 0x11700 && cp <= 0x11746) {
		if (cp <= 0x1171a || (cp >= 0x11730 && cp <= 0x1173b) || cp >= 0x11740)
			return UseCategory.B;
		if (cp === 0x1171d) return UseCategory.MBlw;
		if (cp === 0x1171e) return UseCategory.MPre;
		if (cp === 0x1171f) return UseCategory.MAbv;
		if (cp === 0x11720 || cp === 0x11721) return UseCategory.VPst;
		if (
			(cp >= 0x11722 && cp <= 0x11723) ||
			cp === 0x11727 ||
			(cp >= 0x11729 && cp <= 0x1172b)
		)
			return UseCategory.VAbv;
		if ((cp >= 0x11724 && cp <= 0x11725) || cp === 0x11728)
			return UseCategory.VBlw;
	}

	// Marchen bases, stacks, and dependent signs.
	if (cp >= 0x11c72 && cp <= 0x11cb6) {
		if (cp <= 0x11c8f) return UseCategory.B;
		if ((cp >= 0x11c92 && cp <= 0x11ca7) || (cp >= 0x11ca9 && cp <= 0x11caf))
			return UseCategory.SUB;
		if (cp === 0x11cb0 || cp === 0x11cb2) return UseCategory.VBlw;
		if (cp === 0x11cb3) return UseCategory.VAbv;
		if (cp === 0x11cb4) return UseCategory.VPst;
		if (cp >= 0x11cb5) return UseCategory.VMAbv;
	}

	// Tulu-Tigalari bases, dependent vowels, and vowel killers.
	if (cp >= 0x11380 && cp <= 0x113cf) {
		if (
			cp <= 0x11389 ||
			cp === 0x1138b ||
			cp === 0x1138e ||
			(cp >= 0x11390 && cp <= 0x113b5)
		)
			return UseCategory.B;
		if ((cp >= 0x113b8 && cp <= 0x113ba) || cp === 0x113c9)
			return UseCategory.VPst;
		if (cp >= 0x113bb && cp <= 0x113c0) return UseCategory.VBlw;
		if (cp === 0x113ce || cp === 0x113cf) return UseCategory.RK;
	}

	// Dogra bases and dependent signs.
	if (cp >= 0x11800 && cp <= 0x11836) {
		if (cp <= 0x1182b) return UseCategory.B;
		if (cp === 0x1182c || cp === 0x1182e) return UseCategory.VPst;
		if (cp >= 0x1182f && cp <= 0x11832) return UseCategory.VBlw;
		if (cp >= 0x11833 && cp <= 0x11836) return UseCategory.VAbv;
	}

	// Dives Akuru bases and dependent signs.
	if (cp >= 0x11900 && cp <= 0x11943) {
		if (
			cp <= 0x11906 ||
			cp === 0x11909 ||
			(cp >= 0x1190c && cp <= 0x11913) ||
			(cp >= 0x11915 && cp <= 0x11916) ||
			(cp >= 0x11918 && cp <= 0x1192f)
		)
			return UseCategory.B;
		if (cp >= 0x11930 && cp <= 0x11934) return UseCategory.VPst;
	}

	// Nandinagari bases and dependent signs.
	if (cp >= 0x119a0 && cp <= 0x119df) {
		if (cp <= 0x119a7 || (cp >= 0x119aa && cp <= 0x119d0)) return UseCategory.B;
		if (cp === 0x119d1 || cp === 0x119d3 || cp === 0x119dc || cp === 0x119dd)
			return UseCategory.VPst;
		if (cp >= 0x119d4 && cp <= 0x119d7) return UseCategory.VBlw;
		if (cp === 0x119da || cp === 0x119db) return UseCategory.VAbv;
	}

	// Makasar letters, Angka, and dependent vowels.
	if (cp >= 0x11ee0 && cp <= 0x11ef6) {
		if (cp <= 0x11ef2) return UseCategory.B;
		if (cp === 0x11ef3) return UseCategory.VAbv;
		if (cp === 0x11ef4) return UseCategory.VBlw;
		if (cp === 0x11ef6) return UseCategory.VPst;
	}

	// Kawi bases and dependent signs.
	if (cp >= 0x11f04 && cp <= 0x11f42) {
		if (cp <= 0x11f10 || (cp >= 0x11f12 && cp <= 0x11f33)) return UseCategory.B;
		if (cp === 0x11f34 || cp === 0x11f35) return UseCategory.VPst;
		if ((cp >= 0x11f36 && cp <= 0x11f37) || cp === 0x11f40)
			return UseCategory.VAbv;
		if (cp >= 0x11f38 && cp <= 0x11f3a) return UseCategory.VBlw;
	}

	// Test mappings for categories not yet in real scripts
	// Using private use area for testing
	if (cp >= 0xe000 && cp <= 0xe0ff) {
		if (cp === 0xe000) return UseCategory.R; // Repha test
		if (cp === 0xe001) return UseCategory.VMAbv;
		if (cp === 0xe002) return UseCategory.VMBlw;
		if (cp === 0xe003) return UseCategory.VMPre;
		if (cp === 0xe004) return UseCategory.VMPst;
		if (cp === 0xe005) return UseCategory.CS;
		if (cp === 0xe006) return UseCategory.N;
		if (cp === 0xe007) return UseCategory.HN;
		if (cp === 0xe008) return UseCategory.VD;
		if (cp === 0xe009) return UseCategory.VBlw;
		if (cp === 0xe00a) return UseCategory.MAbv;
		if (cp === 0xe00b) return UseCategory.MPre;
		if (cp === 0xe00c) return UseCategory.MPst;
		if (cp === 0xe00d) return UseCategory.SMBlw;
		if (cp === 0xe00e) return UseCategory.FAbv;
		if (cp === 0xe00f) return UseCategory.FBlw;
		if (cp === 0xe010) return UseCategory.FPst;
		if (cp === 0xe011) return UseCategory.F;
		if (cp === 0xe012) return UseCategory.FM;
	}

	return UseCategory.O;
}

// Reserved below the high 16 bits that carry the syllable number.
export const usePrefSubstitution = 0x2000;
const useBrokenSyllable = 0x4000;
export const useRephSubstitution = 0x8000;
const useReorderingFlags = usePrefSubstitution | useRephSubstitution;

/** USE feature masks */
export const UseFeatureMask = {
	rphf: 0x0001, // Reph forms
	pref: 0x0002, // Pre-base forms
	blwf: 0x0004, // Below-base forms
	abvf: 0x0008, // Above-base forms
	pstf: 0x0010, // Post-base forms
	half: 0x0020, // Half forms
	cjct: 0x0040, // Conjunct forms
	vatu: 0x0080, // Vattu variants
	pres: 0x0100, // Pre-base substitutions
	abvs: 0x0200, // Above-base substitutions
	blws: 0x0400, // Below-base substitutions
	psts: 0x0800, // Post-base substitutions
	haln: 0x1000, // Halant forms
} as const;

/**
 * USE syllable structure
 */
interface UseSyllable {
	start: number;
	end: number;
	base: number;
	hasReph: boolean;
}

export function needsUseBase(cp: number): boolean {
	return (
		isCombiningMark(cp) &&
		!isIgnorable(cp) &&
		usesUSE(getScriptTag(getScript(cp)))
	);
}

function isUseTransparent(category: UseCategory): boolean {
	return (
		category === UseCategory.CGJ ||
		category === UseCategory.VS ||
		category === UseCategory.ZWJ
	);
}

function skipUseTransparent(
	infos: GlyphInfo[],
	pos: number,
	end: number,
): number {
	while (
		pos < end &&
		isUseTransparent(getUseCategory(infos[pos]?.codepoint ?? 0))
	)
		pos++;
	return pos;
}

// A single ZWNJ before a mark does not end the syllable. Keep it in the
// buffer for layout, and leave a second ZWNJ as a separate boundary.
function skipUseZwnjBeforeMark(
	infos: GlyphInfo[],
	pos: number,
	end: number,
): number {
	if (infos[pos]?.codepoint !== 0x200c) return pos;
	const next = skipUseTransparent(infos, pos + 1, end);
	return isCombiningMark(infos[next]?.codepoint ?? 0) ? next : pos;
}

function useVowelOrder(category: UseCategory): number {
	switch (category) {
		case UseCategory.VPre:
			return 1;
		case UseCategory.VAbv:
			return 2;
		case UseCategory.VBlw:
			return 3;
		case UseCategory.VPst:
			return 4;
		default:
			return 0;
	}
}

// An earlier group starts a new syllable after a later group.
function useMarkOrder(cp: number, category: UseCategory): number {
	if ((cp >= 0x1732 && cp <= 0x1773) || (cp >= 0x1a17 && cp <= 0x1a1b))
		return useVowelOrder(category);
	if (cp >= 0x1be7 && cp <= 0x1bf1)
		return category === UseCategory.FAbv ? 5 : useVowelOrder(category);
	// Lepcha vowel modifiers precede final consonants and the final modifier.
	if (cp >= 0x1c26 && cp <= 0x1c36) {
		switch (category) {
			case UseCategory.VMPre:
				return 5;
			case UseCategory.FAbv:
				return 6;
			case UseCategory.FM:
				return 7;
			default:
				return useVowelOrder(category);
		}
	}
	if ((cp >= 0xa980 && cp <= 0xa9bf) || (cp >= 0xaa29 && cp <= 0xaa4d)) {
		// These scripts have medials before vowels, with one per position.
		switch (category) {
			case UseCategory.MPre:
				return 1;
			case UseCategory.MAbv:
				return 2;
			case UseCategory.MBlw:
				return 3;
			case UseCategory.MPst:
				return 4;
			case UseCategory.VMAbv:
				return 9;
			case UseCategory.VMPst:
				return 10;
			case UseCategory.FAbv:
				return 11;
			case UseCategory.FPst:
				return 12;
			default: {
				const order = useVowelOrder(category);
				return order ? order + 4 : 0;
			}
		}
	}
	// Newa also orders its virama, vowel modifiers and final mark.
	if (cp === 0x1145e) return 8;
	if (cp < 0x11435 || cp > 0x11445) return 0;
	switch (category) {
		case UseCategory.H:
			return 5;
		case UseCategory.VMAbv:
			return 6;
		case UseCategory.VMPst:
			return 7;
		default:
			return useVowelOrder(category);
	}
}

/**
 * Parse a single USE syllable
 */
function parseUseSyllable(
	infos: GlyphInfo[],
	start: number,
	masked = false,
	bottomUp = false,
): UseSyllable {
	let n = infos.length;
	// A multiple substitution can turn one base into several glyphs.
	// Retain the boundaries recorded before GSUB in setupUseMasks.
	if (masked) {
		const id = infos[start]!.mask >>> 16;
		n = start + 1;
		while (n < infos.length && infos[n]!.mask >>> 16 === id) n++;
	}
	let pos = start;
	let base = -1;
	let hasReph = false;
	let markOrder = 0;
	const first = infos[start]?.codepoint ?? 0;
	const encodedReph = isEncodedReph(first);

	if (encodedReph || (masked && infos[start]!.mask & useRephSubstitution)) {
		pos = skipUseTransparent(infos, start + 1, n);
	} else if (pos + 1 < n) {
		// Synthetic R + H prefix.
		const info1 = infos[pos];
		const info2 = infos[pos + 1];
		if (info1 && info2) {
			const cat1 = getUseCategory(info1.codepoint ?? 0);
			const cat2 = getUseCategory(info2.codepoint ?? 0);
			if (cat1 === UseCategory.R && cat2 === UseCategory.H) {
				hasReph = true;
				pos += 2;
			}
		}
	}

	// Find base character
	while (pos < n) {
		const info = infos[pos];
		if (!info) {
			pos++;
			continue;
		}
		const cat = getUseCategory(info.codepoint ?? 0);

		// A leading dependent sign cannot take a following letter as its base.
		if (needsUseBase(info.codepoint)) {
			markOrder = useMarkOrder(info.codepoint, cat);
			pos++;
			break;
		}

		// Base characters
		if (
			cat === UseCategory.B ||
			cat === UseCategory.IND ||
			cat === UseCategory.GB ||
			cat === UseCategory.V
		) {
			base = pos;
			pos++;
			break;
		}

		// Non-base starters - continue looking
		if (
			cat === UseCategory.VMPre ||
			cat === UseCategory.VPre ||
			cat === UseCategory.MPre
		) {
			pos++;
			continue;
		}

		// End of valid cluster start
		if (!encodedReph || cat === UseCategory.ZWNJ) {
			pos++;
		}
		break;
	}

	const visualBase = bottomUp && base !== -1 ? infos[base]?.cluster : undefined;
	if (base === -1) base = start;
	if (masked) return { start, end: n, base, hasReph };
	// An invisible starter cannot supply the base of a dependent sign.
	const firstCategory = getUseCategory(first);
	if (
		isUseTransparent(firstCategory) ||
		firstCategory === UseCategory.ZWNJ ||
		firstCategory === UseCategory.WJ
	)
		return { start, end: start + 1, base, hasReph };
	const initialVowelOrder = useVowelOrder(firstCategory);
	const startsAfterConsonants =
		firstCategory === UseCategory.FAbv ||
		firstCategory === UseCategory.FM ||
		firstCategory === UseCategory.VMAbv ||
		firstCategory === UseCategory.VMPst ||
		initialVowelOrder > 0;

	// Consume consonant cluster
	while (
		pos < n &&
		!markOrder &&
		firstCategory !== UseCategory.RK &&
		first !== tifinaghJoiner
	) {
		const posInfo = infos[pos];
		if (!posInfo) {
			pos++;
			continue;
		}
		const cat = getUseCategory(posInfo.codepoint ?? 0);

		// Sinhala allows ZWJ on either side of the halant. ZWNJ
		// terminates a stack and keeps the next base independent.
		if (
			!startsAfterConsonants &&
			cat === UseCategory.ZWJ &&
			infos[pos + 1]?.codepoint === 0x0dca
		) {
			pos++;
			continue;
		}
		if (cat === UseCategory.H) {
			if (posInfo.codepoint === tifinaghJoiner) {
				if (isIgnorable(first)) break;
				pos = skipUseTransparent(infos, pos + 1, n);
				const next = getUseCategory(infos[pos]?.codepoint ?? 0);
				if (next === UseCategory.B) {
					pos++;
					continue;
				}
				if (next === UseCategory.ZWNJ) pos++;
				break;
			}
			pos = skipUseTransparent(infos, pos + 1, n);
			const next = infos[pos];
			if (next) {
				const nextCat = getUseCategory(next.codepoint);
				if (
					nextCat === UseCategory.B ||
					nextCat === UseCategory.CS ||
					nextCat === UseCategory.SUB ||
					nextCat === UseCategory.ZWNJ
				)
					pos++;
				else if (posInfo.codepoint === 0x11442) {
					markOrder = useMarkOrder(posInfo.codepoint, cat);
					break;
				} else if (nextCat === UseCategory.H) break;
			}
			continue;
		}
		if (
			(isUseTransparent(cat) || cat === UseCategory.ZWNJ) &&
			!startsAfterConsonants &&
			!isIgnorable(first)
		) {
			const next = skipUseTransparent(infos, pos + 1, n);
			const mark =
				cat === UseCategory.ZWNJ ? next : skipUseZwnjBeforeMark(infos, next, n);
			const cp = infos[mark]?.codepoint ?? 0;
			const nextCategory = getUseCategory(cp);
			if (
				(cat !== UseCategory.ZWNJ || isCombiningMark(cp)) &&
				(nextCategory === UseCategory.RK ||
					nextCategory === UseCategory.H ||
					nextCategory === UseCategory.HN ||
					nextCategory === UseCategory.N ||
					nextCategory === UseCategory.SUB ||
					nextCategory === UseCategory.CS)
			) {
				pos = mark;
				continue;
			}
		}

		// Subjoined consonants
		if (cat === UseCategory.SUB || cat === UseCategory.CS) {
			pos++;
			continue;
		}

		// Nukta
		if (cat === UseCategory.N || cat === UseCategory.HN) {
			pos++;
			continue;
		}

		break;
	}

	// A reordering killer can end the consonant group before any vowels.
	if (
		firstCategory === UseCategory.RK ||
		(!startsAfterConsonants &&
			getUseCategory(infos[pos]?.codepoint ?? 0) === UseCategory.RK)
	) {
		if (firstCategory !== UseCategory.RK) pos++;
		pos = skipUseTransparent(infos, pos, n);
		if (infos[pos]?.codepoint === 0x200c)
			pos = skipUseTransparent(infos, pos + 1, n);
		return { start, end: pos, base, hasReph };
	}

	// Consume matras and modifiers
	while (pos < n) {
		const posInfo = infos[pos];
		if (!posInfo) {
			pos++;
			continue;
		}
		const cat = getUseCategory(posInfo.codepoint ?? 0);
		if (posInfo.codepoint === 0x0dca) {
			// After a vowel, Sinhala's al-lakuna acts as a vowel modifier.
			let previous = pos - 1;
			while (
				previous > start &&
				(isUseTransparent(getUseCategory(infos[previous]?.codepoint ?? 0)) ||
					infos[previous]?.codepoint === 0x200c)
			)
				previous--;
			const cp = infos[previous]?.codepoint ?? 0;
			if (cp >= 0x0dcf && cp <= 0x0df3 && useVowelOrder(getUseCategory(cp))) {
				pos++;
				continue;
			}
		}
		// A join control before a dependent mark stays in the syllable.
		// Keep the control itself so lookup rules still see it.
		if (cat === UseCategory.ZWJ || cat === UseCategory.ZWNJ) {
			const next = skipUseTransparent(infos, pos + 1, n);
			const mark =
				cat === UseCategory.ZWNJ ? next : skipUseZwnjBeforeMark(infos, next, n);
			const cp = infos[mark]?.codepoint ?? 0;
			const nextCategory = getUseCategory(cp);
			const order = useVowelOrder(nextCategory);
			if (
				isCombiningMark(cp) &&
				!(
					order &&
					(firstCategory === UseCategory.FAbv ||
						(mark !== next && initialVowelOrder > order))
				)
			) {
				pos = mark;
				continue;
			}
		}
		const medial = cat >= UseCategory.MAbv && cat <= UseCategory.MPst;
		const order = useMarkOrder(posInfo.codepoint, cat);
		if (order && (order < markOrder || (medial && order === markOrder))) break;
		if (order) markOrder = order;

		// Bottom-to-top reverses graphemes before syllable detection. A nukta
		// from an earlier grapheme can still follow the newly adjacent base.
		if (
			cat === UseCategory.N &&
			visualBase !== undefined &&
			posInfo.cluster < visualBase &&
			infos[pos - 1]?.codepoint === 0x200c
		) {
			pos++;
			continue;
		}

		// Vowel signs
		if (
			cat === UseCategory.VAbv ||
			cat === UseCategory.VBlw ||
			cat === UseCategory.VPre ||
			cat === UseCategory.VPst ||
			cat === UseCategory.VD
		) {
			pos++;
			continue;
		}

		// Medials
		if (medial) {
			pos++;
			continue;
		}

		// Vowel modifiers
		if (
			cat === UseCategory.VMAbv ||
			cat === UseCategory.VMBlw ||
			cat === UseCategory.VMPre ||
			cat === UseCategory.VMPst
		) {
			pos++;
			continue;
		}

		// Syllable modifiers
		if (cat === UseCategory.SMAbv || cat === UseCategory.SMBlw) {
			pos++;
			continue;
		}

		// Finals
		if (
			cat === UseCategory.FAbv ||
			cat === UseCategory.FBlw ||
			cat === UseCategory.FPst ||
			cat === UseCategory.F ||
			cat === UseCategory.FM
		) {
			pos++;
			continue;
		}

		// Other dependent signs stay in their base's syllable, even
		// when they need no special reordering category.
		if (cat === UseCategory.O) {
			const property = getGraphemeBreakProperty(posInfo.codepoint);
			if (
				property === GraphemeBreakProperty.Extend ||
				property === GraphemeBreakProperty.SpacingMark
			) {
				pos++;
				continue;
			}
		}

		// CGJ, VS
		if (cat === UseCategory.CGJ || cat === UseCategory.VS) {
			pos++;
			continue;
		}

		break;
	}

	// Ensure we advance at least one position
	if (pos === start) {
		pos = start + 1;
	}

	return { start, end: pos, base, hasReph };
}

/**
 * Set up masks for USE shaping
 */
export function setupUseMasks(infos: GlyphInfo[], bottomUp = false): void {
	for (let start = 0, i = 0; start < infos.length; i++) {
		const syllable = parseUseSyllable(infos, start, false, bottomUp);
		const first = infos[start]?.codepoint ?? 0;
		const broken =
			needsUseBase(first) || (isEncodedReph(first) && syllable.base === start);
		start = syllable.end;
		for (let j = syllable.start; j < syllable.end; j++) {
			const info = infos[j];
			if (!info) continue;

			// Store syllable index in upper mask bits
			info.mask =
				(info.mask & 0xffff & ~(useReorderingFlags | useBrokenSyllable)) |
				((i & 0xffff) << 16) |
				(broken ? useBrokenSyllable : 0);

			const cat = getUseCategory(info.codepoint);

			// Reph handling
			if (syllable.hasReph && j < syllable.start + 2) {
				info.mask |= UseFeatureMask.rphf;
			}

			// Pre-base handling
			if (j < syllable.base) {
				if (
					cat === UseCategory.B ||
					cat === UseCategory.CS ||
					cat === UseCategory.SUB
				) {
					info.mask |= UseFeatureMask.half | UseFeatureMask.cjct;
				}
			}

			// Post-base handling
			if (j > syllable.base) {
				if (
					cat === UseCategory.B ||
					cat === UseCategory.CS ||
					cat === UseCategory.SUB
				) {
					info.mask |=
						UseFeatureMask.blwf | UseFeatureMask.pstf | UseFeatureMask.vatu;
				}
			}

			// Halant
			if (cat === UseCategory.H || cat === UseCategory.HN) {
				if (j < syllable.base) {
					info.mask |= UseFeatureMask.half;
				} else {
					info.mask |= UseFeatureMask.haln;
				}
			}

			// Vowel signs
			if (cat === UseCategory.VPre) {
				info.mask |= UseFeatureMask.pref | UseFeatureMask.pres;
			} else if (cat === UseCategory.VAbv) {
				info.mask |= UseFeatureMask.abvf | UseFeatureMask.abvs;
			} else if (cat === UseCategory.VBlw) {
				info.mask |= UseFeatureMask.blwf | UseFeatureMask.blws;
			} else if (cat === UseCategory.VPst || cat === UseCategory.VD) {
				info.mask |= UseFeatureMask.pstf | UseFeatureMask.psts;
			}

			// Medials
			if (cat === UseCategory.MAbv) {
				info.mask |= UseFeatureMask.abvs;
			} else if (cat === UseCategory.MBlw) {
				info.mask |= UseFeatureMask.blws;
			} else if (cat === UseCategory.MPre) {
				info.mask |= UseFeatureMask.pres;
			} else if (cat === UseCategory.MPst) {
				info.mask |= UseFeatureMask.psts;
			}

			// Syllable modifiers
			if (cat === UseCategory.SMAbv) {
				info.mask |= UseFeatureMask.abvs;
			} else if (cat === UseCategory.SMBlw) {
				info.mask |= UseFeatureMask.blws;
			}

			// Finals
			if (cat === UseCategory.FAbv) {
				info.mask |= UseFeatureMask.abvs;
			} else if (cat === UseCategory.FBlw) {
				info.mask |= UseFeatureMask.blws;
			} else if (
				cat === UseCategory.FPst ||
				cat === UseCategory.F ||
				cat === UseCategory.FM
			) {
				info.mask |= UseFeatureMask.psts;
			}
		}
	}
}

// Insert the base between basic and presentation substitutions. Retain
// the dependent sign's cluster and glyph objects for mark attachment.
export function insertUseDottedCircles(
	buffer: GlyphBuffer,
	font: Font,
): number {
	const infos = buffer.infos;
	const positions = buffer.positions;
	let insertions: number[] | undefined;
	for (let i = 0; i < infos.length; ) {
		const first = infos[i]!;
		if (first.mask & useBrokenSyllable) {
			insertions ??= [];
			insertions.push(i);
		}
		const id = first.mask >>> 16;
		do i++;
		while (i < infos.length && infos[i]!.mask >>> 16 === id);
	}
	if (!insertions) return 0;
	const glyphId = font.glyphId(0x25cc);
	if (!glyphId) return 0;
	const hasPositions = positions.length > 0;
	let i = infos.length;
	let out = i + insertions.length;
	infos.length = out;
	if (hasPositions) positions.length = out;
	while (i) {
		const info = infos[--i]!;
		infos[--out] = info;
		if (hasPositions) positions[out] = positions[i]!;
		if (i !== insertions[insertions.length - 1]) continue;
		insertions.pop();
		infos[--out] = {
			glyphId,
			codepoint: 0x25cc,
			cluster: info.cluster,
			mask: info.mask & ~useReorderingFlags,
		};
		if (hasPositions)
			positions[out] = { xAdvance: 0, yAdvance: 0, xOffset: 0, yOffset: 0 };
	}
	return glyphId;
}

/**
 * Reorder USE syllables (pre-base vowels, reph)
 */
export function reorderUSE(
	infos: GlyphInfo[],
	level = ClusterLevel.Characters,
	font?: Font,
	previousComponent?: WeakMap<GlyphInfo, GlyphInfo>,
): void {
	for (let start = 0; start < infos.length; ) {
		const syllable = parseUseSyllable(infos, start, !!previousComponent);
		reorderUseSyllable(infos, syllable, level, font, previousComponent);
		start = syllable.end;
	}
}

// Keep the first source index and include whole clusters at the edges.
function mergeUseClusters(
	infos: GlyphInfo[],
	first: number,
	last: number,
): void {
	const firstCluster = infos[first]!.cluster;
	const lastCluster = infos[last]!.cluster;
	let cluster = firstCluster;
	for (let i = first + 1; i <= last; i++)
		cluster = Math.min(cluster, infos[i]!.cluster);
	if (firstCluster !== cluster)
		while (infos[first - 1]?.cluster === firstCluster) first--;
	if (lastCluster !== cluster)
		while (infos[last + 1]?.cluster === lastCluster) last++;
	for (let i = first; i <= last; i++) infos[i]!.cluster = cluster;
}

/**
 * Reorder a single USE syllable
 */
function reorderUseSyllable(
	infos: GlyphInfo[],
	syllable: UseSyllable,
	level: ClusterLevel,
	font?: Font,
	previousComponent?: WeakMap<GlyphInfo, GlyphInfo>,
): void {
	const { start, end, hasReph } = syllable;
	let { base } = syllable;
	const reph = infos[start]?.codepoint === 0x25cc ? start + 1 : start;
	const info = infos[reph];
	if (
		reph < end &&
		info &&
		(isEncodedReph(info.codepoint) || (font && info.mask & useRephSubstitution))
	) {
		// Move the reph after its consonants, before vowel signs and an
		// explicit virama. A dotted circle can supply a missing base.
		let target = reph;
		while (target + 1 < end) {
			const next = infos[target + 1];
			if (!next) break;
			const cp = next.codepoint;
			const cat = getUseCategory(cp);
			if (
				cat === UseCategory.H ||
				(isCombiningMark(cp) && cat !== UseCategory.N && !isUseTransparent(cat))
			)
				break;
			target++;
		}
		if (target > reph) {
			if (level !== ClusterLevel.Characters)
				mergeUseClusters(infos, reph, target);
			infos.copyWithin(reph, reph + 1, target + 1);
			infos[target] = info;
			if (base > reph && base <= target) base--;
		}
	}

	// Visit the original inputs from left to right. Moving one to the front
	// leaves the next index unchanged, even for consecutive pre-base marks.
	let insert = hasReph ? start + 2 : start;
	let sawPref = !!(infos[base]?.mask & usePrefSubstitution);
	if (font && getUseCategory(infos[base]!.codepoint) === UseCategory.O) return;
	for (let i = base + 1; i < end; i++) {
		const info = infos[i];
		if (!info) continue;
		const cp = info.codepoint;
		const cat = getUseCategory(cp);
		// A surviving Tulu-Tigalari conjoiner blocks movement even when
		// a basic lookup has substituted its glyph.
		if (
			cat === UseCategory.H &&
			(!font ||
				cp === tuluTigalariConjoiner ||
				info.glyphId === font.glyphId(cp))
		)
			insert = i + 1;
		if (insert >= i || previousComponent?.has(info) || (font && !info.glyphId))
			continue;
		// A pref substitution can supply a leading medial (Cham) or
		// the first part of a split vowel (Newa). A second output stays put.
		const pref = font
			? !sawPref && !!(info.mask & usePrefSubstitution)
			: cat === UseCategory.MPre;
		if (pref) sawPref = true;
		if (cat !== UseCategory.VPre && cat !== UseCategory.VMPre && !pref)
			continue;
		if (
			level !== ClusterLevel.Characters &&
			infos[insert]!.cluster !== info.cluster
		)
			mergeUseClusters(infos, insert, i);
		infos.copyWithin(insert + 1, insert, i);
		infos[insert] = info;
	}

	// Move reph to end (if present)
	if (hasReph && end > start + 2) {
		const rephStart = infos[start];
		const rephH = infos[start + 1];

		if (rephStart && rephH) {
			// Find target position: after matras, before finals
			let rephTarget = end - 1;

			while (rephTarget > base) {
				const targetInfo = infos[rephTarget];
				if (!targetInfo) break;

				const cat = getUseCategory(targetInfo.codepoint);
				if (
					cat === UseCategory.SMAbv ||
					cat === UseCategory.SMBlw ||
					cat === UseCategory.FAbv ||
					cat === UseCategory.FBlw ||
					cat === UseCategory.FPst ||
					cat === UseCategory.F ||
					cat === UseCategory.FM
				) {
					rephTarget--;
				} else {
					break;
				}
			}

			if (rephTarget > start + 1) {
				infos.splice(start, 2);
				const adjustedTarget = rephTarget - 2;
				infos.splice(adjustedTarget + 1, 0, rephStart, rephH);
			}
		}
	}
}
