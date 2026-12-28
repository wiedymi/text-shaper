import { expect, test } from "bun:test";
import type { Font } from "../../src/font/font.ts";
import { PixelMode, rasterizeGlyph } from "../../src/raster/rasterize.ts";

function fontWithModeSensitiveInstructions() {
	const contours = [
		[
			{ x: 0, y: 0, onCurve: true },
			{ x: 500, y: 0, onCurve: true },
			{ x: 500, y: 500, onCurve: true },
			{ x: 0, y: 500, onCurve: true },
		],
	];
	// GETINFO 32, IF grayscale, move the right edge to x = 12 pixels.
	const instructions = Uint8Array.of(
		0xb0,
		32,
		0x88,
		0x58,
		0xb0,
		1,
		0xb8,
		3,
		0,
		0x48,
		0xb0,
		2,
		0xb8,
		3,
		0,
		0x48,
		0x59,
	);
	return {
		isTrueType: true,
		hasHinting: true,
		unitsPerEm: 1000,
		maxp: {},
		getGlyphBounds: () => null,
		getGlyph: () => ({ type: "simple", instructions, contours }),
		advanceWidth: () => 600,
		leftSideBearing: () => 0,
	} as unknown as Font;
}

test("a grayscale glyph cannot leak its grid fit into the monochrome cache", () => {
	const font = fontWithModeSensitiveInstructions();
	const width = (f: Font, pixelMode: PixelMode) =>
		rasterizeGlyph(f, 1, 20, { hinting: true, pixelMode, hintTarget: "normal" })
			?.bitmap.width;
	expect(width(font, PixelMode.Gray)).toBe(12);
	expect(width(fontWithModeSensitiveInstructions(), PixelMode.Mono)).toBe(10);
	expect(width(font, PixelMode.Mono)).toBe(10);
});
