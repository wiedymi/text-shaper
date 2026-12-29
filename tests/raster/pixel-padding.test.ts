import { expect, test } from "bun:test";
import { PathBuilder } from "../../src/fluent/path-builder.ts";
import { rasterizeAuto } from "../../src/fluent/pipe.ts";
import { Font } from "../../src/font/font.ts";
import { buildAtlas } from "../../src/raster/atlas.ts";
import { buildMsdfAtlas } from "../../src/raster/msdf.ts";
import {
	rasterizeGlyph,
	rasterizeGlyphWithVariation,
	rasterizePath,
	rasterizeText,
} from "../../src/raster/rasterize.ts";
import { getGlyphPath } from "../../src/render/path.ts";

const inter = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
const glyphId = inter.glyphId(65);
const path = getGlyphPath(inter, glyphId)!;
const scale = 24 / inter.unitsPerEm;

// The missing last cell list used to loop forever. Isolate that failure.
for (const draw of [
	"rasterizeGlyph(font, id, 24, options)",
	"rasterizeGlyphWithVariation(font, id, 24, [0.5], options)",
]) {
	test(`quarter-pixel padding terminates for ${draw.split("(")[0]}`, () => {
		const result = Bun.spawnSync({
			cmd: [
				process.execPath,
				"-e",
				`import { Font } from "./src/font/font.ts";
				import { rasterizeGlyph, rasterizeGlyphWithVariation } from "./src/raster/rasterize.ts";
				const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
				const id = font.glyphId(65);
				const options = { padding: 0.25 };
				const { bitmap, bearingX, bearingY } = ${draw};
				console.log([bitmap.width, bitmap.rows, bitmap.pitch, bearingX, bearingY,
					bitmap.buffer.some(Boolean)].join(","));`,
			],
			timeout: 1500,
		});
		expect(result.exitCode).toBe(0);
		expect(result.stdout.toString().trim()).toBe("17,19,17,-0.25,18.25,true");
	});
}

test("automatic path and text masks round the extent, keeping the fractional origin", () => {
	const options = { padding: 0.25, scale };
	const expected = rasterizePath(path, {
		width: 17,
		height: 19,
		offsetX: 0.25,
		offsetY: 18.25,
		scale,
	});
	const builder = PathBuilder.fromPath(path).rasterizeAuto(options);
	expect([builder.bearingX, builder.bearingY]).toEqual([-0.25, 18.25]);
	expect(builder.toBitmap()).toEqual(expected);
	expect(rasterizeAuto(options)(path)).toEqual(expected);
	expect(rasterizeText(inter, "A", 24, options)).toEqual(
		rasterizePath(path, {
			width: 18,
			height: 19,
			offsetX: 0.25,
			offsetY: path.bounds!.yMax * scale + 0.25,
			scale,
		}),
	);
});

const contours = [
	[
		{ x: 0, y: 0, onCurve: true },
		{ x: 500, y: 0, onCurve: true },
		{ x: 500, y: 500, onCurve: true },
		{ x: 0, y: 500, onCurve: true },
	],
];
const squareFont = {
	isTrueType: true,
	hasHinting: true,
	unitsPerEm: 1000,
	maxp: {},
	getGlyph: () => ({
		type: "simple",
		contours,
		instructions: new Uint8Array(),
	}),
	getGlyphBounds: () => null,
	getGlyphContoursWithVariation: () => contours,
	advanceWidth: () => 500,
	leftSideBearing: () => 0,
} as unknown as Font;

for (const hinting of [false, true]) {
	for (const variation of [false, true]) {
		test(`half-pixel padding centers the square (hinting ${hinting}, variation ${variation})`, () => {
			const options = { hinting, padding: 0.5 };
			const result = variation
				? rasterizeGlyphWithVariation(squareFont, 1, 4, [0.5], options)!
				: rasterizeGlyph(squareFont, 1, 4, options)!;
			expect([result.bearingX, result.bearingY]).toEqual([-0.5, 2.5]);
			expect(result.bitmap.buffer).toEqual(
				Uint8Array.of(64, 128, 64, 128, 255, 128, 64, 128, 64),
			);
		});
	}
}

for (const build of [buildAtlas, buildMsdfAtlas]) {
	test(`${build.name} rounds a fractional gutter to whole pixels`, () => {
		const ids = [glyphId, inter.glyphId(66)];
		const actual = build(inter, ids, { fontSize: 24, padding: 0.25 });
		const expected = build(inter, ids, { fontSize: 24, padding: 1 });
		expect(actual.glyphs).toEqual(expected.glyphs);
		expect(actual.bitmap).toEqual(expected.bitmap);
	});
}

for (const [build, maxWidth, maxHeight] of [
	[buildAtlas, 29, 18],
	[buildMsdfAtlas, 45, 26],
] as const) {
	test(`${build.name} packs each glyph ID once when space is limited`, () => {
		const b = inter.glyphId(66);
		const options = { fontSize: 24, padding: 0, maxWidth, maxHeight };
		const unique = build(inter, [b, glyphId], options);
		expect(unique.glyphs.size).toBe(2);
		const repeated = build(inter, [b, b, glyphId], options);
		expect([...repeated.glyphs.keys()]).toEqual([b, glyphId]);
		expect(repeated.bitmap).toEqual(unique.bitmap);
	});
}
