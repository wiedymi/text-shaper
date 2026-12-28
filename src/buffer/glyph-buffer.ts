import type { Font } from "../font/font.ts";
import {
	ClusterLevel,
	Direction,
	type GlyphId,
	type GlyphInfo,
	type GlyphPosition,
} from "../types.ts";

// A successful substitution makes a formatting control visible, even when
// another lookup restores the original glyph ID. Clear the marker for each
// incoming control. Callers can edit the previous code point.
export const substitutedControls = new WeakSet<GlyphInfo>();

// AAT insertions have no source code point. Their public codepoint field is
// zero, which is also the value for an input U+0000.
export const aatInsertedGlyphs = new WeakSet<GlyphInfo>();

// Horizontal mark attachments can cross cluster boundaries. Keep their
// glyph identities so later spacing can follow them through reversal or deletion.
export const markAttachmentParents = new WeakMap<
	GlyphBuffer,
	Map<GlyphInfo, GlyphInfo>
>();

// AAT rearrangement can erase source order within shared or merged clusters.
// Keep the order of the original glyph records only when a move needs it.
export const reorderedSources = new WeakMap<
	GlyphBuffer,
	WeakMap<GlyphInfo, number>
>();

/**
 * Output buffer containing shaped glyphs.
 * Result of the shaping process.
 */
export class GlyphBuffer {
	/** Direction used during shaping */
	direction: Direction = Direction.LTR;

	/** Controls how substitutions merge clusters. */
	clusterLevel = ClusterLevel.MonotoneGraphemes;

	/** Requested script tag. Keeps automatic tags such as "Zyyy". */
	script: string = "Zyyy";

	/** Requested OpenType language system tag, or null for the default. */
	language: string | null = null;

	/** Glyph information array */
	infos: GlyphInfo[] = [];

	/** Glyph position array */
	positions: GlyphPosition[] = [];

	/** Zero-based component for a skipped mark, or -1 for a ligature acting as a mark. */
	ligatureComponents?: Map<GlyphInfo, number>;

	/** Deleted glyph markers for deferred removal */
	private _deleted: Uint8Array | null = null;

	/** Pre-allocated info pool for reuse */
	private _infoPool: GlyphInfo[] = [];
	/** Pre-allocated position pool for reuse */
	private _posPool: GlyphPosition[] = [];
	/** Retain the capacity hint API. Actual allocation is lazy at initialization. */
	static withCapacity(_capacity: number): GlyphBuffer {
		return new GlyphBuffer();
	}

	/** Number of glyphs */
	get length(): number {
		return this.infos.length;
	}

	/** Reset buffer for reuse - reuses existing object pool */
	reset(): void {
		reorderedSources.delete(this);
		markAttachmentParents.delete(this);
		this.ligatureComponents = undefined;
		this.clusterLevel = ClusterLevel.MonotoneGraphemes;
		this.infos.length = 0;
		this.positions.length = 0;
		this._deleted = null;
	}

	/** Initialize from codepoints, reusing pooled objects when possible */
	initFromCodepoints(
		codepoints: ArrayLike<number>,
		clusters: ArrayLike<number>,
		getGlyphId: (codepoint: number) => number,
	): void {
		reorderedSources.delete(this);
		markAttachmentParents.delete(this);
		this.ligatureComponents = undefined;
		const len = codepoints.length;
		const poolLen = this._infoPool.length;

		// Expand pools if needed - batch allocate for efficiency
		if (poolLen < len) {
			// Pre-allocate to avoid repeated push calls
			const needed = len - poolLen;
			for (let i = 0; i < needed; i++) {
				this._infoPool.push({ glyphId: 0, cluster: 0, mask: 0, codepoint: 0 });
				this._posPool.push({
					xAdvance: 0,
					yAdvance: 0,
					xOffset: 0,
					yOffset: 0,
				});
			}
		}

		// Reuse pooled objects
		this.infos.length = len;
		this.positions.length = len;

		for (let i = 0; i < len; i++) {
			const codepoint = codepoints[i]!;
			const info = this._infoPool[i]!;
			if (codepoint >= 0xad) substitutedControls.delete(info);
			info.glyphId = getGlyphId(codepoint);
			info.cluster = clusters[i]!;
			info.mask = 0xffffffff;
			info.codepoint = codepoint;
			this.infos[i] = info;

			const pos = this._posPool[i]!;
			pos.xAdvance = 0;
			pos.yAdvance = 0;
			pos.xOffset = 0;
			pos.yOffset = 0;
			this.positions[i] = pos;
		}

		this._deleted = null;
	}

	/**
	 * Initialize from codepoints with direct font access (no closure).
	 * This is faster than initFromCodepoints for hot paths.
	 */
	initFromCodepointsWithFont(
		codepoints: ArrayLike<number>,
		clusters: ArrayLike<number>,
		font: Font,
	): void {
		reorderedSources.delete(this);
		markAttachmentParents.delete(this);
		this.ligatureComponents = undefined;
		const len = codepoints.length;
		const poolLen = this._infoPool.length;

		// Expand pools if needed - batch allocate for efficiency
		if (poolLen < len) {
			const needed = len - poolLen;
			for (let i = 0; i < needed; i++) {
				this._infoPool.push({ glyphId: 0, cluster: 0, mask: 0, codepoint: 0 });
				this._posPool.push({
					xAdvance: 0,
					yAdvance: 0,
					xOffset: 0,
					yOffset: 0,
				});
			}
		}

		// Reuse pooled objects
		this.infos.length = len;
		this.positions.length = len;

		for (let i = 0; i < len; i++) {
			const codepoint = codepoints[i]!;
			const info = this._infoPool[i]!;
			if (codepoint >= 0xad) substitutedControls.delete(info);
			info.glyphId = font.glyphId(codepoint);
			info.cluster = clusters[i]!;
			info.mask = 0xffffffff;
			info.codepoint = codepoint;
			this.infos[i] = info;

			const pos = this._posPool[i]!;
			pos.xAdvance = 0;
			pos.yAdvance = 0;
			pos.xOffset = 0;
			pos.yOffset = 0;
			this.positions[i] = pos;
		}

		this._deleted = null;
	}

	/** Initialize from glyph infos (positions zeroed) */
	initFromInfos(infos: GlyphInfo[]): void {
		reorderedSources.delete(this);
		markAttachmentParents.delete(this);
		this._deleted = null;
		this.ligatureComponents = undefined;
		this.infos = infos;
		// Pre-allocate positions array with exact size (avoid map allocation overhead)
		const len = infos.length;
		const positions: GlyphPosition[] = new Array(len);
		for (let i = 0; i < len; i++) {
			positions[i] = { xAdvance: 0, yAdvance: 0, xOffset: 0, yOffset: 0 };
		}
		this.positions = positions;
	}

	/** Set advance width for a glyph */
	setAdvance(index: number, xAdvance: number, yAdvance = 0): void {
		const pos = this.positions[index];
		if (pos) {
			pos.xAdvance = xAdvance;
			pos.yAdvance = yAdvance;
		}
	}

	/** Add offset to a glyph position */
	addOffset(index: number, xOffset: number, yOffset: number): void {
		const pos = this.positions[index];
		if (pos) {
			pos.xOffset += xOffset;
			pos.yOffset += yOffset;
		}
	}

	/** Replace glyph at index */
	replaceGlyph(index: number, glyphId: GlyphId): void {
		const info = this.infos[index];
		if (info) {
			info.glyphId = glyphId;
		}
	}

	/** Insert glyph at index */
	insertGlyph(index: number, info: GlyphInfo, position: GlyphPosition): void {
		this.infos.splice(index, 0, info);
		this.positions.splice(index, 0, position);
		const deleted = this._deleted;
		if (deleted) {
			// subarray normalizes negative and out-of-range indices like splice.
			const prefix = deleted.subarray(0, index);
			const next = new Uint8Array(this.infos.length);
			next.set(prefix);
			next.set(deleted.subarray(prefix.length), prefix.length + 1);
			this._deleted = next;
		}
	}

	/** Remove glyphs in range [start, end) */
	removeRange(start: number, end: number): void {
		const count = end - start;
		this.infos.splice(start, count);
		this.positions.splice(start, count);
		const deleted = this._deleted;
		if (deleted && deleted.length > this.infos.length) {
			const removed = deleted.length - this.infos.length;
			const offset = deleted.subarray(0, start).length;
			deleted.copyWithin(offset, offset + removed);
			const remaining = deleted.subarray(0, this.infos.length);
			this._deleted = remaining.includes(1) ? remaining : null;
		}
	}

	/**
	 * Mark a glyph for deferred deletion. Much faster than removeRange for
	 * multiple deletions - call compact() once at end of GSUB phase.
	 */
	markDeleted(index: number): void {
		if (!Number.isInteger(index) || index < 0 || index >= this.infos.length)
			return;
		this._deleted ??= new Uint8Array(this.infos.length);
		this._deleted[index] = 1;
	}

	/** Check if a glyph is marked for deletion */
	isDeleted(index: number): boolean {
		return this._deleted ? this._deleted[index] === 1 : false;
	}

	/** Returns true if there are pending deletions */
	hasPendingDeletions(): boolean {
		return this._deleted !== null;
	}

	/**
	 * Compact buffer by removing all marked-for-deletion glyphs in a single O(n) pass.
	 * Call this after GSUB phase.
	 */
	compact(): void {
		const deleted = this._deleted;
		if (!deleted) return;
		// Everything before the first deletion is already in place.
		let writeIdx = deleted.indexOf(1);
		// Fresh shaping runs compact glyphs before allocating positions.
		const positions = this.positions;
		const hasPositions = positions.length > 0;
		for (let readIdx = writeIdx + 1; readIdx < this.infos.length; readIdx++) {
			if (deleted[readIdx]) continue;
			this.infos[writeIdx] = this.infos[readIdx];
			if (hasPositions) positions[writeIdx] = positions[readIdx];
			writeIdx++;
		}
		this.infos.length = writeIdx;
		if (hasPositions) positions.length = writeIdx;
		this._deleted = null;
	}

	/** Merge clusters from start to end (inclusive) */
	mergeClusters(start: number, end: number): void {
		if (start >= end || start < 0 || end >= this.infos.length) return;

		const cluster = this.infos[start]?.cluster;
		for (let i = start + 1; i <= end; i++) {
			const info = this.infos[i];
			if (info) {
				info.cluster = cluster;
			}
		}
	}

	/** Reverse glyph order (for RTL) */
	reverse(): void {
		this.infos.reverse();
		this.positions.reverse();
		this._deleted?.reverse();
	}

	/** Reverse range [start, end) */
	reverseRange(start: number, end: number): void {
		let i = start;
		let j = end - 1;
		while (i < j) {
			// Swap infos
			const tmpInfo = this.infos[i];
			const tmpInfoJ = this.infos[j];
			if (!tmpInfo || !tmpInfoJ) break;
			this.infos[i] = tmpInfoJ;
			this.infos[j] = tmpInfo;

			// Fresh shaping runs can reorder glyphs before allocating positions.
			const tmpPos = this.positions[i];
			const tmpPosJ = this.positions[j];
			if (tmpPos && tmpPosJ) {
				this.positions[i] = tmpPosJ;
				this.positions[j] = tmpPos;
			}
			if (this._deleted) {
				const mark = this._deleted[i]!;
				this._deleted[i] = this._deleted[j]!;
				this._deleted[j] = mark;
			}

			i++;
			j--;
		}
	}

	/** Sum the signed X and Y advances in font units. */
	getTotalAdvance(): { x: number; y: number } {
		let x = 0;
		let y = 0;
		const positions = this.positions;
		for (let i = 0; i < positions.length; i++) {
			const pos = positions[i]!;
			x += pos.xAdvance;
			y += pos.yAdvance;
		}
		return { x, y };
	}

	/**
	 * Serialize numeric glyph IDs in HarfBuzz text syntax.
	 * HarfBuzz import requires a nonempty run with integer values in range.
	 * The output keeps fractional positions.
	 */
	serialize(): string {
		const parts: string[] = [];
		const infos = this.infos;
		const positions = this.positions;

		for (let i = 0; i < infos.length; i++) {
			const info = infos[i]!;
			const pos = positions[i];
			if (!pos) continue;

			let str = `${info.glyphId}=${info.cluster}`;
			if (pos.xOffset !== 0 || pos.yOffset !== 0) {
				str += `@${pos.xOffset},${pos.yOffset}`;
			}
			str += `+${pos.xAdvance}`;
			if (pos.yAdvance !== 0) str += `,${pos.yAdvance}`;

			parts.push(str);
		}

		return `[${parts.join("|")}]`;
	}

	/** Get glyph IDs as array */
	glyphIds(): GlyphId[] {
		return this.infos.map((info) => info.glyphId);
	}

	/** Get clusters as array */
	clusters(): number[] {
		return this.infos.map((info) => info.cluster);
	}

	/** Iterator for glyph info/position pairs */
	*[Symbol.iterator](): Iterator<{ info: GlyphInfo; position: GlyphPosition }> {
		const infos = this.infos;
		const positions = this.positions;
		for (let i = 0; i < infos.length; i++) {
			const info = infos[i]!;
			const position = positions[i];
			if (!position) continue;
			yield { info, position };
		}
	}
}
