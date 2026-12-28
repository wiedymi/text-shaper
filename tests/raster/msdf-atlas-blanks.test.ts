import { expect, test } from "bun:test";
import {
	buildMsdfAsciiAtlas,
	buildMsdfAtlas,
	buildMsdfStringAtlas,
	Font,
	getGlyphPath,
	getGlyphUV,
	msdfAtlasToRGB,
	msdfAtlasToRGBA,
} from "../../src/index.ts";

for (const file of ["Inter-Regular.woff2", "AdobeVFPrototype.otf"]) {
	const font = await Font.fromFile(
		new URL(`../fixtures/${file}`, import.meta.url).pathname,
	);
	const a = font.glyphId(0x41)!;
	const space = font.glyphId(0x20)!;
	const nbsp = font.glyphId(0xa0)!;
	const options = { fontSize: 24, spread: 2.25, padding: 0.25 };

	test(`${file}: named blanks keep their advances in an MSDF atlas`, () => {
		const standalone = buildMsdfAtlas(font, [a], options);
		for (const atlas of [
			buildMsdfAtlas(font, [space, a, space, nbsp], options),
			buildMsdfStringAtlas(font, " A  ", options),
		]) {
			expect([...atlas.glyphs.keys()]).toEqual([a, space, nbsp]);
			const visible = atlas.glyphs.get(a)!;
			expect(visible).toEqual(standalone.glyphs.get(a)!);
			const rgb = msdfAtlasToRGB(atlas);
			const rgba = msdfAtlasToRGBA(atlas);
			for (const id of [space, nbsp]) {
				expect(getGlyphPath(font, id)?.commands).toEqual([]);
				const tile = atlas.glyphs.get(id)!;
				expect(tile).toMatchObject({
					glyphId: id,
					width: 1,
					height: 1,
					bearingX: 0,
					bearingY: 0,
				});
				expect(tile.advance).toBeCloseTo(
					(font.advanceWidth(id) * options.fontSize) / font.unitsPerEm,
					12,
				);
				const pixel = tile.atlasY * atlas.bitmap.width + tile.atlasX;
				expect([...rgb.subarray(pixel * 3, pixel * 3 + 3)]).toEqual([0, 0, 0]);
				expect([...rgba.subarray(pixel * 4, pixel * 4 + 4)]).toEqual([
					0, 0, 0, 255,
				]);
				const uv = getGlyphUV(atlas, id)!;
				expect(uv.u0).toBe(tile.atlasX / atlas.bitmap.width);
				expect(uv.v0).toBe(tile.atlasY / atlas.bitmap.rows);
				expect(uv.u1).toBe((tile.atlasX + 1) / atlas.bitmap.width);
				expect(uv.v1).toBe((tile.atlasY + 1) / atlas.bitmap.rows);
			}
			const direct = msdfAtlasToRGB(standalone);
			for (let y = visible.atlasY; y < visible.atlasY + visible.height; y++) {
				const start = (y * atlas.bitmap.width + visible.atlasX) * 3;
				const original = (y * standalone.bitmap.width + visible.atlasX) * 3;
				expect(rgb.subarray(start, start + visible.width * 3)).toEqual(
					direct.subarray(original, original + visible.width * 3),
				);
			}
		}
	});

	test(`${file}: ASCII and blank-only MSDF atlases retain spaces`, () => {
		const ascii = buildMsdfAsciiAtlas(font, {
			fontSize: 8,
			spread: 1,
			padding: 0,
		});
		const asciiSpace = ascii.glyphs.get(space);
		expect(asciiSpace).toBeDefined();
		expect(asciiSpace!.advance).toBeCloseTo(
			(font.advanceWidth(space) * 8) / font.unitsPerEm,
			12,
		);
		const blank = buildMsdfStringAtlas(font, " \u00a0", {
			fontSize: 8,
			padding: 0,
			maxWidth: 1,
			maxHeight: 1,
		});
		expect(blank.glyphs.get(space)?.width).toBe(1);
		expect(blank.glyphs.has(nbsp)).toBe(false);
		expect(getGlyphUV(blank, space)).toEqual({ u0: 0, v0: 0, u1: 1, v1: 1 });
		expect(msdfAtlasToRGB(blank)).toEqual(new Uint8Array(3));
	});
}
