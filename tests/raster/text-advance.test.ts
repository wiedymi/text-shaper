import { expect, test } from "bun:test";
import { Font } from "../../src/font/font.ts";
import {
	bitmapToGray,
	PixelMode,
	rasterizePath,
	rasterizeText,
} from "../../src/raster/rasterize.ts";
import { getGlyphPath } from "../../src/render/path.ts";

const lepcha = await Font.fromFile("tests/fixtures/NotoSansLepcha-Regular.ttf");
const adobe = await Font.fromFile("tests/fixtures/AdobeVFPrototype.otf");

for (const [size, sizeMode] of [
	[10, "em"],
	[15.19, "height"],
] as const) {
	test(`ten Noto spaces keep their exact nominal width in ${sizeMode} mode`, () => {
		const bitmap = rasterizeText(lepcha, " ".repeat(10), size, { sizeMode })!;
		expect([bitmap.width, bitmap.rows]).toEqual([26, 0]);
	});
}

test("a visible CFF2 run leaves only its nominal advance and requested padding", () => {
	const text = "H".repeat(20);
	// Each nominal advance is 790 units at a scale of 1/100.
	for (const pixelMode of [
		PixelMode.Mono,
		PixelMode.Gray,
		PixelMode.LCD,
		PixelMode.LCD_V,
		PixelMode.RGBA,
	]) {
		const options = { padding: 1, pixelMode };
		const em = rasterizeText(adobe, text, 10, options)!;
		const height = rasterizeText(adobe, text, 12.53, {
			...options,
			sizeMode: "height",
		});
		expect([em.width, em.rows]).toEqual([160, 9]);
		expect(em.buffer.some((sample) => sample > 0)).toBe(true);
		expect(height).toEqual(em);
	}
});

function rectangleFont(unitsPerEm: number, xMin: number, xMax: number) {
	return {
		unitsPerEm,
		glyphId: (codepoint: number) => (codepoint === 32 ? 1 : 2),
		advanceWidth: (glyphId: number) => (glyphId === 1 ? 3 : 0),
		getGlyphContoursAndBounds: (glyphId: number) =>
			glyphId === 1
				? { bounds: null, contours: [] }
				: {
						bounds: { xMin, xMax, yMin: 0, yMax: 100 },
						contours: [
							[
								{ x: xMin, y: 0, onCurve: true },
								{ x: xMax, y: 0, onCurve: true },
								{ x: xMax, y: 100, onCurve: true },
								{ x: xMin, y: 100, onCurve: true },
							],
						],
					},
	} as unknown as Font;
}

test("ink at exact overhanging edges does not round out to empty columns", () => {
	const font = rectangleFont(100, -100, 100);
	const bitmap = rasterizeText(font, "I", 7)!;
	expect([bitmap.width, bitmap.rows]).toEqual([14, 7]);
	expect(bitmap.buffer).toEqual(new Uint8Array(14 * 7).fill(255));
});

test("a true fractional extent still rounds out at the next pixel", () => {
	const font = rectangleFont(100, -100, 100);
	const bitmap = rasterizeText(font, "I", 7 + 2 ** -24)!;
	expect([bitmap.width, bitmap.rows]).toEqual([16, 8]);
});

test("a negative size keeps the nominal width of spaces", () => {
	const font = rectangleFont(100, 0, 100);
	const bitmap = rasterizeText(font, " ".repeat(25), -4)!;
	expect([bitmap.width, bitmap.rows]).toEqual([3, 0]);
});

test("a negative size reflects overhanging ink around the glyph origin", () => {
	const font = rectangleFont(100, -100, 100);
	const bitmap = rasterizeText(font, "I", -7)!;
	expect([bitmap.width, bitmap.rows]).toEqual([14, 7]);
	expect(bitmap.buffer).toEqual(new Uint8Array(14 * 7).fill(255));
});

test("a negative size reverses the position of ink between unequal spaces", () => {
	const font = rectangleFont(100, -25, 75);
	const text = `${" ".repeat(25)}I${" ".repeat(50)}`;
	const row = [0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0];
	const expected = new Uint8Array(11 * 6);
	for (let y = 1; y <= 4; y++) expected.set(row, y * 11);

	for (const pixelMode of [
		PixelMode.Mono,
		PixelMode.Gray,
		PixelMode.LCD,
		PixelMode.LCD_V,
		PixelMode.RGBA,
	]) {
		const bitmap = rasterizeText(font, text, -4, { padding: 1, pixelMode })!;
		expect([bitmap.width, bitmap.rows]).toEqual([11, 6]);
		expect(bitmapToGray(bitmap)).toEqual(expected);
	}
});

test("draw position uses the design-unit sum before rounding on the subpixel grid", () => {
	const font = rectangleFont(1000, 0, 100);
	const size = 12.890625;
	const bitmap = rasterizeText(font, "     I", size)!;
	const expected = rasterizePath(getGlyphPath(font, font.glyphId(73))!, {
		width: 2,
		height: 2,
		scale: size / 1000,
		// Five advances of three design units land on an exact half-step.
		offsetX: 49.5 / 256,
		offsetY: 100 * (size / 1000),
	});
	expect(bitmap).toEqual(expected);
});
