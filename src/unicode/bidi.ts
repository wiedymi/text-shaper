/**
 * Bidirectional text processing (UAX #9)
 */

import type { GlyphInfo } from "../types.ts";
import { Direction } from "../types.ts";
import { resolveLevels } from "./bidi/embedding-levels.ts";
import {
	getBidiCharType,
	getEmbeddingLevels,
	getReorderedIndices,
} from "./bidi/index.ts";
import { mirrorLookup } from "./bidi/mirroring.ts";

/**
 * Result of BiDi processing
 */
export interface BidiResult {
	/** Embedding levels per character */
	levels: Uint8Array;
	/** Paragraph information */
	paragraphs: BidiParagraph[];
}

/**
 * Paragraph info from BiDi algorithm
 */
export interface BidiParagraph {
	start: number;
	end: number;
	level: number;
}

/**
 * Get embedding levels for a string
 */
export function getEmbeddings(
	text: string,
	baseDirection: Direction = Direction.LTR,
): BidiResult {
	return getEmbeddingLevels(text, bidiDirection(baseDirection));
}

function bidiDirection(baseDirection: Direction) {
	return baseDirection === Direction.RTL
		? "rtl"
		: baseDirection === Direction.LTR
			? "ltr"
			: "auto";
}

/**
 * Get reordered UTF-16 indices for visual display. Only whole characters
 * inside the inclusive start and end offsets are reordered.
 */
export function getVisualOrder(
	text: string,
	result: BidiResult,
	start: number = 0,
	end: number = text.length,
): number[] {
	return [...getReorderedIndices(text, result, start, end)];
}

/**
 * Apply BiDi reordering to glyph infos
 */
export function reorderGlyphs(
	infos: GlyphInfo[],
	result: BidiResult,
): GlyphInfo[] {
	if (infos.length === 0) return infos;

	// String APIs expose UTF-16 offsets. Glyph buffers use one slot per code point.
	if (result.levels.length > infos.length) {
		const levels = new Uint8Array(infos.length);
		const paragraphs: BidiParagraph[] = [];
		let offset = 0;
		let start = 0;
		for (let i = 0; i < infos.length; i++) {
			levels[i] = result.levels[offset]!;
			offset += infos[i]!.codepoint > 0xffff ? 2 : 1;
			const range = result.paragraphs[paragraphs.length];
			if (range && offset === range.end + 1) {
				paragraphs.push({ start, end: i, level: range.level });
				start = i + 1;
			}
		}
		if (offset === result.levels.length) result = { levels, paragraphs };
	}

	// Get reordered indices
	const dummyString = "x".repeat(infos.length);
	const indices = getReorderedIndices(dummyString, result, 0, infos.length);

	// Reorder glyphs according to visual order
	const reordered: GlyphInfo[] = [];
	for (let i = 0; i < indices.length; i++) {
		const idx = indices[i]!;
		if (idx < infos.length) {
			const info = infos[idx];
			if (info) {
				reordered.push(info);
			}
		}
	}

	return reordered;
}

/**
 * Get mirrored character for RTL contexts
 */
export function getMirror(codepoint: number): number {
	return mirrorLookup()(codepoint);
}

/**
 * Apply character mirroring for RTL runs
 */
export function applyMirroring(infos: GlyphInfo[], levels: Uint8Array): void {
	const utf16 = levels.length > infos.length;
	let offset = 0;
	for (let i = 0; i < infos.length; i++) {
		const info = infos[i]!;
		const level = levels[offset];
		offset += utf16 && info.codepoint > 0xffff ? 2 : 1;
		if (level === undefined) continue;

		// Odd levels are RTL
		if (level & 1) {
			const mirrored = getMirror(info.codepoint);
			if (mirrored !== info.codepoint) {
				// Store mirrored codepoint - glyph ID will be remapped later
				info.codepoint = mirrored;
			}
		}
	}
}

/**
 * BiDi character type constants
 */
export const BidiType = {
	L: 0x0001, // Left-to-Right
	R: 0x0002, // Right-to-Left
	EN: 0x0004, // European Number
	ES: 0x0008, // European Separator
	ET: 0x0010, // European Terminator
	AN: 0x0020, // Arabic Number
	CS: 0x0040, // Common Separator
	B: 0x0080, // Paragraph Separator
	S: 0x0100, // Segment Separator
	WS: 0x0200, // Whitespace
	ON: 0x0400, // Other Neutral
	BN: 0x0800, // Boundary Neutral
	NSM: 0x1000, // Non-Spacing Mark
	AL: 0x2000, // Arabic Letter
	LRO: 0x4000, // Left-to-Right Override
	RLO: 0x8000, // Right-to-Left Override
	LRE: 0x10000, // Left-to-Right Embedding
	RLE: 0x20000, // Right-to-Left Embedding
	PDF: 0x40000, // Pop Directional Format
	LRI: 0x80000, // Left-to-Right Isolate
	RLI: 0x100000, // Right-to-Left Isolate
	FSI: 0x200000, // First Strong Isolate
	PDI: 0x400000, // Pop Directional Isolate
} as const;

/**
 * Get BiDi character type for a character
 */
export function getCharType(char: string): number {
	return getBidiCharType(char);
}

/**
 * Check if a character is strongly RTL
 */
export function isRTL(codepoint: number): boolean {
	const char = String.fromCodePoint(codepoint);
	const type = getBidiCharType(char);
	return (type & (BidiType.R | BidiType.AL)) !== 0;
}

/**
 * Check if a character is strongly LTR
 */
export function isLTR(codepoint: number): boolean {
	const char = String.fromCodePoint(codepoint);
	const type = getBidiCharType(char);
	return (type & BidiType.L) !== 0;
}

/**
 * Detect base direction from text content
 */
export function detectDirection(text: string): Direction {
	let depth = 0;
	for (const char of text) {
		const type = getBidiCharType(char);
		if (type === BidiType.B) break;
		if (type & (BidiType.LRI | BidiType.RLI | BidiType.FSI)) depth++;
		if (depth) {
			if (type === BidiType.PDI) depth--;
			continue;
		}
		if (type & BidiType.L) return Direction.LTR;
		if (type & (BidiType.R | BidiType.AL)) return Direction.RTL;
	}
	return Direction.LTR; // Default
}

/**
 * Full BiDi processing for shaping
 */
export function processBidi(
	infos: GlyphInfo[],
	baseDirection: Direction = Direction.LTR,
): { infos: GlyphInfo[]; levels: Uint8Array } {
	if (infos.length === 0) {
		return { infos, levels: new Uint8Array(0) };
	}

	const chars = infos.map((i) => String.fromCodePoint(i.codepoint));
	const result = resolveLevels(chars, bidiDirection(baseDirection));

	// Apply character mirroring
	applyMirroring(infos, result.levels);

	// Reorder glyphs for visual order
	const reordered = reorderGlyphs(infos, result);

	return { infos: reordered, levels: result.levels };
}
