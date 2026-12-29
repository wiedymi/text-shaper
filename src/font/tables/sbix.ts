import type { GlyphId, int16, uint16, uint32 } from "../../types.ts";
import type { Reader } from "../binary/reader.ts";

/**
 * Standard Bitmap Graphics table (sbix)
 * Apple's bitmap/PNG glyph table for color emoji and bitmap fonts
 */
export interface SbixTable {
	version: uint16;
	flags: uint16;
	strikes: SbixStrike[];
}

/**
 * Strike (bitmap size) in sbix
 */
export interface SbixStrike {
	ppem: uint16;
	ppi: uint16;
	glyphData: Map<GlyphId, SbixGlyph>;
}

/**
 * Glyph data in sbix
 */
export interface SbixGlyph {
	originOffsetX: int16;
	originOffsetY: int16;
	graphicType: string; // 4-char tag: 'png ', 'jpg ', 'tiff', 'pdf ', etc.
	data: Uint8Array;
}

/**
 * Common graphic types in sbix
 */
export const SbixGraphicType = {
	PNG: "png ",
	JPG: "jpg ",
	TIFF: "tiff",
	PDF: "pdf ",
	MASK: "mask", // Mask for another glyph
	DUPE: "dupe", // Duplicate of another glyph (data is glyph ID)
} as const;

/**
 * Parse sbix table
 */
export function parseSbix(reader: Reader, numGlyphs: number): SbixTable {
	const tableStart = reader.offset;
	const version = reader.uint16();
	const flags = reader.uint16();
	const numStrikes = reader.uint32();

	const strikeOffsets = reader.uint32Array(numStrikes);
	const headerLength = reader.offset - tableStart;
	// The next physical strike bounds the current one. Keep the directory
	// order for lookups when records have the same PPEM.
	const sortedOffsets = strikeOffsets.slice().sort();
	const strikeEnds = new Map<number, number>();
	let end = reader.length - tableStart;
	for (let i = sortedOffsets.length - 1; i >= 0; i--) {
		const offset = sortedOffsets[i]!;
		if (offset < headerLength)
			throw new RangeError("Invalid sbix strike offset");
		if (offset === sortedOffsets[i + 1]) continue;
		strikeEnds.set(offset, end);
		end = offset;
	}

	// Parse each strike
	const strikes: SbixStrike[] = [];
	for (let i = 0; i < strikeOffsets.length; i++) {
		const strikeOffset = strikeOffsets[i]!;
		const strike = parseStrike(
			reader.slice(
				tableStart + strikeOffset,
				strikeEnds.get(strikeOffset)! - strikeOffset,
			),
			numGlyphs,
		);
		strikes.push(strike);
	}

	return { version, flags, strikes };
}

function parseStrike(strikeReader: Reader, numGlyphs: number): SbixStrike {
	const ppem = strikeReader.uint16();
	const ppi = strikeReader.uint16();

	// Read glyph data offsets (numGlyphs + 1 for sentinel)
	const glyphDataOffsets: uint32[] = [];
	for (let i = 0; i <= numGlyphs; i++) {
		glyphDataOffsets.push(strikeReader.uint32());
	}

	// Parse glyph data
	const glyphData = new Map<GlyphId, SbixGlyph>();

	for (let glyphId = 0; glyphId < numGlyphs; glyphId++) {
		const offset = glyphDataOffsets[glyphId];
		const nextOffset = glyphDataOffsets[glyphId + 1];
		if (offset === undefined || nextOffset === undefined) continue;
		const dataLength = nextOffset - offset;

		if (dataLength <= 8) {
			// No data or just header (minimum is 8 bytes for header)
			continue;
		}

		const glyphReader = strikeReader.slice(offset, dataLength);
		const originOffsetX = glyphReader.int16();
		const originOffsetY = glyphReader.int16();
		const graphicType = glyphReader.tagString();

		// Read actual image data
		const imageDataLength = dataLength - 8;
		const data = glyphReader.bytes(imageDataLength);

		glyphData.set(glyphId, {
			originOffsetX,
			originOffsetY,
			graphicType,
			data,
		});
	}

	return { ppem, ppi, glyphData };
}

/**
 * Get glyph bitmap for a specific ppem
 * Returns the best matching strike
 */
export function getGlyphBitmap(
	sbix: SbixTable,
	glyphId: GlyphId,
	ppem: number,
): SbixGlyph | null {
	// Find best matching strike
	let bestStrike: SbixStrike | null = null;
	let bestDiff = Infinity;

	for (let i = 0; i < sbix.strikes.length; i++) {
		const strike = sbix.strikes[i]!;
		const diff = Math.abs(strike.ppem - ppem);
		if (diff < bestDiff && strike.glyphData.has(glyphId)) {
			bestDiff = diff;
			bestStrike = strike;
		}
	}

	if (!bestStrike) return null;

	return bestStrike.glyphData.get(glyphId) ?? null;
}

/**
 * Get exact ppem strike
 */
export function getStrikeForPpem(
	sbix: SbixTable,
	ppem: number,
): SbixStrike | null {
	return sbix.strikes.find((s) => s.ppem === ppem) ?? null;
}

/**
 * Get all available ppem sizes
 */
export function getAvailablePpemSizes(sbix: SbixTable): number[] {
	return sbix.strikes.map((s) => s.ppem).sort((a, b) => a - b);
}

/**
 * Check if glyph has bitmap data
 */
export function hasGlyphBitmap(
	sbix: SbixTable,
	glyphId: GlyphId,
	ppem?: number,
): boolean {
	for (const strike of sbix.strikes) {
		if (
			(ppem === undefined || strike.ppem === ppem) &&
			strike.glyphData.has(glyphId)
		) {
			return true;
		}
	}
	return false;
}

/**
 * Resolve dupe graphic type
 * Returns the actual glyph data for duplicates
 */
export function resolveDupeGlyph(
	_sbix: SbixTable,
	strike: SbixStrike,
	glyph: SbixGlyph,
): SbixGlyph | null {
	// Each step must lead to a new glyph. A longer chain repeats a glyph.
	let remaining = strike.glyphData.size;
	while (glyph.graphicType === SbixGraphicType.DUPE) {
		if (remaining-- === 0 || glyph.data.length < 2) return null;
		const id = (glyph.data[0]! << 8) | glyph.data[1]!;
		const next = strike.glyphData.get(id);
		if (!next) return null;
		glyph = next;
	}
	return glyph;
}
