import { expect, test } from "bun:test";
import { Font } from "../../src/font/font.ts";
import type { Matrix2D } from "../../src/render/outline-transform.ts";
import { shapedTextToSVG } from "../../src/render/path.ts";

const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
const glyphs = [
	{
		glyphId: font.glyphId(65),
		xOffset: 0,
		yOffset: 0,
		xAdvance: 0,
		yAdvance: 0,
	},
];

function strokeInPixels(svg: string) {
	const width = Number(svg.match(/stroke-width="([^"]+)"/)![1]);
	if (svg.includes('vector-effect="non-scaling-stroke"')) return [width, width];
	const pixels = Number(svg.match(/width="([^"]+)"/)![1]);
	const box = svg
		.match(/viewBox="([^"]+)"/)![1]
		.split(" ")
		.map(Number);
	const transform = svg.match(/transform="matrix\(([^)]+)\)"/);
	const m = transform ? transform[1].split(" ").map(Number) : [1, 0, 0, 1];
	const unit = pixels / box[2];
	return [Math.abs(m[0]) * width * unit, Math.abs(m[3]) * width * unit];
}

for (const matrix of [
	[3, 0, 0, 2, 0, 0],
	[0.5, 0, 0, 0.5, 0, 0],
	[-1.5, 0, 0, 1.75, 2, 4],
] satisfies Matrix2D[]) {
	test(`native SVG keeps a two-pixel stroke with scale ${matrix[0]}, ${matrix[3]}`, () => {
		const options = { fontSize: 32, matrix, stroke: "red", strokeWidth: 2 };
		const baked = shapedTextToSVG(font, glyphs, options);
		const native = shapedTextToSVG(font, glyphs, {
			...options,
			useNativeTransform: true,
		});
		expect(native).toContain('transform="matrix(');
		expect(strokeInPixels(baked)).toEqual([2, 2]);
		expect(strokeInPixels(native)).toEqual([2, 2]);
	});
}
