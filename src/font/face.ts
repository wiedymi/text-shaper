import type { GlyphId, Tag, Variation } from "../types.ts";
import { tag } from "../types.ts";
import type { Font } from "./font.ts";
import { mapAxisCoordinate } from "./tables/avar.ts";
import { normalizeAxisValue, type VariationAxis } from "./tables/fvar.ts";
import { CompositeFlag, type Contour, glyphPointCount } from "./tables/glyf.ts";
import { getGlyphDelta, getRawGlyphDelta } from "./tables/gvar.ts";
import { HeadFlags } from "./tables/head.ts";
import { getAdvanceWidthDelta, getLsbDelta } from "./tables/hvar.ts";

// A composite inherits the last flagged component's phantom points, even
// when the composite has no tuple of its own. Match the glyf depth limit.
export function glyphWithPhantoms(font: Font, id: GlyphId) {
	for (let depth = 0; depth <= 32; depth++) {
		const glyph = font.getGlyph(id);
		if (!glyph) return;
		const component =
			glyph.type === "composite" &&
			glyph.components.findLast(
				(part) => part.flags & CompositeFlag.UseMyMetrics,
			);
		if (!component) return { id, glyph, point: glyphPointCount(glyph) };
		id = component.glyphId;
	}
}

// Shared by Face and the rasterizer, which already has normalized coordinates.
export function variationAdvanceDelta(
	font: Font,
	glyphId: GlyphId,
	coords: number[],
): number | undefined {
	const hvar = font.hvar;
	if (hvar) return getAdvanceWidthDelta(hvar, glyphId, coords);
	// Without HVAR, the first two phantom points define the advance.
	if (!coords.some(Boolean)) return;
	const gvar = font.gvar;
	if (!gvar) return;
	const phantom = glyphWithPhantoms(font, glyphId);
	if (
		!phantom ||
		!gvar.glyphVariationData[phantom.id]?.tupleVariationHeaders.length
	)
		return;
	const { id, point: left } = phantom;
	return Math.round(
		getRawGlyphDelta(gvar, id, left + 1, coords).x -
			getRawGlyphDelta(gvar, id, left, coords).x,
	);
}

// Advance widths and heights are unsigned. Keep the signed delta until the
// base metric is known, before kerning or any other layout adjustments.
export function applyAdvanceDelta(
	advance: number,
	delta: number | undefined,
): number {
	return delta === undefined ? advance : Math.max(0, advance + delta);
}

export function variationLeftBearing(
	font: Font,
	glyphId: GlyphId,
	coords: number[],
	varied?: Contour[],
): number {
	const lsb = font.leftSideBearing(glyphId);
	if (!coords.length) return lsb;
	const hvar = font.hvar;
	if (hvar?.lsbMapping) return lsb + getLsbDelta(hvar, glyphId, coords);
	const gvar = coords.some(Boolean) ? font.gvar : null;
	if (!gvar) return lsb;
	const contours =
		varied ?? font.getGlyphContoursWithVariation(glyphId, coords);
	if (!contours?.length) return lsb;
	let min = Infinity;
	for (const contour of contours)
		for (const point of contour) min = Math.min(min, point.x);
	if (min === Infinity) return lsb;
	const phantom = glyphWithPhantoms(font, glyphId);
	if (!phantom) return lsb;
	const { id, glyph, point } = phantom;
	// The head flag fixes the default origin. The first phantom can still vary.
	const origin =
		font.head.flags & HeadFlags.LeftSidebearingAtX0
			? 0
			: (glyph.type === "empty" ? 0 : glyph.xMin) - font.leftSideBearing(id);
	return Math.round(min) - origin - getGlyphDelta(gvar, id, point, coords).x;
}

/**
 * A Face represents a specific instance of a variable font.
 * For non-variable fonts, it simply wraps the Font.
 */
export class Face {
	readonly font: Font;

	/** Normalized axis coordinates [-1, 1] */
	private _coords: number[];

	/** User-space axis values */
	private _variations: Map<Tag, number>;

	/** Cached advance width deltas for variable fonts (glyphId -> delta) */
	private _advanceDeltas: Map<GlyphId, number> | null = null;

	constructor(font: Font, variations?: Record<string, number> | Variation[]) {
		this.font = font;
		this._coords = [];
		this._variations = new Map();

		// Initialize to default axis values
		const fvar = font.fvar;
		if (fvar?.axes.length) {
			this._coords = new Array(fvar.axes.length).fill(0);

			// Apply user variations
			if (variations) {
				this.setVariations(variations);
			}
		}
	}

	/**
	 * Set variation axis values
	 * @param variations Object with axis tags as keys (e.g., { wght: 700, wdth: 100 })
	 *                   or array of Variation objects
	 */
	setVariations(variations: Record<string, number> | Variation[]): void {
		const fvar = this.font.fvar;
		if (!fvar?.axes.length) return;

		// Validate all tags before publishing a new set of axis values.
		const values = new Map(this._variations);
		if (Array.isArray(variations)) {
			for (let i = 0; i < variations.length; i++) {
				const v = variations[i]!;
				values.set(v.tag, v.value);
			}
		} else {
			const entries = Object.entries(variations);
			for (let i = 0; i < entries.length; i++) {
				const [tagStr, value] = entries[i]!;
				const t = tag(tagStr.padEnd(4, " "));
				values.set(t, value);
			}
		}

		// Normalization and avar interpolation each round to 16.16 before
		// the final conversion to F2DOT14 (OpenType variation overview).
		const maps = this.font.avar?.axisSegmentMaps;
		for (let i = 0; i < fvar.axes.length; i++) {
			const axis = fvar.axes[i]!;
			const userValue = values.get(axis.tag) ?? axis.defaultValue;
			const normalized = normalizeAxisValue(
				axis,
				Math.round(userValue * 65536) / 65536,
			);
			let fixed = Math.round(normalized * 65536);
			const map = maps?.[i];
			if (map)
				fixed = Math.round(mapAxisCoordinate(map, fixed / 65536, true) * 65536);
			this._coords[i] = ((fixed + 2) >> 2) / 16384;
		}
		this._variations = values;
		this._advanceDeltas = null;
	}

	/**
	 * Get normalized coordinates for variation processing
	 */
	get normalizedCoords(): number[] {
		return this._coords;
	}

	/**
	 * Check if this is a variable font instance
	 */
	get isVariable(): boolean {
		return this.font.isVariable;
	}

	/**
	 * Get variation axes
	 */
	get axes(): VariationAxis[] {
		return this.font.fvar?.axes ?? [];
	}

	/**
	 * Get current value for an axis
	 */
	getAxisValue(axisTag: Tag | string): number | null {
		const t =
			typeof axisTag === "string" ? tag(axisTag.padEnd(4, " ")) : axisTag;
		const fvar = this.font.fvar;
		if (!fvar) return null;

		const axis = fvar.axes.find((a) => a.tag === t);
		if (!axis) return null;
		return this._variations.get(t) ?? axis.defaultValue;
	}

	/**
	 * Get advance width for a glyph, including variation deltas
	 */
	advanceWidth(glyphId: GlyphId): number {
		const advance = this.font.advanceWidth(glyphId);

		if (!this._coords.length) return advance;
		let delta = this._advanceDeltas?.get(glyphId);
		if (delta === undefined) {
			delta = variationAdvanceDelta(this.font, glyphId, this._coords);
			if (delta === undefined) return advance;
			this._advanceDeltas ??= new Map();
			this._advanceDeltas.set(glyphId, delta);
		}
		return applyAdvanceDelta(advance, delta);
	}

	/**
	 * Get left side bearing for a glyph, including variation deltas
	 */
	leftSideBearing(glyphId: GlyphId): number {
		return variationLeftBearing(this.font, glyphId, this._coords);
	}

	// Delegate common properties to font

	get numGlyphs(): number {
		return this.font.numGlyphs;
	}

	get unitsPerEm(): number {
		return this.font.unitsPerEm;
	}

	get ascender(): number {
		return this.font.ascender;
	}

	get descender(): number {
		return this.font.descender;
	}

	get lineGap(): number {
		return this.font.lineGap;
	}

	glyphId(codepoint: number): GlyphId {
		return this.font.glyphId(codepoint);
	}

	glyphIdForChar(char: string): GlyphId {
		return this.font.glyphIdForChar(char);
	}

	hasTable(t: Tag): boolean {
		return this.font.hasTable(t);
	}

	// Expose tables
	get gdef() {
		return this.font.gdef;
	}
	get gsub() {
		return this.font.gsub;
	}
	get gpos() {
		return this.font.gpos;
	}
	get kern() {
		return this.font.kern;
	}
	get morx() {
		return this.font.morx;
	}
	get cmap() {
		return this.font.cmap;
	}
	get hmtx() {
		return this.font.hmtx;
	}
	get hhea() {
		return this.font.hhea;
	}
}

/**
 * Create a face from a font with optional variations
 */
export function createFace(
	font: Font,
	variations?: Record<string, number> | Variation[],
): Face {
	return new Face(font, variations);
}
