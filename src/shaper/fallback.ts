import type { Font } from "../font/font.ts";
import { getGlyphClass } from "../font/tables/gdef.ts";
import { getKernValue } from "../font/tables/kern.ts";
import type { GlyphInfo, GlyphPosition } from "../types.ts";
import { GlyphClass } from "../types.ts";
import { getCombiningClass } from "../unicode/normalize.ts";

// The fallback mark ranges fit in the BMP. One bit per code point
// lets width initialization check them without another scan of the run.
const markBits = new Uint32Array(0x10000 >>> 5);

function addMarkRange(start: number, end: number): void {
	for (let cp = start; cp < end; cp++) markBits[cp >>> 5]! |= 1 << (cp & 31);
}

addMarkRange(0x0300, 0x0370); // Latin combining
addMarkRange(0x0591, 0x05c8); // Hebrew
addMarkRange(0x0610, 0x0900); // Arabic and extended
addMarkRange(0x093c, 0x0970); // Devanagari marks
addMarkRange(0x09bc, 0x09ff); // Bengali marks
addMarkRange(0x0a3c, 0x0a75); // Gurmukhi marks
addMarkRange(0x0abc, 0x0aff); // Gujarati marks
addMarkRange(0x0b3c, 0x0b70); // Oriya marks
addMarkRange(0x0bcd, 0x0bd8); // Tamil marks
addMarkRange(0x0c4d, 0x0c70); // Telugu marks
addMarkRange(0x0cbc, 0x0cff); // Kannada marks
addMarkRange(0x0d4d, 0x0d70); // Malayalam marks
addMarkRange(0x0dca, 0x0df5); // Sinhala marks
addMarkRange(0x0e31, 0x0e50); // Thai marks
addMarkRange(0x0eb1, 0x0ed0); // Lao marks
addMarkRange(0x0f18, 0x0f88); // Tibetan marks
addMarkRange(0x1037, 0x103b); // Myanmar marks
addMarkRange(0x1ab0, 0x1b00); // Combining Extended
addMarkRange(0x1dc0, 0x1e00); // Combining Supplement
addMarkRange(0x302a, 0x3030); // Hangul combining
addMarkRange(0x3099, 0x309b); // Kana voicing
addMarkRange(0xfe20, 0xfe30); // Combining half marks

export enum PositionFlags {
	None = 0,
	HasFallbackMarks = 1,
	HasIgnorables = 2,
}

export function fallbackMarkBit(cp: number): PositionFlags {
	return cp >= 0 && cp < 0x10000
		? (markBits[cp >>> 5]! >>> (cp & 31)) & PositionFlags.HasFallbackMarks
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

// Shaping has already checked the code points while assigning advances.
export function positionFallbackMarks(
	font: Font,
	infos: GlyphInfo[],
	positions: GlyphPosition[],
): void {
	// Keep the nearest base as we advance. Searching backwards per mark
	// makes a single long run of combining characters quadratic.
	let baseIndex = -1;
	const gdef = font.gdef;
	for (let i = 0; i < infos.length; i++) {
		const info = infos[i]!;
		const cls = getGlyphClass(gdef, info.glyphId);
		const ccc = getCombiningClass(info.codepoint);
		const previous = baseIndex;
		if (cls === GlyphClass.Base || (cls === 0 && ccc === 0)) baseIndex = i;
		if (previous < 0 || (cls !== GlyphClass.Mark && ccc === 0)) continue;

		const pos = positions[i]!;
		const base = positions[previous]!;
		const width = font.advanceWidth(infos[previous]!.glyphId);
		const markWidth = font.advanceWidth(info.glyphId);
		// Full-cell marks in a fixed-pitch font already contain the vertical
		// placement in their outlines. Overlay their cell on the base cell.
		const fullCell =
			width > 0 && width === markWidth && font.post?.isFixedPitch;
		pos.xOffset = base.xOffset + (width - markWidth) / 2 - width;
		pos.yOffset =
			base.yOffset + (fullCell ? 0 : fallbackHeight(ccc) * font.unitsPerEm);
		pos.xAdvance = 0;
		pos.yAdvance = 0;
	}
}

// Approximate vertical placement in em units when the font has no anchors.
function fallbackHeight(ccc: number): number {
	if (ccc === 1) return 0.3;
	if (ccc >= 7 && ccc <= 9) return -0.1;
	if (ccc >= 10 && ccc <= 22) return -0.2;
	if (ccc >= 23 && ccc <= 35) return ccc < 30 ? -0.15 : 0.6;
	if (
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
 * Apply fallback kerning using kern table
 */
export function applyFallbackKerning(
	font: Font,
	infos: GlyphInfo[],
	positions: GlyphPosition[],
): void {
	const kern = font.kern;
	if (!kern) return;

	for (let i = 0; i < infos.length - 1; i++) {
		const info1 = infos[i];
		const info2 = infos[i + 1];
		if (!info1 || !info2) continue;

		const pos1 = positions[i];
		if (!pos1) continue;

		// Skip marks
		const class1 = font.gdef ? getGlyphClass(font.gdef, info1.glyphId) : 0;
		const class2 = font.gdef ? getGlyphClass(font.gdef, info2.glyphId) : 0;
		if (class1 === GlyphClass.Mark || class2 === GlyphClass.Mark) continue;

		// Get kerning from kern table
		const kernValue = getKernValue(kern, info1.glyphId, info2.glyphId);
		if (kernValue !== 0) {
			pos1.xAdvance += kernValue;
		}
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
	// For Hebrew, Arabic, and other scripts, ensure marks are in canonical order
	// This is typically handled by normalization, but we do a final check here

	let i = 0;
	while (i < infos.length) {
		const info = infos[i];
		if (!info) {
			i++;
			continue;
		}

		const ccc = getCombiningClass(info.codepoint);
		if (ccc === 0) {
			i++;
			continue;
		}

		// Find extent of combining sequence
		let j = i + 1;
		while (j < infos.length) {
			const nextInfo = infos[j];
			if (!nextInfo) break;
			const nextCcc = getCombiningClass(nextInfo.codepoint);
			if (nextCcc === 0) break;
			j++;
		}

		// Sort combining marks by CCC (stable sort)
		if (j - i > 1) {
			const marks = infos.slice(i, j);
			marks.sort((a, b) => {
				const cccA = getCombiningClass(a.codepoint);
				const cccB = getCombiningClass(b.codepoint);
				return cccA - cccB;
			});
			for (let k = 0; k < marks.length; k++) {
				const mark = marks[k]!;
				infos[i + k] = mark;
			}
		}

		i = j;
	}
}
