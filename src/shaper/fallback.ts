import {
	type GlyphBuffer,
	markAttachmentParents,
} from "../buffer/glyph-buffer.ts";
import type { Face } from "../font/face.ts";
import { contourBounds, type Font } from "../font/font.ts";
import { getGlyphClass } from "../font/tables/gdef.ts";
import { getKernValue } from "../font/tables/kern.ts";
import { getKerxValue } from "../font/tables/kerx.ts";
import { EMPTY_CLASS_DEF } from "../layout/structures/class-def.ts";
import {
	BufferFlags,
	GlyphClass,
	type GlyphInfo,
	type GlyphPosition,
} from "../types.ts";
import { getCombiningClass, reorderMarks } from "../unicode/normalize.ts";
import { isHangulTone } from "./complex/hangul.ts";
import {
	isCombiningMark,
	isHiddenControl,
	isIgnorable,
	isNonspacingMark,
} from "./glyph-properties.ts";

export enum PositionFlags {
	None = 0,
	HasFallbackMarks = 1,
	HasIgnorables = 2,
}

// Enclosing marks and some nonspacing marks have combining class zero.
// Use the same Unicode categories as the shaper, including non-BMP marks.
export function fallbackMarkBit(cp: number): PositionFlags {
	return isCombiningMark(cp) || getCombiningClass(cp)
		? PositionFlags.HasFallbackMarks
		: PositionFlags.None;
}

/**
 * Fallback mark positioning when GPOS is not available
 * Uses combining class information to position marks
 */
export function applyFallbackMarkPositioning(
	font: Font,
	infos: GlyphInfo[],
	positions: GlyphPosition[],
): void {
	for (let i = 0; i < infos.length; i++) {
		const info = infos[i];
		if (info && fallbackMarkBit(info.codepoint)) {
			positionFallbackMarks(font, infos, positions);
			break;
		}
	}
}

function fallbackBounds(font: Font, id: number, coords?: number[]) {
	if (!id || !font.getGlyphBounds) return null;
	try {
		return coords
			? contourBounds(font.getGlyphContoursWithVariation(id, coords))
			: font.getGlyphBounds(id);
	} catch (error) {
		// Optional outlines must not make metric-only shaping fail.
		if (error instanceof RangeError) return null;
		throw error;
	}
}

// Shaping has already checked the code points while assigning advances.
export function positionFallbackMarks(
	font: Font,
	infos: GlyphInfo[],
	positions: GlyphPosition[],
	direction: "ltr" | "rtl" = "ltr",
	face?: Face,
	flags = BufferFlags.Default,
	vertical = false,
	horizontalBuffer?: GlyphBuffer,
): void {
	// Keep the nearest base as we advance. Searching backwards per mark
	// makes a single long run of combining characters quadratic.
	let baseIndex = -1;
	let controlWidth = 0;
	let top = -Infinity;
	let bottom = Infinity;
	let baseBounds: ReturnType<typeof fallbackBounds> | undefined;
	const coords = face?.normalizedCoords;
	const variations = coords?.some(Boolean) ? coords : undefined;
	const metrics = face ?? font;
	// The public helper also accepts a newly initialized, all-zero buffer.
	// Once callers supply advances, use the actual pen position after kerning.
	const hasAdvances = face || positions.some((pos) => pos?.xAdvance);
	const gdef = font.gdef;
	const hasGlyphClasses = gdef && gdef.glyphClassDef !== EMPTY_CLASS_DEF;
	let parents: Map<GlyphInfo, GlyphInfo> | undefined;
	for (let i = 0; i < infos.length; i++) {
		const info = infos[i]!;
		if (isHangulTone(info.codepoint)) continue;
		if (isHiddenControl(font, info)) {
			if (flags & BufferFlags.PreserveDefaultIgnorables)
				controlWidth += vertical
					? positions[i]!.yAdvance
					: positions[i]!.xAdvance;
			continue;
		}
		const ccc = getCombiningClass(info.codepoint);
		let cls = getGlyphClass(gdef, info.glyphId);
		// A shared glyph ID must not turn a letter into a fallback mark
		// just because another character triggered this pass.
		if (cls === GlyphClass.Mark && !ccc && !isCombiningMark(info.codepoint))
			cls = GlyphClass.Base;
		// With no glyph class table, class-zero nonspacing and enclosing
		// marks still attach to the previous base.
		if (
			cls === 0 &&
			!ccc &&
			!hasGlyphClasses &&
			!isIgnorable(info.codepoint) &&
			isCombiningMark(info.codepoint) &&
			!/\p{Mc}/u.test(String.fromCodePoint(info.codepoint))
		)
			cls = GlyphClass.Mark;
		const previous = baseIndex;
		if (
			cls === GlyphClass.Base ||
			cls === GlyphClass.Ligature ||
			(cls === 0 && ccc === 0)
		) {
			baseIndex = i;
			controlWidth = 0;
			top = -Infinity;
			bottom = Infinity;
			baseBounds = undefined;
		}
		if (previous < 0 || (cls !== GlyphClass.Mark && ccc === 0)) continue;

		const pos = positions[i]!;
		const base = positions[previous]!;
		const markWidth = metrics.advanceWidth(info.glyphId);
		// Some zero-width signs place their ink beside the pen. A mark
		// that straddles the pen still needs a horizontal attachment.
		if (!vertical && !ccc && !markWidth && !pos.xAdvance) {
			const ink = fallbackBounds(font, info.glyphId, variations);
			if (!ink || ink.xMin >= 0 || ink.xMax <= 0) continue;
		}
		const width = metrics.advanceWidth(infos[previous]!.glyphId);
		// Full-cell marks in a fixed-pitch font already contain the vertical
		// placement in their outlines. Overlay their cell on the base cell.
		const fullCell =
			width > 0 && width === markWidth && font.post?.isFixedPitch;
		let dx = (width - markWidth) / 2;
		let dy = fullCell ? 0 : fallbackHeight(ccc) * font.unitsPerEm;
		if (dy !== 0 && ccc !== 1) {
			// An outline can already sit above the baseline or have a negative
			// bearing. Align its ink and keep the next mark clear of this one.
			if (baseBounds === undefined)
				baseBounds = fallbackBounds(font, infos[previous]!.glyphId, variations);
			const mark = fallbackBounds(font, info.glyphId, variations);
			if (baseBounds && mark) {
				const inkWidth = mark.xMax - mark.xMin;
				dx = Math.trunc((width - inkWidth) / 2) - mark.xMin;
				const attached = ccc === 23 || (ccc >= 200 && ccc <= 216);
				const gap = attached ? 0 : Math.trunc(font.unitsPerEm / 16);
				if (dy > 0) {
					dy = Math.max(top, baseBounds.yMax) + gap - mark.yMin;
					// Keep half the built-in clearance of a high accent.
					if (dy < 0) dy = Math.floor(dy / 2);
					top = mark.yMax + dy;
				} else {
					dy = Math.min(0, Math.min(bottom, baseBounds.yMin) - gap - mark.yMax);
					bottom = mark.yMin + dy;
				}
			}
		}
		const advance = hasAdvances ? base.xAdvance : width;
		pos.xOffset =
			base.xOffset +
			dx +
			(vertical
				? 0
				: direction === "ltr"
					? -advance - controlWidth
					: controlWidth);
		pos.yOffset =
			base.yOffset + dy + (vertical ? base.yAdvance + controlWidth : 0);
		pos.xAdvance = 0;
		pos.yAdvance = 0;
		if (horizontalBuffer) {
			parents ??= new Map();
			parents.set(info, infos[previous]!);
		}
	}
	if (parents) markAttachmentParents.set(horizontalBuffer!, parents);
}

// Approximate vertical placement in em units when the font has no anchors.
function fallbackHeight(ccc: number): number {
	if (ccc === 1) return 0.3;
	if (ccc >= 7 && ccc <= 9) return -0.1;
	// Hebrew holam and the points after meteg go above the letter.
	if (ccc >= 10 && ccc <= 22) return ccc === 19 ? 0.6 : -0.2;
	// Only kasratan and kasra go below in the Arabic vowel classes.
	if (ccc >= 23 && ccc <= 36) return ccc === 29 || ccc === 32 ? -0.15 : 0.6;
	// Thai, Lao and Tibetan vowels and tones.
	if (ccc === 107 || ccc === 122 || ccc === 130) return 0.6;
	if (
		ccc === 103 ||
		ccc === 118 ||
		ccc === 129 ||
		ccc === 132 ||
		ccc === 200 ||
		ccc === 202 ||
		ccc === 218 ||
		ccc === 220 ||
		ccc === 222 ||
		ccc === 233 ||
		ccc === 240
	)
		return -0.15;
	if (ccc >= 200 && ccc <= 240) return 0.7;
	return 0;
}

/**
 * Apply fallback kerning using Apple or legacy pair data
 */
export function applyFallbackKerning(
	font: Font,
	infos: GlyphInfo[],
	positions: GlyphPosition[],
): void {
	positionFallbackKerning(font, infos, positions, false);
}

// The shaper still holds logical order here. Legacy pairs use visual order.
export function positionFallbackKerning(
	font: Font,
	infos: GlyphInfo[],
	positions: GlyphPosition[],
	rtl: boolean,
): void {
	const kerx = font.kerx;
	const kern = kerx ? null : font.kern;
	if (!kern && !kerx) return;

	const classes = font.gdef?.glyphClassDef;
	let previous = -1;
	for (let i = 0; i < infos.length; i++) {
		const info = infos[i];
		if (!info) {
			previous = -1;
			continue;
		}
		if (isHiddenControl(font, info)) continue;
		// AAT can replace a Unicode nonspacing mark with a spacing glyph.
		const mark =
			classes && classes !== EMPTY_CLASS_DEF
				? classes.get(info.glyphId) === GlyphClass.Mark
				: isNonspacingMark(info.codepoint) &&
					(!kerx || !positions[i]?.xAdvance);
		if (mark) continue;
		if (previous >= 0) {
			const left = rtl ? i : previous;
			const right = rtl ? previous : i;
			const a = infos[left]!.glyphId;
			const b = infos[right]!.glyphId;
			const pos = positions[left];
			if (pos)
				pos.xAdvance += kerx
					? getKerxValue(kerx, a, b)
					: getKernValue(kern!, a, b);
		}
		previous = i;
	}
}

/**
 * Recategorize combining marks for proper processing
 * Some scripts need marks to be processed in specific order
 */
export function recategorizeCombiningMarks(
	_font: Font,
	infos: GlyphInfo[],
): void {
	reorderMarks(infos);
}
