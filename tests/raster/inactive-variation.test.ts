import { expect, test } from "bun:test";
import {
	Font,
	getGlyphPath,
	getGlyphPathWithVariation,
	PixelMode,
	rasterizeGlyph,
	rasterizeGlyphWithVariation,
} from "../../src/index.ts";

const fixture = await Font.fromFile("tests/fixtures/scaled-component-grid.ttf");

test("a nondefault axis with no tuple uses the default grid for a simple glyph", () => {
	const id = 1;
	const coords = [-1];
	expect(getGlyphPathWithVariation(fixture, id, coords)).toEqual(
		getGlyphPath(fixture, id),
	);
	for (const pixelMode of [PixelMode.Gray, PixelMode.LCD, PixelMode.RGBA]) {
		const options = { pixelMode, padding: 0.25 };
		const baseline = rasterizeGlyph(fixture, id, 23, options);
		expect(baseline?.bitmap.buffer.some(Boolean)).toBe(true);
		expect(
			rasterizeGlyphWithVariation(fixture, id, 23, coords, options),
		).toEqual(baseline);
	}
});

test("an inactive composite tuple keeps the default outline coverage", () => {
	const id = fixture.glyphIdForChar("D");
	const coords = [-1];
	expect(getGlyphPathWithVariation(fixture, id, coords)).toEqual(
		getGlyphPath(fixture, id),
	);
	const baseline = rasterizeGlyph(fixture, id, 23);
	expect(baseline?.bitmap.buffer.some(Boolean)).toBe(true);
	expect(rasterizeGlyphWithVariation(fixture, id, 23, coords)).toEqual(
		baseline,
	);
});

test("inactive composite components do not change bitmap dimensions", async () => {
	const font = await Font.fromFile("docs/public/fonts/Inter-Variable.ttf");
	const id = 26;
	const coords = [-0.8, 0];
	expect(getGlyphPathWithVariation(font, id, coords)).toEqual(
		getGlyphPath(font, id),
	);
	const baseline = rasterizeGlyph(font, id, 23)!;
	expect([
		baseline.bitmap.width,
		baseline.bitmap.rows,
		baseline.bearingY,
	]).toEqual([16, 25, 25]);
	expect(rasterizeGlyphWithVariation(font, id, 23, coords)).toEqual(baseline);
});

test("an active tuple on a nested component still varies the mask", () => {
	const id = fixture.glyphIdForChar("E");
	const varied = rasterizeGlyphWithVariation(fixture, id, 64, [1])!;
	expect([varied.bearingX, varied.bearingY]).toEqual([2, 7]);
	expect(varied.bitmap.buffer).toEqual(new Uint8Array(64).fill(255));
	expect(varied).not.toEqual(rasterizeGlyph(fixture, id, 64));
});

test("a composite without its own active tuple uses an active component outline", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoNaskhArabic[wght].ttf");
	const id = 214;
	const coords = [1];
	expect(font.gvar?.glyphVariationData[id]?.tupleVariationHeaders).toEqual([]);
	const variedOutline = getGlyphPathWithVariation(font, id, coords)!;
	expect(variedOutline).not.toEqual(getGlyphPath(font, id));
	const varied = rasterizeGlyphWithVariation(font, id, 23, coords)!;
	expect(varied.bitmap.buffer.some(Boolean)).toBe(true);
	expect(varied).not.toEqual(rasterizeGlyph(font, id, 23));
});
