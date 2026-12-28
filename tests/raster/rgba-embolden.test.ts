import { expect, test } from "bun:test";
import {
	$embolden,
	$emboldenGlyph,
	BitmapBuilder,
	createBitmap,
	emboldenBitmap,
	emboldenBitmapWithBearing,
	PathBuilder,
	PixelMode,
} from "../../src/index.ts";

for (const pitch of [12, -12]) {
	test(`RGBA dilation ignores color at alpha zero with pitch ${pitch}`, () => {
		const backing = new Uint8Array(28).fill(93);
		const buffer = backing.subarray(2, 26);
		const bitmap = { ...createBitmap(2, 2, PixelMode.RGBA), buffer, pitch };
		const top = pitch < 0 ? 12 : 0;
		const bottom = 12 - top;
		buffer.set([240, 20, 5, 160, 0, 0, 255, 0], top);
		buffer.set([10, 130, 40, 64, 2, 255, 80, 0], bottom);
		const original = backing.slice();
		const expected = Uint8Array.of(
			240, 130, 40, 160, 240, 130, 40, 160,
			240, 130, 40, 160, 240, 130, 40, 160,
		);

		expect(emboldenBitmap(bitmap, 1, 1).buffer).toEqual(expected);
		expect(backing).toEqual(original);
	});
}

test("RGBA identity dilation copies the stored bytes", () => {
	const bitmap = createBitmap(2, 1, PixelMode.RGBA);
	bitmap.buffer.set([5, 10, 15, 20, 40, 80, 160, 0]);

	const result = emboldenBitmap(bitmap, 0, 0);
	expect(result.buffer).toEqual(bitmap.buffer);
	expect(result.buffer).not.toBe(bitmap.buffer);
});

test("RGBA dilation keeps the per-channel maximum of visible colors", () => {
	const bitmap = createBitmap(2, 1, PixelMode.RGBA);
	bitmap.buffer.set([240, 20, 5, 160, 10, 130, 40, 64]);

	expect(emboldenBitmap(bitmap, 1, 0).buffer).toEqual(
		Uint8Array.of(240, 130, 40, 160, 240, 130, 40, 160),
	);
});

test("RGBA embolden paths cannot reveal color from the clear side of a gradient", () => {
	const builder = PathBuilder.fromPath({
		commands: [
			{ type: "M", x: 0, y: 0 },
			{ type: "L", x: 2, y: 0 },
			{ type: "L", x: 2, y: 1 },
			{ type: "L", x: 0, y: 1 },
			{ type: "Z" },
		],
		bounds: { xMin: 0, xMax: 2, yMin: 0, yMax: 1 },
	}).rasterizeWithGradient(
		{
			type: "linear",
			x0: 0,
			y0: 0,
			x1: 1,
			y1: 0,
			stops: [
				{ offset: 0, color: [255, 0, 0, 192] },
				{ offset: 1, color: [0, 0, 255, 0] },
			],
		},
		{ width: 2, height: 1, flipY: false },
	);
	const source = builder.toBitmap();
	expect(source.buffer).toEqual(Uint8Array.of(255, 0, 0, 192, 0, 0, 255, 0));
	const glyph = { bitmap: source, bearingX: 3.5, bearingY: 7.25 };
	const expected = Uint8Array.of(255, 0, 0, 192, 255, 0, 0, 192);

	expect(builder.embolden(1, 0).toRGBA()).toEqual(expected);
	expect($embolden(1, 0)(source).buffer).toEqual(expected);

	const expanded = Uint8Array.of(
		255, 0, 0, 192, 255, 0, 0, 192, 255, 0, 0, 192, 0, 0, 0, 0,
	);
	for (const result of [
		emboldenBitmapWithBearing(source, glyph.bearingX, glyph.bearingY, 1, 0),
		$emboldenGlyph(1, 0)(glyph),
		BitmapBuilder.fromRasterizedGlyph(glyph)
			.emboldenWithBearing(1, 0)
			.toRasterizedGlyph(),
	]) {
		expect([result.bearingX, result.bearingY]).toEqual([2.5, 7.25]);
		expect(result.bitmap.buffer).toEqual(expanded);
	}
	expect(builder.toRGBA()).toEqual(source.buffer);
});
