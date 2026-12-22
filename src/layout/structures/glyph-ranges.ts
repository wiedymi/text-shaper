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
		else {
			// Binary search can land inside an integer range for a fraction,
			// or match any range for NaN. Preserve custom fractional bounds.
			if (Number.isInteger(glyph)) return offset;
			return Number.isFinite(glyph) &&
				(!Number.isInteger(ranges[offset]) ||
					!Number.isInteger(ranges[offset + 1]))
				? offset
				: -1;
		}
	}
	return -1;
}
