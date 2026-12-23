import type { GlyphId } from "../../types.ts";
import type { Coverage } from "./coverage.ts";

export const addCoverageRange = Symbol("addCoverageRange");

// The inclusive interval projects onto a circular 32-bit mask. A run
// spanning 32 or more consecutive positions sets every bit.
function rangeBits(first: number, last: number): number {
	if (last - first >= 31) return -1;
	const start = -1 << (first & 31),
		end = 0xffffffff >>> (31 - (last & 31));
	return (first & 31) <= (last & 31) ? start & end : start | end;
}

/** A hit still requires the full coverage check. */
export function mayHaveGlyph(
	slots: ArrayLike<number>,
	glyphId: GlyphId,
): boolean {
	return (slots[(glyphId >>> 5) & 31]! & (1 << (glyphId & 31))) !== 0;
}

/**
 * Reject impossible lookups before matching glyphs. Low ten bits select a bit
 * in the optional 1024-bit filter. Collisions still require a coverage check.
 * Three 32-bit summaries also work with short buffers that omit the filter.
 */
export class SetDigest {
	private mask0 = 0;
	private mask1 = 0;
	private mask2 = 0;
	private readonly slots: Uint32Array | null;

	constructor(wide = true) {
		this.slots = wide ? new Uint32Array(32) : null;
	}

	/** Read the wide filter once before scanning a run of glyphs. */
	get glyphSlots(): ArrayLike<number> | null {
		return this.slots;
	}

	static forBuffer(length: number): SetDigest {
		// Small runs rarely amortize allocating and comparing a second bitset.
		return new SetDigest(length >= 48);
	}

	/**
	 * Add a single glyph to the digest
	 * @param glyphId - The glyph ID to add
	 */
	add(glyphId: GlyphId): void {
		if (this.slots) this.slots[(glyphId >>> 5) & 31]! |= 1 << (glyphId & 31);
		this.mask0 |= 1 << (glyphId & 0x1f);
		this.mask1 |= 1 << ((glyphId >> 4) & 0x1f);
		this.mask2 |= 1 << ((glyphId >> 9) & 0x1f);
	}

	// Validated format 2 records need the same filter as individual glyphs.
	// The public addRange deliberately overestimates long intervals.
	[addCoverageRange](first: GlyphId, last: GlyphId): void {
		if (last - first < 4) {
			for (let i = first; i <= last; i++) this.add(i);
			return;
		}
		this.mask0 |= rangeBits(first, last);
		this.mask1 |= rangeBits(first >>> 4, last >>> 4);
		this.mask2 |= rangeBits(first >>> 9, last >>> 9);
		const slots = this.slots;
		if (!slots) return;
		if (last - first >= 1023) {
			slots.fill(0xffffffff);
			return;
		}
		// Endpoints can wrap onto the same slot after 1024 glyph IDs.
		const a = first >>> 5,
			b = last >>> 5;
		if (a === b) slots[a & 31]! |= rangeBits(first, last);
		else {
			slots[a & 31]! |= -1 << (first & 31);
			for (let i = a + 1; i < b; i++) slots[i & 31] = 0xffffffff;
			slots[b & 31]! |= 0xffffffff >>> (31 - (last & 31));
		}
	}

	/**
	 * Add a range of glyphs to the digest
	 * @param start - Start glyph ID (inclusive)
	 * @param end - End glyph ID (inclusive)
	 */
	addRange(start: GlyphId, end: GlyphId): void {
		// For small ranges, add individually
		if (end - start < 32) {
			for (let gid = start; gid <= end; gid++) {
				this.add(gid);
			}
		} else {
			// For large ranges, set all bits (approximation that allows false positives)
			this.slots?.fill(0xffffffff);
			this.mask0 = 0xffffffff;
			this.mask1 = 0xffffffff;
			this.mask2 = 0xffffffff;
		}
	}

	/**
	 * Fast check if glyph MAY be in the set
	 * @param glyphId - The glyph ID to check
	 * @returns False if glyph is definitely NOT in the set, true if glyph MAY be in the set (false positives possible)
	 */
	mayHave(glyphId: GlyphId): boolean {
		const slots = this.slots;
		return slots ? mayHaveGlyph(slots, glyphId) : this.matchesMasks(glyphId);
	}

	private matchesMasks(glyphId: GlyphId): boolean {
		return (
			(this.mask0 & (1 << (glyphId & 0x1f))) !== 0 &&
			(this.mask1 & (1 << ((glyphId >> 4) & 0x1f))) !== 0 &&
			(this.mask2 & (1 << ((glyphId >> 9) & 0x1f))) !== 0
		);
	}

	/**
	 * Add all glyphs from a Coverage table to this digest
	 * @param coverage - The coverage table containing glyphs to add
	 */
	addCoverage(coverage: Coverage): void {
		// Coverage.glyphs() returns all covered glyph IDs
		const glyphs = coverage.glyphs();
		for (let i = 0; i < glyphs.length; i++) {
			const gid = glyphs[i]!;
			this.add(gid);
		}
	}

	/**
	 * Check if this digest MAY intersect with another digest
	 * @param other - The other digest to check intersection with
	 * @returns False if there is definitely NO overlap, true if there MAY be overlap (false positives possible)
	 */
	mayIntersect(other: SetDigest): boolean {
		if (
			!(this.mask0 & other.mask0) ||
			!(this.mask1 & other.mask1) ||
			!(this.mask2 & other.mask2)
		)
			return false;
		const a = this.slots,
			b = other.slots;
		if (!a || !b) return true;
		for (let i = 0; i < a.length; i++) if (a[i]! & b[i]!) return true;
		return false;
	}

	/**
	 * Get raw masks for external comparison
	 * @returns Object containing the three internal mask values
	 */
	getMasks(): { mask0: number; mask1: number; mask2: number } {
		return { mask0: this.mask0, mask1: this.mask1, mask2: this.mask2 };
	}
}

/**
 * Create a SetDigest from multiple Coverage tables (for a lookup with multiple subtables)
 * @param coverages - Array of coverage tables to combine into a single digest
 * @returns A new SetDigest containing all glyphs from all coverage tables
 */
export function createLookupDigest(coverages: Coverage[]): SetDigest {
	const digest = new SetDigest();
	for (let i = 0; i < coverages.length; i++) {
		const coverage = coverages[i]!;
		digest.addCoverage(coverage);
	}
	return digest;
}
