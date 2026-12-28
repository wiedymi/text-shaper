import { substitutedControls } from "../buffer/glyph-buffer.ts";
import type { Font } from "../font/font.ts";
import type { GlyphId, GlyphInfo } from "../types.ts";

export function setGlyphSubstitution(
	info: GlyphInfo,
	replacement: GlyphId,
): void {
	info.glyphId = replacement;
	if (info.codepoint >= 0xad && isIgnorable(info.codepoint))
		substitutedControls.add(info);
}

// Check for zero-width characters after substitution. Their final handling
// must wait until after pair and mark positioning.
// A GSUB ligature can start with a joiner. Its replacement is visible and
// can itself be an attachment target.
export function isIgnorable(cp: number): boolean {
	// Keep Hangul fillers and shorthand controls visible, as in HarfBuzz.
	// A selector can survive cmap processing until GSUB finishes.
	return (
		cp === 0xad ||
		cp === 0x34f ||
		cp === 0x61c ||
		(cp >= 0x17b4 && cp <= 0x17b5) ||
		(cp >= 0x180b && cp <= 0x180f) ||
		(cp >= 0x200b && cp <= 0x200f) ||
		(cp >= 0x202a && cp <= 0x202e) ||
		(cp >= 0x2060 && cp <= 0x206f) ||
		(cp >= 0xfe00 && cp <= 0xfe0f) ||
		cp === 0xfeff ||
		(cp >= 0xfff0 && cp <= 0xfff8) ||
		(cp >= 0x1d173 && cp <= 0x1d17a) ||
		(cp >= 0xe0000 && cp <= 0xe0fff)
	);
}

export function isHiddenControl(font: Font, info: GlyphInfo): boolean {
	return (
		isIgnorable(info.codepoint) &&
		!substitutedControls.has(info) &&
		info.glyphId === font.glyphId(info.codepoint)
	);
}

// The mark cache is shared across fonts. Verify the full
// key on every read so code points 512 apart cannot reuse one another's value.
const markKeys = new Uint32Array(512),
	markValues = new Uint8Array(512);
export function isCombiningMark(cp: number): boolean {
	if (!(cp >= 0x300 && cp <= 0x10ffff && Number.isInteger(cp))) return false;
	const slot = cp & 511;
	if (markKeys[slot] !== cp) {
		markValues[slot] = Number(/\p{M}/u.test(String.fromCodePoint(cp)));
		markKeys[slot] = cp;
	}
	return markValues[slot] !== 0;
}

export function isNonspacingMark(cp: number): boolean {
	return (
		cp >= 0x300 &&
		cp <= 0x10ffff &&
		!isIgnorable(cp) &&
		/\p{Mn}/u.test(String.fromCodePoint(cp))
	);
}
