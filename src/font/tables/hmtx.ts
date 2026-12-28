import type { FWord, GlyphId, UFWord } from "../../types.ts";
import type { Reader } from "../binary/reader.ts";

/** Horizontal metric for a glyph */
export interface LongHorMetric {
	advanceWidth: UFWord;
	lsb: FWord; // left side bearing
}

/** Horizontal metrics table */
export interface HmtxTable {
	hMetrics: LongHorMetric[];
	leftSideBearings: FWord[];
}

/** Each glyph has a signed bearing. Only the first count glyphs store widths. */
export function checkedHmtxLength(
	reader: Reader,
	count: number,
	numGlyphs: number,
): number {
	const length = 2 * (count + numGlyphs);
	if (count > numGlyphs || length > reader.remaining) {
		throw new RangeError("Invalid hmtx metric count or table length");
	}
	return length;
}

/**
 * Parse hmtx table.
 * @param reader - Reader positioned at hmtx table start
 * @param numberOfHMetrics - From hhea table
 * @param numGlyphs - From maxp table
 */
export function parseHmtx(
	reader: Reader,
	numberOfHMetrics: number,
	numGlyphs: number,
): HmtxTable {
	checkedHmtxLength(reader, numberOfHMetrics, numGlyphs);
	// Read full metrics (advanceWidth + lsb)
	const hMetrics: LongHorMetric[] = new Array(numberOfHMetrics);
	for (let i = 0; i < numberOfHMetrics; i++) {
		hMetrics[i] = {
			advanceWidth: reader.ufword(),
			lsb: reader.fword(),
		};
	}

	// Remaining glyphs share the last advanceWidth, only store lsb
	const numLeftSideBearings = numGlyphs - numberOfHMetrics;
	const leftSideBearings: FWord[] = new Array(numLeftSideBearings);
	for (let i = 0; i < numLeftSideBearings; i++) {
		leftSideBearings[i] = reader.fword();
	}

	return { hMetrics, leftSideBearings };
}

/** Get advance width for a glyph */
export function getAdvanceWidth(hmtx: HmtxTable, glyphId: GlyphId): number {
	if (!Number.isInteger(glyphId)) return 0;
	// The last width is shared by all trailing glyphs.
	const index = Math.min(glyphId, hmtx.hMetrics.length - 1);
	return hmtx.hMetrics[index]?.advanceWidth ?? 0;
}

/** Get left side bearing for a glyph */
export function getLeftSideBearing(hmtx: HmtxTable, glyphId: GlyphId): number {
	if (glyphId < hmtx.hMetrics.length) {
		return hmtx.hMetrics[glyphId]?.lsb ?? 0;
	}
	const idx = glyphId - hmtx.hMetrics.length;
	return hmtx.leftSideBearings[idx] ?? 0;
}
