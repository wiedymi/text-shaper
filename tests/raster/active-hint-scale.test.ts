import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { Font } from "../../src/font/font.ts";
import { HeadFlags } from "../../src/font/tables/head.ts";
import { rasterizeGlyph } from "../../src/raster/rasterize.ts";

const fontPath = fileURLToPath(
	new URL("../fixtures/NotoSansSyriac-Regular.ttf", import.meta.url),
);
const hinting = { hinting: true, hintTarget: "normal" } as const;

for (const sizeMode of ["em", "height"] as const) {
	test(`active TrueType preparation keeps fractional ${sizeMode} scale`, async () => {
		const font = await Font.fromFile(fontPath);
		const glyph = font.glyphId(0x0710);
		const size = (ppem: number) =>
			sizeMode === "height" ? (ppem * font.height) / font.unitsPerEm : ppem;
		const options = { ...hinting, sizeMode };
		const requested = size(20.25);
		const rounded = rasterizeGlyph(font, glyph, size(20), { sizeMode });
		const fractional = rasterizeGlyph(font, glyph, requested, { sizeMode });
		expect(font.hasHinting).toBe(true);
		expect(rounded?.bearingY).toBe(12);
		expect(fractional?.bearingY).toBe(13);

		expect(rasterizeGlyph(font, glyph, size(20), options)).toEqual(rounded);
		const retained = rasterizeGlyph(font, glyph, requested, options);
		expect(retained?.bearingY).toBe(13);
		expect(retained).toEqual(fractional);
		// Both fractional requests return the same integer from MPS and MPPEM.
		const nearbySize = size(sizeMode === "height" ? 20.24609375 : 20.2578125);
		expect(Math.trunc(nearbySize * 64)).toBe(Math.trunc(requested * 64));
		const nearby = rasterizeGlyph(font, glyph, nearbySize, { sizeMode });
		expect(nearby).not.toEqual(fractional);
		expect(rasterizeGlyph(font, glyph, nearbySize, options)).toEqual(nearby);
		expect(rasterizeGlyph(font, glyph, requested, options)).toEqual(fractional);

		const head = font.head;
		if (!head) throw new Error("Expected a TrueType head table");
		const flags = head.flags;
		head.flags |= HeadFlags.ForcePPEMToInteger;
		expect(rasterizeGlyph(font, glyph, requested, options)).toEqual(rounded);
		head.flags = flags;
		expect(rasterizeGlyph(font, glyph, requested, options)).toEqual(fractional);
		expect(retained).toEqual(fractional);
	});
}
