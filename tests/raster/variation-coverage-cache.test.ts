import { expect, test } from "bun:test";
import { type Font, rasterizeGlyphWithVariation } from "../../src/index.ts";

test("variation coverage follows contour edits at unchanged axis coordinates", () => {
	const strip = [
		{ x: 0, y: 0, onCurve: true },
		{ x: 0.5, y: 0, onCurve: true },
		{ x: 0.5, y: 1, onCurve: true },
		{ x: 0, y: 1, onCurve: true },
	];
	const font = {
		unitsPerEm: 1000,
		getGlyphContoursWithVariation: () => [strip, strip],
	} as unknown as Font;
	const axes = [1];
	const draw = () =>
		rasterizeGlyphWithVariation(font, 1, 1000, axes)!.bitmap.buffer[0];
	expect(draw()).toBe(128);
	expect(draw()).toBe(128);
	// Both overlapping strips widen inside the same one-pixel frame.
	strip[1]!.x = 0.75;
	strip[2]!.x = 0.75;
	expect(draw()).toBe(192);
	expect(draw()).toBe(192);
});
