import { expect, test } from "bun:test";
import { BitmapBuilder } from "../../src/fluent/bitmap-builder.ts";
import { PathBuilder } from "../../src/fluent/path-builder.ts";
import { Font } from "../../src/font/font.ts";
import { createBitmap, PixelMode } from "../../src/raster/types.ts";
import { SVG_SCALE } from "../../src/render/path.ts";

for (const glyph of [false, true]) {
	test(`grayscale output owns its bytes after adopting a Buffer as a ${glyph ? "glyph" : "bitmap"}`, () => {
		const bitmap = { ...createBitmap(2, 1), buffer: Buffer.from([123, 77]) };
		const builder = glyph
			? BitmapBuilder.adoptRasterizedGlyph({ bitmap, bearingX: 1, bearingY: 3 })
			: BitmapBuilder.adoptBitmapWithBearing(bitmap, 1, 3);
		builder.toGray()[0] = 0;
		expect(builder.toGray()[0]).toBe(123);
	});
}

for (const operation of ["convert", "cascadeBlur", "fastBlur"] as const) {
	test(`transferring the result of a no-op ${operation} keeps the original bitmap intact`, () => {
		const bitmap = createBitmap(1, 1);
		bitmap.buffer[0] = 91;
		const original = BitmapBuilder.fromBitmapWithBearing(bitmap, 3, 6);
		const result =
			operation === "convert"
				? original.convert(PixelMode.Gray)
				: original[operation](0);
		const owned = result.intoRasterizedGlyph();
		expect(owned).toEqual({ bitmap, bearingX: 3, bearingY: 6 });
		owned.bitmap.buffer[0] = 42;
		expect(original.toGray()[0]).toBe(91);
	});
}

const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
const id = font.glyphId(65);
const glyph = PathBuilder.fromGlyph(font, id)!;
const options = { fontSize: 32 };

test("combining glyphs in the same font retains the SVG font size", () => {
	const svgSize = (path: PathBuilder) =>
		path.toSVGElement(options).match(/viewBox="([^"]+)"/)![1];
	const second = glyph.translate(font.unitsPerEm, 0);
	const pair = PathBuilder.combine(glyph, second);
	const [x, y, w, h] = svgSize(glyph).split(" ").map(Number);
	expect(svgSize(pair)).toBe(
		[x, y, w + options.fontSize * SVG_SCALE, h].join(" "),
	);
	expect(svgSize(PathBuilder.combine(glyph))).toBe(svgSize(glyph));
});

test("mixed raw and pre-sized glyphs keep their original coordinates", () => {
	const sized = PathBuilder.fromGlyphAtSize(font, id, 20)!;
	const mixed = PathBuilder.combine(glyph, sized);
	expect(mixed.toSVGElement(options)).toBe(
		PathBuilder.fromPath(mixed.toPath()).toSVGElement(options),
	);
});
