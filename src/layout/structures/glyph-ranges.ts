import type { GlyphId } from "../../types.ts";

// Both class definitions and coverage tables encode format 2 as triples
// of first glyph, last glyph and a table-specific value.
export const fromRanges = Symbol("fromRanges");

export function findRange(ranges: ArrayLike<number>, glyph: GlyphId): number {
	let low = 0;
	let high = ranges.length / 3 - 1;
	while (low <= high) {
		const mid = (low + high) >>> 1;
		const offset = mid * 3;
		if (glyph > ranges[offset + 1]!) low = mid + 1;
		else if (glyph < ranges[offset]!) high = mid - 1;
		else return offset;
	}
	return -1;
}
