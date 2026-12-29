import { expect, test } from "bun:test";
import { Font } from "../../src/font/font.ts";
import {
	glyphToSVG,
	shapedTextToSVG,
	shapedTextToSVGWithVariation,
} from "../../src/render/path.ts";

function frame(svg: string): number[] {
	return svg
		.match(
			/width="([^"]+)" height="([^"]+)" viewBox="([^ ]+) ([^ ]+) ([^ ]+) ([^"]+)"/,
		)!
		.slice(1)
		.map(Number);
}

const inter = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
const adobe = await Font.fromFile("tests/fixtures/AdobeVFPrototype.otf");
const glyph = {
	glyphId: inter.glyphId(101),
	xOffset: 0,
	yOffset: 0,
	xAdvance: 0,
	yAdvance: 0,
};

test("the SVG glyph viewport uses the integer extent of Inter e", () => {
	// The glyph's serialized horizontal edges, 16 and 166, span 15 px.
	expect(frame(glyphToSVG(inter, glyph.glyphId, { fontSize: 31 })!)).toEqual([
		15, 18, 16, -171, 150, 180,
	]);
});

test("variable SVG uses the integer extent of Adobe VF Prototype p", () => {
	const svg = shapedTextToSVGWithVariation(
		adobe,
		[{ ...glyph, glyphId: adobe.glyphId(112) }],
		[0],
		{ fontSize: 30 },
	);
	expect(frame(svg)).toEqual([15, 22, 11, -146, 150, 220]);
});

test("the native affine viewport scales the integer outline grid", () => {
	const svg = shapedTextToSVG(inter, [glyph], {
		fontSize: 31,
		matrix: [2, 0, 0, 2, 1, 2],
		useNativeTransform: true,
	});
	expect(svg).toContain('transform="matrix(2 0 0 2 10 20)"');
	expect(frame(svg)).toEqual([30, 35, 42, -322, 300, 350]);
});

const corners = [
	{ x: 1, y: -1, onCurve: true },
	{ x: 27, y: -1, onCurve: true },
	{ x: 27, y: -27, onCurve: true },
	{ x: 1, y: -27, onCurve: true },
];
const square = {
	unitsPerEm: 100,
	getGlyphContoursAndBounds: () => ({
		contours: [corners],
		bounds: { xMin: 1, yMin: -27, xMax: 27, yMax: -1 },
	}),
} as unknown as Font;

test("fractional native translation preserves an exact pixel span", () => {
	const svg = shapedTextToSVG(square, [{ ...glyph, xOffset: 24 }], {
		fontSize: 10,
		matrix: [5, 0, 0, 5, 0.135, 0],
		useNativeTransform: true,
	});
	expect(frame(svg)).toEqual([13, 13, 126.35, 5, 130, 130]);
});

for (const lineJoin of ["miter", "round", "bevel"] as const) {
	test(`a ${lineJoin} stroke whose edges span 3 px uses a 3 px viewport`, () => {
		const svg = shapedTextToSVG(square, [glyph], {
			fontSize: 10,
			stroke: "black",
			strokeWidth: 0.4,
			lineJoin,
		});
		expect(frame(svg)).toEqual([3, 3, -1, -1, 30, 30]);
	});
}

test("an SVG stroke with a true fractional-pixel excess rounds up", () => {
	const svg = shapedTextToSVG(square, [glyph], {
		fontSize: 10,
		stroke: "black",
		strokeWidth: 0.4 + 2 ** -20,
	});
	expect(frame(svg).slice(0, 2)).toEqual([4, 4]);
});
