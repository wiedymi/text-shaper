import { expect, test } from "bun:test";
import type { Font } from "../../src/font/font.ts";
import { CompositeFlag } from "../../src/font/tables/glyf.ts";
import { HeadFlags } from "../../src/font/tables/head.ts";
import {
	rasterizeGlyph,
	rasterizeGlyphWithTransform,
	rasterizeGlyphWithVariation,
} from "../../src/raster/rasterize.ts";
import { PixelMode } from "../../src/raster/types.ts";
import type { Matrix2D } from "../../src/render/outline-transform.ts";

function makeFont(integerScale = false, limitByPointSize = false): Font {
	// The PREP program disables fitting below either 21 ppem or 20.375 px.
	const limit = limitByPointSize ? [0x4c, 0xb8, 5, 24] : [0x4b, 0xb0, 21];
	return {
		isTrueType: true,
		hasHinting: true,
		unitsPerEm: 1000,
		height: 1250,
		ascender: 1000,
		descender: -250,
		head: { flags: integerScale ? HeadFlags.ForcePPEMToInteger : 0 },
		fvar: { axes: [{}] },
		maxp: {},
		prep: {
			instructions: Uint8Array.of(...limit, 0x50, 0x58, 0xb1, 1, 1, 0x8e, 0x59),
		},
		getGlyphBounds: () => null,
		leftSideBearing: () => 0,
		advanceWidth: () => 500,
		getGlyph: (id: number) =>
			id === 1
				? {
						type: "simple",
						xMin: 0,
						yMax: 500,
						contours: [
							[
								{ x: 0, y: 0, onCurve: true },
								{ x: 500, y: 0, onCurve: true },
								{ x: 500, y: 500, onCurve: true },
								{ x: 0, y: 500, onCurve: true },
							],
						],
						// Push the two right corners to 12 px when fitting is enabled.
						instructions: Uint8Array.of(
							0xb9,
							0,
							1,
							3,
							0,
							0x48,
							0xb9,
							0,
							2,
							3,
							0,
							0x48,
						),
					}
				: {
						type: "composite",
						xMin: 0,
						yMax: 500,
						instructions: new Uint8Array(),
						components: [
							{
								glyphId: 1,
								flags: CompositeFlag.ArgsAreXYValues,
								arg1: 0,
								arg2: 0,
								transform: [1, 0, 0, 1],
							},
						],
					},
	} as unknown as Font;
}

for (const id of [1, 2]) {
	for (const sizeMode of ["em", "height"] as const) {
		test(`PREP inhibition keeps fractional ${sizeMode} size for glyph ${id}`, () => {
			const font = makeFont();
			const size = sizeMode === "em" ? 20.25 : 25.3125;
			const enabledSize = sizeMode === "em" ? 21 : 26.25;
			for (const pixelMode of [PixelMode.Gray, PixelMode.LCD_V]) {
				const options = { sizeMode, pixelMode, hintTarget: "normal" } as const;
				const fitted = { ...options, hinting: true };
				const control = rasterizeGlyph(font, id, size, options);
				expect(control?.bearingY).toBe(11);
				expect(
					rasterizeGlyph(font, id, enabledSize, fitted)?.bitmap.width,
				).toBe(12);
				expect(rasterizeGlyph(font, id, size, fitted)).toEqual(control);
				for (const coords of [[0], [0.5]]) {
					expect(
						rasterizeGlyphWithVariation(font, id, size, coords, fitted),
					).toEqual(control);
				}
				const matrix: Matrix2D = [1, 0, 0, 1, 1, 2];
				expect(
					rasterizeGlyphWithTransform(font, id, size, matrix, fitted),
				).toEqual(rasterizeGlyphWithTransform(font, id, size, matrix, options));
			}
		});
	}
}

test("PREP can toggle fitting across sizes with the same rounded ppem", () => {
	const font = makeFont(false, true);
	const options = { hinting: true, hintTarget: "normal" } as const;
	const enabled = 20.4375;
	expect(rasterizeGlyph(font, 1, enabled, options)?.bitmap.width).toBe(12);
	for (const size of [20.25, 20.125, 20.25]) {
		expect(rasterizeGlyph(font, 1, size, options)).toEqual(
			rasterizeGlyph(font, 1, size),
		);
		expect(rasterizeGlyph(font, 1, enabled, options)?.bitmap.width).toBe(12);
	}
});

test("PREP inhibition honors a font's explicit integer-scale flag", () => {
	const font = makeFont(true);
	const options = { hinting: true, hintTarget: "normal" } as const;
	expect(rasterizeGlyph(font, 1, 20.25, options)).toEqual(
		rasterizeGlyph(font, 1, 20, options),
	);
	expect(rasterizeGlyph(font, 1, 20.25, options)?.bearingY).toBe(10);
	expect(rasterizeGlyph(font, 1, 20.25)?.bearingY).toBe(11);
});

test("a fitted outline cache follows a writable integer-scale flag", () => {
	const font = makeFont(true);
	const size = 20.25;
	const options = { hinting: true, hintTarget: "normal" } as const;
	for (const id of [2, 1]) {
		const unhinted = rasterizeGlyph(font, id, size);
		const rounded = rasterizeGlyph(font, id, 20, options);
		expect(rasterizeGlyph(font, id, size, options)).toEqual(rounded);
		font.head.flags = 0;
		expect(rasterizeGlyph(font, id, size, options)).toEqual(unhinted);
		font.head.flags = HeadFlags.ForcePPEMToInteger;
		expect(rasterizeGlyph(font, id, size, options)).toEqual(rounded);
	}
});
