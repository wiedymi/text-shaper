import { expect, test } from "bun:test";
import { Font } from "../../src/font/font.ts";
import { HeadFlags } from "../../src/font/tables/head.ts";
import { buildMsdfAtlas } from "../../src/raster/msdf.ts";
import {
	rasterizeGlyph,
	rasterizeGlyphWithVariation,
	rasterizeText,
} from "../../src/raster/rasterize.ts";
import {
	getGlyphPath,
	getGlyphPathAtSize,
	getGlyphPathWithVariation,
	renderShapedText,
	renderShapedTextWithVariation,
	shapedTextToSVG,
} from "../../src/render/path.ts";

const font = await Font.fromFile("tests/fixtures/test_glyphs-glyf_colr_1.ttf");
const glyphId = font.glyphId(0xf0c02);
const glyph = { glyphId, xOffset: 0, yOffset: 0, xAdvance: 1000, yAdvance: 0 };

test("a TrueType path starts at its left bearing without changing raw font coordinates", () => {
	expect(font.getGlyphBounds(glyphId)?.xMin).toBe(0);
	expect(font.leftSideBearing(glyphId)).toBe(500);
	expect(getGlyphPath(font, glyphId)?.bounds?.xMin).toBe(500);
	expect(getGlyphPathWithVariation(font, glyphId, [])?.bounds?.xMin).toBe(500);
	expect(font.getGlyphContours(glyphId)?.[0]?.[0]?.x).toBe(0);
});

test("text preserves space before an offset glyph and ink beyond its advance", () => {
	expect(rasterizeGlyph(font, glyphId, 20)?.bearingX).toBe(10);
	const text = rasterizeText(font, "\u{f0c02}", 20)!;
	expect(text.width).toBe(30);
	expect(text.buffer.findIndex(Boolean)).toBe(10);
	expect(text.buffer[29]).toBe(255);
});

test("the MSDF atlas adds its spread outside the glyph bearing", () => {
	const atlas = buildMsdfAtlas(font, [glyphId], { fontSize: 20, spread: 2 });
	expect(atlas.glyphs.get(glyphId)?.bearingX).toBe(8);
});

test("SVG adds horizontal advances to the glyph origin exactly once", () => {
	const svg = shapedTextToSVG(font, [glyph, glyph], { fontSize: 20 });
	expect(svg).toContain('viewBox="100 -200 400 200"');
	expect(svg).toContain('d="M 300 0 ');
});

for (const variable of [false, true]) {
	test(`Canvas positions ${variable ? "variable" : "static"} paths from the left bearing`, () => {
		const moves: number[] = [];
		const ctx = {
			moveTo: (x: number) => moves.push(x),
			beginPath() {},
			lineTo() {},
			closePath() {},
			fill() {},
		} as unknown as CanvasRenderingContext2D;
		const options = { x: 5, fontSize: 20 };
		if (variable)
			renderShapedTextWithVariation(ctx, font, [glyph, glyph], [], options);
		else renderShapedText(ctx, font, [glyph, glyph], options);
		expect(moves).toEqual([15, 35]);
	});
}

const inter = await Font.fromFile("docs/public/fonts/Inter-Variable.ttf");
const a = inter.glyphIdForChar("A");
const acute = inter.glyphIdForChar("Á");
// Model an older font with a nonzero left phantom. Á uses A's metrics.
inter.head.flags &= ~HeadFlags.LeftSidebearingAtX0;
inter.hmtx.hMetrics[a]!.lsb -= 26;
Object.defineProperty(inter, "hvar", { value: null });
const heavy = inter.gvar!.glyphVariationData[a]!.tupleVariationHeaders.find(
	(h) => h.peakTuple?.[0] === 0 && h.peakTuple[1] === 1,
)!;
heavy.deltas[18]!.x = -12;

for (const id of [a, acute]) {
	test(`glyph ${id} rounds its own or inherited phantom independently of the outline`, () => {
		// At 20 ppem, round(52 × 20/32) - round(26 × 20/32) = 33 - 16.
		expect(getGlyphPathAtSize(inter, id, 20)?.bounds?.xMin).toBe(17 / 64);
		expect(getGlyphPath(inter, id)?.bounds?.xMin).toBe(26);
	});

	test(`glyph ${id} moves the origin with its variation phantom`, () => {
		// Varied minimum 46 minus varied origin (26 - 12) = 32.
		const path = getGlyphPathWithVariation(inter, id, [0, 1])!;
		expect(path.bounds?.xMin).toBe(32);
		expect(path.commands[0]).toEqual({ type: "M", x: 32, y: 0 });
		expect(getGlyphPathWithVariation(inter, id, [0, 0])?.bounds?.xMin).toBe(26);
	});

	test(`glyph ${id} keeps its varied left bearing in bitmap output`, () => {
		const result = rasterizeGlyphWithVariation(inter, id, 256, [0, 1])!;
		expect(result.bearingX).toBe(4);
		expect(inter.getGlyphContoursWithVariation(id, [0, 1])![0]![0]!.x).toBe(46);
	});
}

for (const [file, id, left26, right26] of [
	["Inter-Regular.woff2", 207, 0, 155],
	["NotoNaskhArabic[wght].ttf", 285, -1, 129],
] as const) {
	test(`${file} glyph ${id} rounds each component before placing it`, async () => {
		const font = await Font.fromFile(`tests/fixtures/${file}`);
		// FreeType unhinted control box at 9 ppem. For Inter the accent's
		// leftmost point and its offset round to +60 and -60 separately.
		const path = getGlyphPathAtSize(font, id, 9)!;
		expect(path.bounds?.xMin).toBe(left26 / 64);
		expect(path.bounds?.xMax).toBe(right26 / 64);
		const direct = rasterizeGlyph(font, id, 9)!;
		expect(direct.bearingX).toBe(Math.floor(left26 / 64));
		expect(direct.bitmap.width).toBe(Math.ceil(right26 / 64) - direct.bearingX);
	});
}

for (const sized of [false, true]) {
	test(`${sized ? "sized" : "design"} path cache follows edits to inherited bearings`, async () => {
		const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
		const parent = font.glyphIdForChar("Á");
		const base = font.glyphIdForChar("A");
		const read = () =>
			sized
				? getGlyphPathAtSize(font, parent, 64)!
				: getGlyphPath(font, parent)!;
		const first = read();
		expect(read()).toBe(first);
		const scale = sized ? 1 / 32 : 1;
		expect(first.bounds?.xMin).toBe(52 * scale);
		font.hmtx.hMetrics[base]!.lsb += 128;
		const second = read();
		expect(second.bounds?.xMin).toBe(180 * scale);
		expect(read()).toBe(second);
		expect(first.bounds?.xMin).toBe(52 * scale);
	});
}

test("the sized path cache follows edits to the selected height metric", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const id = font.glyphIdForChar("A");
	const height = font.height;
	const em = getGlyphPathAtSize(font, id, height)!;
	const initial = getGlyphPathAtSize(font, id, height, "height")!;
	font.hhea.lineGap += height;
	const updated = getGlyphPathAtSize(font, id, height, "height")!;
	expect(updated.bounds?.yMax).toBe(initial.bounds!.yMax / 2);
	expect(getGlyphPathAtSize(font, id, height)).toBe(em);
});
