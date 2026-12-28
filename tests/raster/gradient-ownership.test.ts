import { expect, test } from "bun:test";
import {
	createGradientBitmap,
	interpolateGradient,
	type LinearGradient,
	rasterizePathWithGradient,
} from "../../src/raster/gradient.ts";
import type { GlyphPath } from "../../src/render/path.ts";

const path: GlyphPath = {
	commands: [
		{ type: "M", x: 0, y: 0 },
		{ type: "L", x: 3, y: 0 },
		{ type: "L", x: 3, y: 1 },
		{ type: "L", x: 0, y: 1 },
		{ type: "Z" },
	],
	bounds: { xMin: 0, yMin: 0, xMax: 3, yMax: 1 },
};
const options = { width: 3, height: 1, scale: 1 };

for (const [label, x, oneStop, zeroLength] of [
	["left endpoint", 0, false, false],
	["right endpoint", 2, false, false],
	["interior sample", 1, false, false],
	["single stop", 1, true, false],
	["zero-length gradient", 1, false, true],
] as const) {
	test(`editing a ${label} color leaves the gradient and later rasters intact`, () => {
		const gradient: LinearGradient = {
			type: "linear",
			x0: 0,
			y0: 0,
			x1: zeroLength ? 0 : 2,
			y1: 0,
			stops: [{ offset: 0, color: [255, 128, 0, 255] }],
		};
		if (!oneStop) gradient.stops.push({ offset: 1, color: [0, 128, 255, 255] });
		const stopsBefore = structuredClone(gradient.stops);
		const expected = createGradientBitmap(3, 1, gradient);

		const sample = interpolateGradient(gradient, x, 0);
		sample[1] = 0;
		sample[3] = 0;

		expect(gradient.stops).toEqual(stopsBefore);
		expect(createGradientBitmap(3, 1, gradient)).toEqual(expected);
		expect(rasterizePathWithGradient(path, gradient, options)).toEqual(expected);
	});
}
