import { expect, test } from "bun:test";
import { HeadFlags } from "../../src/font/tables/head.ts";
import {
	Face,
	Font,
	getGlyphPathAtSize,
	getGlyphPathWithVariation,
	rasterizeGlyph,
	rasterizeGlyphWithVariation,
} from "../../src/index.ts";

const data = await Bun.file(
	new URL("../fixtures/blank-metric-donor.ttf", import.meta.url),
).arrayBuffer();

const weights = [
	[400, 100],
	[900, 0],
	[100, 200],
	[400, 100],
] as const;

for (const [letter, kind] of [
	["A", "direct"],
	["C", "nested"],
] as const) {
	test(`a ${kind} blank component sets the varied outline origin`, () => {
		const font = Font.load(data);
		const face = new Face(font);
		const id = font.glyphIdForChar(letter);
		for (const [wght, x] of weights) {
			face.setVariations({ wght });
			expect(
				getGlyphPathWithVariation(font, id, face.normalizedCoords)?.bounds,
			).toEqual({ xMin: x, xMax: x + 300, yMin: 100, yMax: 400 });
		}
	});

	for (const hinting of [false, true]) {
		test(`a ${kind} blank component sets the varied raster origin (hinting ${hinting})`, () => {
			const font = Font.load(data);
			const face = new Face(font);
			const id = font.glyphIdForChar(letter);
			for (const [wght, x] of weights) {
				face.setVariations({ wght });
				const image = rasterizeGlyphWithVariation(
					font,
					id,
					20,
					face.normalizedCoords,
					{ hinting, hintTarget: "normal" },
				)!;
				expect([image.bearingX, image.bearingY]).toEqual([x / 50, 8]);
				expect([image.bitmap.width, image.bitmap.rows]).toEqual([6, 6]);
				expect(image.bitmap.buffer).toEqual(new Uint8Array(36).fill(255));
			}
		});
	}
}

test("an unflagged blank component leaves the visible component's origin in place", () => {
	const font = Font.load(data);
	const id = font.glyphIdForChar("B");
	for (const hinting of [false, true]) {
		expect(
			rasterizeGlyphWithVariation(font, id, 20, [1], { hinting })?.bearingX,
		).toBe(2);
	}
});

test("the last flagged blank component overrides an earlier visible donor at the default instance", () => {
	const font = Font.load(data);
	font.head.flags &= ~HeadFlags.LeftSidebearingAtX0;
	// Give the visible donor a 50-unit origin while keeping the blank origin at zero.
	const { hMetrics, leftSideBearings } = font.hmtx;
	leftSideBearings[2 - hMetrics.length] = 50;
	for (const [letter, x] of [
		["A", 2],
		["B", 1],
		["C", 2],
	] as const) {
		const id = font.glyphIdForChar(letter);
		expect(getGlyphPathAtSize(font, id, 20)?.bounds?.xMin).toBe(x);
		for (const hinting of [false, true]) {
			expect(rasterizeGlyph(font, id, 20, { hinting })?.bearingX).toBe(x);
		}
	}
});

test("a blank donor supplies the right phantom to composite instructions", () => {
	const font = Font.load(data);
	const id = font.glyphIdForChar("D");
	const image = rasterizeGlyphWithVariation(font, id, 20, [1], {
		hinting: true,
		hintTarget: "normal",
	})!;
	// The horizontal phantom positions are 100 and 700 at maximum weight.
	expect([image.bearingX, image.bitmap.width]).toEqual([0, 12]);
	expect(image.bitmap.buffer).toEqual(new Uint8Array(72).fill(255));
});

const normalHinting = { hinting: true, hintTarget: "normal" } as const;

test("hinted simple rasters follow edits to their left side bearing", () => {
	const font = Font.load(data);
	const render = () => rasterizeGlyph(font, 2, 20, normalHinting)!;
	const first = render();
	expect(first.bearingX).toBe(2);

	font.hmtx.leftSideBearings[1] += 50;
	expect(render()).toEqual({ ...first, bearingX: 3 });
});

test("hinted composites follow direct and nested edits to a blank donor bearing", () => {
	const font = Font.load(data);
	const render = (id: number) => rasterizeGlyph(font, id, 20, normalHinting)!;
	const blank = render(1);
	const direct = render(3);
	const unflagged = render(4);
	const nested = render(6);
	expect([direct.bearingX, nested.bearingX]).toEqual([2, 2]);

	font.hmtx.leftSideBearings[0] += 50;
	expect(render(1)).toEqual(blank);
	expect(render(3)).toEqual({ ...direct, bearingX: 3 });
	expect(render(4)).toEqual(unflagged);
	expect(render(6)).toEqual({ ...nested, bearingX: 3 });
});

test("hinted parent instructions use an edited advance from a nested blank donor", () => {
	const font = Font.load(data);
	const id = font.glyphIdForChar("D");
	const render = () => rasterizeGlyph(font, id, 20, normalHinting)!;

	expect(render().bitmap.width).toBe(8);
	// The single long metric supplies the advance for the blank donor.
	font.hmtx.hMetrics[0]!.advanceWidth += 50;
	const result = render();
	expect([result.bearingX, result.bitmap.width]).toEqual([2, 9]);
	expect(result.bitmap.buffer).toEqual(new Uint8Array(54).fill(255));
});
