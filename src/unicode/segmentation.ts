/**
 * Unicode Text Segmentation (UAX #29)
 * Grapheme cluster and word boundaries
 */

import type { GlyphInfo } from "../types.ts";
import {
	graphemeEntries,
	graphemePages,
	wordEntries,
	wordPages,
} from "./segmentation-data.ts";

/**
 * Grapheme cluster break property
 */
export enum GraphemeBreakProperty {
	Other = 0,
	CR = 1,
	LF = 2,
	Control = 3,
	Extend = 4,
	ZWJ = 5,
	Regional_Indicator = 6,
	Prepend = 7,
	SpacingMark = 8,
	L = 9, // Hangul L
	V = 10, // Hangul V
	T = 11, // Hangul T
	LV = 12, // Hangul LV
	LVT = 13, // Hangul LVT
	Extended_Pictographic = 14,
}

/**
 * Word break property
 */
export enum WordBreakProperty {
	Other = 0,
	CR = 1,
	LF = 2,
	Newline = 3,
	Extend = 4,
	ZWJ = 5,
	Regional_Indicator = 6,
	Format = 7,
	Katakana = 8,
	Hebrew_Letter = 9,
	ALetter = 10,
	Single_Quote = 11,
	Double_Quote = 12,
	MidNumLet = 13,
	MidLetter = 14,
	MidNum = 15,
	Numeric = 16,
	ExtendNumLet = 17,
	WSegSpace = 18,
	Extended_Pictographic = 19,
}

// Low nibble is the grapheme property, bits 4-5 are Indic_Conjunct_Break.
// Bit 6 preserves the Extend classification used by the original word API.
enum Conjunct {
	None,
	Extend,
	Consonant,
	Linker,
}
enum ConjunctState {
	None,
	Consonant,
	Linked,
}
function packedProperties(cp: number): number {
	return graphemeEntries[(graphemePages[cp >>> 7]! << 7) | (cp & 127)]!;
}
function validCodepoint(cp: number): boolean {
	return cp >= 0 && cp <= 0x10ffff && Number.isInteger(cp);
}
export function getGraphemeBreakProperty(cp: number): GraphemeBreakProperty {
	return validCodepoint(cp)
		? packedProperties(cp) & 15
		: GraphemeBreakProperty.Other;
}

/** Legacy word property. Use getUnicodeWordBreakProperty for Unicode 17. */
export function getWordBreakProperty(cp: number): WordBreakProperty {
	// CR, LF, Newline
	if (cp === 0x000d) return WordBreakProperty.CR;
	if (cp === 0x000a) return WordBreakProperty.LF;
	if (
		cp === 0x000b ||
		cp === 0x000c ||
		cp === 0x0085 ||
		cp === 0x2028 ||
		cp === 0x2029
	)
		return WordBreakProperty.Newline;

	// ZWJ
	if (cp === 0x200d) return WordBreakProperty.ZWJ;

	// Format characters
	if (cp === 0x00ad) return WordBreakProperty.Format;
	if (cp === 0x061c) return WordBreakProperty.Format;
	if (cp === 0x200b) return WordBreakProperty.Format;
	if (cp >= 0x200e && cp <= 0x200f) return WordBreakProperty.Format;
	if (cp >= 0x2060 && cp <= 0x206f) return WordBreakProperty.Format;
	if (cp === 0xfeff) return WordBreakProperty.Format;

	// Regional Indicator
	if (cp >= 0x1f1e0 && cp <= 0x1f1ff)
		return WordBreakProperty.Regional_Indicator;

	// Extended Pictographic
	if (cp >= 0x1f300 && cp <= 0x1f9ff)
		return WordBreakProperty.Extended_Pictographic;
	if (cp >= 0x1fa00 && cp <= 0x1faff)
		return WordBreakProperty.Extended_Pictographic;
	if (cp >= 0x2600 && cp <= 0x26ff)
		return WordBreakProperty.Extended_Pictographic;
	if (cp >= 0x2700 && cp <= 0x27bf)
		return WordBreakProperty.Extended_Pictographic;

	// Hebrew Letter
	if (cp >= 0x05d0 && cp <= 0x05ea) return WordBreakProperty.Hebrew_Letter;
	if (cp >= 0xfb1d && cp <= 0xfb4f) return WordBreakProperty.Hebrew_Letter;

	// Katakana
	if (cp >= 0x30a0 && cp <= 0x30ff) return WordBreakProperty.Katakana;
	if (
		cp === 0x3031 ||
		cp === 0x3032 ||
		cp === 0x3033 ||
		cp === 0x3034 ||
		cp === 0x3035
	)
		return WordBreakProperty.Katakana;
	if (cp === 0x309b || cp === 0x309c) return WordBreakProperty.Katakana;
	if (cp >= 0x31f0 && cp <= 0x31ff) return WordBreakProperty.Katakana;
	if (cp >= 0x32d0 && cp <= 0x32fe) return WordBreakProperty.Katakana;
	if (cp >= 0x3300 && cp <= 0x3357) return WordBreakProperty.Katakana;
	if (cp >= 0xff66 && cp <= 0xff9d) return WordBreakProperty.Katakana;

	// Single Quote
	if (cp === 0x0027) return WordBreakProperty.Single_Quote;

	// Double Quote
	if (cp === 0x0022) return WordBreakProperty.Double_Quote;

	// MidNumLet
	if (cp === 0x002e) return WordBreakProperty.MidNumLet; // .
	if (cp === 0x2018 || cp === 0x2019) return WordBreakProperty.MidNumLet;
	if (cp === 0x2024) return WordBreakProperty.MidNumLet;
	if (cp === 0xfe52) return WordBreakProperty.MidNumLet;
	if (cp === 0xff07) return WordBreakProperty.MidNumLet;
	if (cp === 0xff0e) return WordBreakProperty.MidNumLet;

	// MidLetter
	if (cp === 0x003a) return WordBreakProperty.MidLetter; // :
	if (cp === 0x00b7) return WordBreakProperty.MidLetter;
	if (cp === 0x0387) return WordBreakProperty.MidLetter;
	if (cp === 0x05f4) return WordBreakProperty.MidLetter;
	if (cp === 0x2027) return WordBreakProperty.MidLetter;
	if (cp === 0xfe13) return WordBreakProperty.MidLetter;
	if (cp === 0xfe55) return WordBreakProperty.MidLetter;
	if (cp === 0xff1a) return WordBreakProperty.MidLetter;

	// MidNum
	if (cp === 0x002c) return WordBreakProperty.MidNum; // ,
	if (cp === 0x003b) return WordBreakProperty.MidNum; // ;
	if (cp === 0x037e) return WordBreakProperty.MidNum;
	if (cp === 0x0589) return WordBreakProperty.MidNum;
	if (cp === 0x060c || cp === 0x060d) return WordBreakProperty.MidNum;
	if (cp === 0x066c) return WordBreakProperty.MidNum;
	if (cp === 0x07f8) return WordBreakProperty.MidNum;
	if (cp === 0x2044) return WordBreakProperty.MidNum;
	if (cp === 0xfe10) return WordBreakProperty.MidNum;
	if (cp === 0xfe14) return WordBreakProperty.MidNum;
	if (cp === 0xfe50) return WordBreakProperty.MidNum;
	if (cp === 0xfe54) return WordBreakProperty.MidNum;
	if (cp === 0xff0c) return WordBreakProperty.MidNum;
	if (cp === 0xff1b) return WordBreakProperty.MidNum;

	// Numeric
	if (cp >= 0x0030 && cp <= 0x0039) return WordBreakProperty.Numeric;
	if (cp >= 0x0660 && cp <= 0x0669) return WordBreakProperty.Numeric;
	if (cp >= 0x06f0 && cp <= 0x06f9) return WordBreakProperty.Numeric;
	if (cp >= 0x07c0 && cp <= 0x07c9) return WordBreakProperty.Numeric;
	if (cp >= 0x0966 && cp <= 0x096f) return WordBreakProperty.Numeric;
	if (cp >= 0x09e6 && cp <= 0x09ef) return WordBreakProperty.Numeric;
	if (cp >= 0x0a66 && cp <= 0x0a6f) return WordBreakProperty.Numeric;
	if (cp >= 0x0ae6 && cp <= 0x0aef) return WordBreakProperty.Numeric;
	if (cp >= 0x0b66 && cp <= 0x0b6f) return WordBreakProperty.Numeric;
	if (cp >= 0x0be6 && cp <= 0x0bef) return WordBreakProperty.Numeric;
	if (cp >= 0x0c66 && cp <= 0x0c6f) return WordBreakProperty.Numeric;
	if (cp >= 0x0ce6 && cp <= 0x0cef) return WordBreakProperty.Numeric;
	if (cp >= 0x0d66 && cp <= 0x0d6f) return WordBreakProperty.Numeric;
	if (cp >= 0x0de6 && cp <= 0x0def) return WordBreakProperty.Numeric;
	if (cp >= 0x0e50 && cp <= 0x0e59) return WordBreakProperty.Numeric;
	if (cp >= 0x0ed0 && cp <= 0x0ed9) return WordBreakProperty.Numeric;
	if (cp >= 0x0f20 && cp <= 0x0f29) return WordBreakProperty.Numeric;
	if (cp >= 0x1040 && cp <= 0x1049) return WordBreakProperty.Numeric;
	if (cp >= 0x1090 && cp <= 0x1099) return WordBreakProperty.Numeric;
	if (cp >= 0x17e0 && cp <= 0x17e9) return WordBreakProperty.Numeric;
	if (cp >= 0x1810 && cp <= 0x1819) return WordBreakProperty.Numeric;
	if (cp >= 0x1946 && cp <= 0x194f) return WordBreakProperty.Numeric;
	if (cp >= 0x19d0 && cp <= 0x19d9) return WordBreakProperty.Numeric;
	if (cp >= 0x1a80 && cp <= 0x1a89) return WordBreakProperty.Numeric;
	if (cp >= 0x1a90 && cp <= 0x1a99) return WordBreakProperty.Numeric;
	if (cp >= 0x1b50 && cp <= 0x1b59) return WordBreakProperty.Numeric;
	if (cp >= 0x1bb0 && cp <= 0x1bb9) return WordBreakProperty.Numeric;
	if (cp >= 0x1c40 && cp <= 0x1c49) return WordBreakProperty.Numeric;
	if (cp >= 0x1c50 && cp <= 0x1c59) return WordBreakProperty.Numeric;
	if (cp >= 0xa620 && cp <= 0xa629) return WordBreakProperty.Numeric;
	if (cp >= 0xa8d0 && cp <= 0xa8d9) return WordBreakProperty.Numeric;
	if (cp >= 0xa900 && cp <= 0xa909) return WordBreakProperty.Numeric;
	if (cp >= 0xa9d0 && cp <= 0xa9d9) return WordBreakProperty.Numeric;
	if (cp >= 0xa9f0 && cp <= 0xa9f9) return WordBreakProperty.Numeric;
	if (cp >= 0xaa50 && cp <= 0xaa59) return WordBreakProperty.Numeric;
	if (cp >= 0xabf0 && cp <= 0xabf9) return WordBreakProperty.Numeric;
	if (cp >= 0xff10 && cp <= 0xff19) return WordBreakProperty.Numeric;

	// ExtendNumLet
	if (cp === 0x005f) return WordBreakProperty.ExtendNumLet; // _
	if (cp === 0x202f) return WordBreakProperty.ExtendNumLet;
	if (cp === 0x2040) return WordBreakProperty.ExtendNumLet;
	if (cp === 0x2054) return WordBreakProperty.ExtendNumLet;
	if (cp === 0xfe33 || cp === 0xfe34) return WordBreakProperty.ExtendNumLet;
	if (cp >= 0xfe4d && cp <= 0xfe4f) return WordBreakProperty.ExtendNumLet;
	if (cp === 0xff3f) return WordBreakProperty.ExtendNumLet;

	// WSegSpace
	if (cp === 0x0020) return WordBreakProperty.WSegSpace;
	if (cp === 0x1680) return WordBreakProperty.WSegSpace;
	if (cp >= 0x2000 && cp <= 0x200a && cp !== 0x2007)
		return WordBreakProperty.WSegSpace;
	if (cp === 0x205f) return WordBreakProperty.WSegSpace;
	if (cp === 0x3000) return WordBreakProperty.WSegSpace;

	// Extend (same as grapheme extend)
	if (validCodepoint(cp) && packedProperties(cp) & 64)
		return WordBreakProperty.Extend;

	// ALetter (alphabetic)
	if (cp >= 0x0041 && cp <= 0x005a) return WordBreakProperty.ALetter;
	if (cp >= 0x0061 && cp <= 0x007a) return WordBreakProperty.ALetter;
	if (cp >= 0x00c0 && cp <= 0x00d6) return WordBreakProperty.ALetter;
	if (cp >= 0x00d8 && cp <= 0x00f6) return WordBreakProperty.ALetter;
	if (cp >= 0x00f8 && cp <= 0x024f) return WordBreakProperty.ALetter;
	if (cp >= 0x0250 && cp <= 0x02af) return WordBreakProperty.ALetter;
	if (cp >= 0x0370 && cp <= 0x03ff) return WordBreakProperty.ALetter;
	if (cp >= 0x0400 && cp <= 0x04ff) return WordBreakProperty.ALetter;
	if (cp >= 0x0500 && cp <= 0x052f) return WordBreakProperty.ALetter;
	if (cp >= 0x0531 && cp <= 0x0556) return WordBreakProperty.ALetter;
	if (cp >= 0x0560 && cp <= 0x0588) return WordBreakProperty.ALetter;
	if (cp >= 0x0600 && cp <= 0x06ff) return WordBreakProperty.ALetter;
	if (cp >= 0x0900 && cp <= 0x097f) return WordBreakProperty.ALetter;
	if (cp >= 0x0980 && cp <= 0x09ff) return WordBreakProperty.ALetter;
	if (cp >= 0x0a00 && cp <= 0x0a7f) return WordBreakProperty.ALetter;
	if (cp >= 0x0a80 && cp <= 0x0aff) return WordBreakProperty.ALetter;
	if (cp >= 0x0b00 && cp <= 0x0b7f) return WordBreakProperty.ALetter;
	if (cp >= 0x0b80 && cp <= 0x0bff) return WordBreakProperty.ALetter;
	if (cp >= 0x0c00 && cp <= 0x0c7f) return WordBreakProperty.ALetter;
	if (cp >= 0x0c80 && cp <= 0x0cff) return WordBreakProperty.ALetter;
	if (cp >= 0x0d00 && cp <= 0x0d7f) return WordBreakProperty.ALetter;
	if (cp >= 0x0e00 && cp <= 0x0e7f) return WordBreakProperty.ALetter;
	if (cp >= 0x0e80 && cp <= 0x0eff) return WordBreakProperty.ALetter;
	if (cp >= 0x1000 && cp <= 0x109f) return WordBreakProperty.ALetter;
	if (cp >= 0x10a0 && cp <= 0x10ff) return WordBreakProperty.ALetter;
	if (cp >= 0x1100 && cp <= 0x11ff) return WordBreakProperty.ALetter;
	if (cp >= 0x1780 && cp <= 0x17ff) return WordBreakProperty.ALetter;
	if (cp >= 0x3040 && cp <= 0x309f) return WordBreakProperty.ALetter; // Hiragana
	if (cp >= 0x1f00 && cp <= 0x1fff) return WordBreakProperty.ALetter;
	if (cp >= 0x2c00 && cp <= 0x2c5f) return WordBreakProperty.ALetter;
	if (cp >= 0xa000 && cp <= 0xa48f) return WordBreakProperty.ALetter;
	if (cp >= 0xa4d0 && cp <= 0xa4ff) return WordBreakProperty.ALetter;
	if (cp >= 0xa500 && cp <= 0xa63f) return WordBreakProperty.ALetter;
	if (cp >= 0xa640 && cp <= 0xa69f) return WordBreakProperty.ALetter;
	if (cp >= 0xa720 && cp <= 0xa7ff) return WordBreakProperty.ALetter;
	if (cp >= 0xab00 && cp <= 0xab6f) return WordBreakProperty.ALetter;
	if (cp >= 0xac00 && cp <= 0xd7af) return WordBreakProperty.ALetter; // Hangul
	if (cp >= 0xfb00 && cp <= 0xfb06) return WordBreakProperty.ALetter;
	if (cp >= 0xff21 && cp <= 0xff3a) return WordBreakProperty.ALetter;
	if (cp >= 0xff41 && cp <= 0xff5a) return WordBreakProperty.ALetter;

	return WordBreakProperty.Other;
}

/**
 * Grapheme cluster boundary result
 */
export interface GraphemeBoundaries {
	/** Boundary positions (indices where clusters end) */
	boundaries: number[];
	/** Grapheme break properties */
	properties: GraphemeBreakProperty[];
}

// GB3-GB9b, GB9c, GB11 and GB12-13 in UAX #29. Advance over UTF-16
// directly for split/count. The public code point API records offsets instead.
function scanGraphemes(
	input: string | number[],
	out?: string[],
	details?: GraphemeBoundaries,
): number {
	const G = GraphemeBreakProperty;
	let previous = G.Other,
		oddRegional = false,
		pictographic = false,
		afterEmojiJoiner = false;
	let conjunct = ConjunctState.None,
		start = 0,
		count = 0;
	const text = typeof input === "string";
	for (let i = 0; i < input.length; ) {
		const cp = text ? input.codePointAt(i)! : input[i]!;
		const mask = text || validCodepoint(cp) ? packedProperties(cp) : 0;
		const current = mask & 15,
			indic = (mask >> 4) & 3;
		details?.properties.push(current);
		let split = i !== 0;
		if (previous === G.CR && current === G.LF) split = false;
		else if (!isGraphemeControl(previous) && !isGraphemeControl(current)) {
			if (
				(previous === G.L &&
					(current === G.L ||
						current === G.V ||
						current === G.LV ||
						current === G.LVT)) ||
				((previous === G.LV || previous === G.V) &&
					(current === G.V || current === G.T)) ||
				((previous === G.LVT || previous === G.T) && current === G.T) ||
				current === G.Extend ||
				current === G.ZWJ ||
				current === G.SpacingMark ||
				previous === G.Prepend ||
				(conjunct === ConjunctState.Linked && indic === Conjunct.Consonant) ||
				(afterEmojiJoiner && current === G.Extended_Pictographic) ||
				(current === G.Regional_Indicator && oddRegional)
			)
				split = false;
		}
		if (split) {
			if (out && text) out.push(input.slice(start, i));
			details?.boundaries.push(i);
			count++;
			start = i;
		}
		if (indic === Conjunct.Consonant) conjunct = ConjunctState.Consonant;
		else if (indic === Conjunct.Linker && conjunct !== ConjunctState.None)
			conjunct = ConjunctState.Linked;
		else if (indic !== Conjunct.Extend) conjunct = ConjunctState.None;
		afterEmojiJoiner = current === G.ZWJ && pictographic;
		if (current !== G.Extend)
			pictographic = current === G.Extended_Pictographic;
		oddRegional = current === G.Regional_Indicator && !oddRegional;
		previous = current;
		i += text && cp > 0xffff ? 2 : 1;
	}
	if (!input.length) return 0;
	details?.boundaries.push(input.length);
	if (out && text) out.push(input.slice(start));
	return count + 1;
}

function isGraphemeControl(property: GraphemeBreakProperty): boolean {
	return (
		property === GraphemeBreakProperty.Control ||
		property === GraphemeBreakProperty.CR ||
		property === GraphemeBreakProperty.LF
	);
}

export function findGraphemeBoundaries(
	codepoints: number[],
): GraphemeBoundaries {
	const result: GraphemeBoundaries = { properties: [], boundaries: [] };
	scanGraphemes(codepoints, undefined, result);
	return result;
}
/**
 * Word boundary result
 */
export interface WordBoundaries {
	/** Boundary positions */
	boundaries: number[];
	/** Word break properties */
	properties: WordBreakProperty[];
}

/**
 * Find word boundaries in codepoints
 * @param codepoints Array of Unicode codepoints
 * @returns Object containing boundary positions and word break properties
 */
export function findWordBoundaries(codepoints: number[]): WordBoundaries {
	const len = codepoints.length;
	const properties: WordBreakProperty[] = [];
	const boundaries: number[] = [];

	for (let i = 0; i < codepoints.length; i++) {
		const cp = codepoints[i]!;
		properties.push(getWordBreakProperty(cp));
	}

	if (len === 0) return { boundaries, properties };

	// WB1: Break at the start
	boundaries.push(0);

	let riCount = 0;

	for (let i = 1; i < len; i++) {
		const prev = properties[i - 1];
		const curr = properties[i];

		let shouldBreak = true;

		// WB3: Do not break within CRLF
		if (prev === WordBreakProperty.CR && curr === WordBreakProperty.LF) {
			shouldBreak = false;
		}
		// WB3a-b: Break before and after Newlines
		else if (
			prev === WordBreakProperty.Newline ||
			prev === WordBreakProperty.CR ||
			prev === WordBreakProperty.LF
		) {
			shouldBreak = true;
		} else if (
			curr === WordBreakProperty.Newline ||
			curr === WordBreakProperty.CR ||
			curr === WordBreakProperty.LF
		) {
			shouldBreak = true;
		}
		// WB3c: Do not break within emoji ZWJ sequences
		else if (
			prev === WordBreakProperty.ZWJ &&
			curr === WordBreakProperty.Extended_Pictographic
		) {
			shouldBreak = false;
		}
		// WB3d: Keep horizontal whitespace together
		else if (
			prev === WordBreakProperty.WSegSpace &&
			curr === WordBreakProperty.WSegSpace
		) {
			shouldBreak = false;
		}
		// WB4: Ignore Format and Extend characters
		else if (
			curr === WordBreakProperty.Format ||
			curr === WordBreakProperty.Extend ||
			curr === WordBreakProperty.ZWJ
		) {
			shouldBreak = false;
		}
		// WB5: Do not break between most letters
		else if (
			(prev === WordBreakProperty.ALetter ||
				prev === WordBreakProperty.Hebrew_Letter) &&
			(curr === WordBreakProperty.ALetter ||
				curr === WordBreakProperty.Hebrew_Letter)
		) {
			shouldBreak = false;
		}
		// WB6-7: Do not break letters across certain punctuation
		else if (
			(prev === WordBreakProperty.ALetter ||
				prev === WordBreakProperty.Hebrew_Letter) &&
			(curr === WordBreakProperty.MidLetter ||
				curr === WordBreakProperty.MidNumLet ||
				curr === WordBreakProperty.Single_Quote)
		) {
			// Look ahead
			if (i + 1 < len) {
				const next = properties[i + 1];
				if (
					next === WordBreakProperty.ALetter ||
					next === WordBreakProperty.Hebrew_Letter
				) {
					shouldBreak = false;
				}
			}
		}
		// WB8-10: Do not break within sequences of digits
		else if (
			prev === WordBreakProperty.Numeric &&
			curr === WordBreakProperty.Numeric
		) {
			shouldBreak = false;
		} else if (
			(prev === WordBreakProperty.ALetter ||
				prev === WordBreakProperty.Hebrew_Letter) &&
			curr === WordBreakProperty.Numeric
		) {
			shouldBreak = false;
		} else if (
			prev === WordBreakProperty.Numeric &&
			(curr === WordBreakProperty.ALetter ||
				curr === WordBreakProperty.Hebrew_Letter)
		) {
			shouldBreak = false;
		}
		// WB11-12: Do not break within sequences with numeric separators
		else if (
			prev === WordBreakProperty.Numeric &&
			(curr === WordBreakProperty.MidNum ||
				curr === WordBreakProperty.MidNumLet ||
				curr === WordBreakProperty.Single_Quote)
		) {
			if (i + 1 < len && properties[i + 1] === WordBreakProperty.Numeric) {
				shouldBreak = false;
			}
		}
		// WB13: Do not break between Katakana
		else if (
			prev === WordBreakProperty.Katakana &&
			curr === WordBreakProperty.Katakana
		) {
			shouldBreak = false;
		}
		// WB13a-b: ExtendNumLet binding
		else if (
			(prev === WordBreakProperty.ALetter ||
				prev === WordBreakProperty.Hebrew_Letter ||
				prev === WordBreakProperty.Numeric ||
				prev === WordBreakProperty.Katakana ||
				prev === WordBreakProperty.ExtendNumLet) &&
			curr === WordBreakProperty.ExtendNumLet
		) {
			shouldBreak = false;
		} else if (
			prev === WordBreakProperty.ExtendNumLet &&
			(curr === WordBreakProperty.ALetter ||
				curr === WordBreakProperty.Hebrew_Letter ||
				curr === WordBreakProperty.Numeric ||
				curr === WordBreakProperty.Katakana)
		) {
			shouldBreak = false;
		}
		// WB15-16: Do not break within emoji flag sequences
		else if (
			prev === WordBreakProperty.Regional_Indicator &&
			curr === WordBreakProperty.Regional_Indicator
		) {
			if (riCount % 2 === 1) {
				shouldBreak = false;
			}
		}

		// Track RI count
		if (curr === WordBreakProperty.Regional_Indicator) {
			riCount++;
		} else {
			riCount = 0;
		}

		if (shouldBreak) {
			boundaries.push(i);
		}
	}

	// WB2: Break at the end
	boundaries.push(len);

	return { boundaries, properties };
}

function simpleAscii(text: string) {
	// CRLF is the only multi-code-point grapheme made entirely of ASCII.
	return !/[^\\x00-\\x7f]/.test(text) && !text.includes("\\r\\n");
}

/**
 * Split text into grapheme clusters
 * @param text Text string to split
 * @returns Array of grapheme cluster strings
 */
export function splitGraphemes(text: string): string[] {
	if (simpleAscii(text)) return text.split("");
	const out: string[] = [];
	scanGraphemes(text, out);
	return out;
}

/**
 * Split text into words
 * @param text Text string to split
 * @returns Array of word strings (whitespace-only segments are filtered out)
 */
export function splitWords(text: string): string[] {
	return wordSegments(text, findWordBoundaries);
}

/** Split using Unicode 17 word boundaries and omit whitespace-only segments. */
export function splitUnicodeWords(text: string): string[] {
	return wordSegments(text, findUnicodeWordBoundaries);
}

function wordSegments(
	text: string,
	findBoundaries: typeof findWordBoundaries,
): string[] {
	const codepoints: number[] = [];
	const chars = [...text];

	for (let i = 0; i < chars.length; i++) {
		const char = chars[i]!;
		codepoints.push(char.codePointAt(0) ?? 0);
	}

	const { boundaries, properties } = findBoundaries(codepoints);
	const words: string[] = [];

	for (let i = 0; i < boundaries.length - 1; i++) {
		const start = boundaries[i]!;
		const end = boundaries[i + 1]!;

		// Skip whitespace-only segments
		let hasContent = false;
		for (let j = start; j < end; j++) {
			const prop = properties[j];
			if (
				prop !== WordBreakProperty.WSegSpace &&
				prop !== WordBreakProperty.CR &&
				prop !== WordBreakProperty.LF &&
				prop !== WordBreakProperty.Newline
			) {
				hasContent = true;
				break;
			}
		}

		if (hasContent) {
			words.push(chars.slice(start, end).join(""));
		}
	}

	return words;
}

/**
 * Count grapheme clusters in text
 * @param text Text string to analyze
 * @returns Number of grapheme clusters in the text
 */
export function countGraphemes(text: string): number {
	if (simpleAscii(text)) return text.length;
	return scanGraphemes(text);
}

/**
 * Analyze grapheme boundaries for glyph infos
 * @param infos Array of glyph information objects
 * @returns Object containing boundary positions and grapheme break properties
 */
export function analyzeGraphemesForGlyphs(
	infos: GlyphInfo[],
): GraphemeBoundaries {
	const codepoints = infos.map((info) => info.codepoint);
	return findGraphemeBoundaries(codepoints);
}

/**
 * Analyze word boundaries for glyph infos
 * @param infos Array of glyph information objects
 * @returns Object containing boundary positions and word break properties
 */
export function analyzeWordsForGlyphs(infos: GlyphInfo[]): WordBoundaries {
	const codepoints = infos.map((info) => info.codepoint);
	return findWordBoundaries(codepoints);
}

/** Unicode 17 Word_Break with a separate class for otherwise unclassified pictographs. */
export function getUnicodeWordBreakProperty(cp: number): WordBreakProperty {
	if (!validCodepoint(cp)) return WordBreakProperty.Other;
	const property = wordEntries[(wordPages[cp >>> 7]! << 7) | (cp & 127)]!;
	return (
		property ||
		(getGraphemeBreakProperty(cp) ===
		GraphemeBreakProperty.Extended_Pictographic
			? WordBreakProperty.Extended_Pictographic
			: WordBreakProperty.Other)
	);
}

/** Unicode 17 default word boundaries, including whitespace, in code point offsets. */
export function findUnicodeWordBoundaries(
	codepoints: number[],
): WordBoundaries {
	const W = WordBreakProperty;
	const properties = codepoints.map(getUnicodeWordBreakProperty);
	const boundaries: number[] = [];
	if (!properties.length) return { properties, boundaries };
	boundaries.push(0);
	const ignored = (p: number) =>
		p === W.Extend || p === W.Format || p === W.ZWJ;
	const newline = (p: number) => p === W.CR || p === W.LF || p === W.Newline;
	const letter = (p: number) => p === W.Hebrew_Letter || p === W.ALetter;
	const word = (p: number) =>
		letter(p) || p === W.Numeric || p === W.Katakana || p === W.ExtendNumLet;
	const midLetter = (p: number) =>
		p === W.Single_Quote || p === W.MidNumLet || p === W.MidLetter;
	const midNumber = (p: number) =>
		p === W.Single_Quote || p === W.MidNumLet || p === W.MidNum;
	let left = properties[0]!,
		before = W.Other,
		oddRegional = left === W.Regional_Indicator;
	for (let i = 1; i < properties.length; i++) {
		// WB3-WB4 use immediate neighbors, later rules skip Extend, Format and ZWJ.
		const previous = properties[i - 1]!,
			current = properties[i]!;
		let split = true;
		if (previous === W.CR && current === W.LF) split = false;
		else if (!newline(previous) && !newline(current)) {
			if (
				(previous === W.ZWJ &&
					getGraphemeBreakProperty(codepoints[i]!) ===
						GraphemeBreakProperty.Extended_Pictographic) ||
				(previous === W.WSegSpace && current === W.WSegSpace) ||
				ignored(current)
			)
				split = false;
			else {
				let j = i + 1;
				if (
					midLetter(current) ||
					midNumber(current) ||
					current === W.Double_Quote
				)
					while (j < properties.length && ignored(properties[j]!)) j++;
				const after = properties[j] ?? W.Other;
				// WB5-WB7c, WB8-WB12, WB13-WB13b and WB15-WB16.
				if (
					(letter(left) && letter(current)) ||
					(letter(left) && midLetter(current) && letter(after)) ||
					(letter(before) && midLetter(left) && letter(current)) ||
					(left === W.Hebrew_Letter && current === W.Single_Quote) ||
					(left === W.Hebrew_Letter &&
						current === W.Double_Quote &&
						after === W.Hebrew_Letter) ||
					(before === W.Hebrew_Letter &&
						left === W.Double_Quote &&
						current === W.Hebrew_Letter) ||
					(left === W.Numeric && (current === W.Numeric || letter(current))) ||
					(letter(left) && current === W.Numeric) ||
					(left === W.Numeric && midNumber(current) && after === W.Numeric) ||
					(before === W.Numeric && midNumber(left) && current === W.Numeric) ||
					(left === W.Katakana && current === W.Katakana) ||
					(word(left) && current === W.ExtendNumLet) ||
					(left === W.ExtendNumLet && word(current)) ||
					(oddRegional && current === W.Regional_Indicator)
				)
					split = false;
			}
		}
		if (split) boundaries.push(i);
		if (!ignored(current) || newline(previous)) {
			before = left;
			left = current;
			oddRegional = current === W.Regional_Indicator && !oddRegional;
		}
	}
	boundaries.push(properties.length);
	return { properties, boundaries };
}
