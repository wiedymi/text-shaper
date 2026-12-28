import { expect, test } from "bun:test";
import { PathBuilder } from "../../src/fluent/path-builder.ts";
import { Font } from "../../src/font/font.ts";
import { transformBitmap2D } from "../../src/raster/bitmap-utils.ts";
import { buildMsdfAtlas, renderMsdf } from "../../src/raster/msdf.ts";
import { renderSdf } from "../../src/raster/sdf.ts";
import { createBitmap } from "../../src/raster/types.ts";
import { rotate2D } from "../../src/render/outline-transform.ts";
import { getGlyphPath, type GlyphPath } from "../../src/render/path.ts";

const rect: GlyphPath = {
	commands: [
		{ type: "M", x: 0, y: 0 },
		{ type: "L", x: 10, y: 0 },
		{ type: "L", x: 10, y: 4 },
		{ type: "L", x: 0, y: 4 },
		{ type: "Z" },
	],
	bounds: { xMin: 0, xMax: 10, yMin: 0, yMax: 4 },
};

for (const deg of [90, 180, 270, 360, -90]) {
	test(`rotation by ${deg} degrees does not add a blank row or column`, () => {
		const expected = deg % 180 === 0 ? [10, 4] : [4, 10];
		const path = PathBuilder.fromPath(rect)
			.rotateDeg(deg)
			.rasterizeAuto({ padding: 0 });
		const source = createBitmap(10, 4);
		source.buffer.fill(255);
		const { bitmap } = transformBitmap2D(
			source,
			rotate2D((deg * Math.PI) / 180),
		);
		expect([path.width, path.height, bitmap.width, bitmap.rows]).toEqual([
			...expected,
			...expected,
		]);
		expect(bitmap.buffer.every((p) => p === 255)).toBe(true);
		expect(path.toGray()).toEqual(bitmap.buffer);
	});
}

test("a rotation near a quarter turn keeps its fractional component", () => {
	const angle = Math.PI / 2 + 1e-8;
	expect(rotate2D(angle)[0]).toBe(Math.cos(angle));
});

for (const multi of [false, true]) {
	test(`automatic ${multi ? "MSDF" : "SDF"} keeps fractional distance with whole rows`, () => {
		const spread = 2.25;
		const path = PathBuilder.fromPath(rect);
		const glyph = multi
			? path.toMsdfAuto({ spread })
			: path.toSdfAuto({ spread });
		const expected = (multi ? renderMsdf : renderSdf)(rect, {
			width: 17,
			height: 11,
			offsetX: 3.25,
			offsetY: 7.25,
			scale: 1,
			flipY: true,
			spread,
		});
		expect([glyph.width, glyph.height]).toEqual([17, 11]);
		expect(glyph.toBitmap()).toEqual(expected);
		expect([glyph.bearingX, glyph.bearingY]).toEqual([-3.25, 7.25]);
	});
}

test("an MSDF atlas with fractional spread packs whole RGB rows", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const ids = [font.glyphId(65), font.glyphId(66)];
	const fontSize = 20;
	const spread = 2.25;
	const atlas = buildMsdfAtlas(font, ids, { fontSize, spread });
	for (const id of ids) {
		const glyph = atlas.glyphs.get(id)!;
		const { width, height, atlasX, atlasY, bearingX, bearingY } = glyph;
		expect([width, height, atlasX, atlasY].every(Number.isInteger)).toBe(true);
		const direct = renderMsdf(getGlyphPath(font, id)!, {
			width,
			height,
			scale: fontSize / font.unitsPerEm,
			offsetX: -bearingX,
			offsetY: bearingY,
			spread,
			flipY: true,
		});
		expect(direct.buffer.some(Boolean)).toBe(true);
		for (let row = 0; row < height; row++) {
			const start = (atlasY + row) * atlas.bitmap.pitch + atlasX * 3;
			expect(atlas.bitmap.buffer.slice(start, start + direct.pitch)).toEqual(
				direct.buffer.slice(row * direct.pitch, (row + 1) * direct.pitch),
			);
		}
	}
});
