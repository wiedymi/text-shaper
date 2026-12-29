import { expect, test } from "bun:test";
import {
	type GlyphPath,
	rasterizePath,
	type StrokerOptions,
	strokePath,
} from "../../src/index.ts";

type Point = [number, number];

const points: Point[] = [
	[12, 12],
	[34, 12],
	[30, 24],
	[34, 34],
	[12, 34],
	[18, 24],
];

function raster(vertices: Point[], lineJoin: StrokerOptions["lineJoin"]) {
	const commands = vertices.map<GlyphPath["commands"][number]>(([x, y], i) => ({
		type: i === 0 ? "M" : "L",
		x,
		y,
	}));
	const outline = strokePath(
		{ commands, bounds: null },
		{ width: 18, lineCap: "round", lineJoin },
	);
	return rasterizePath(outline, {
		width: 48,
		height: 48,
		scale: 1,
		flipY: false,
	}).buffer;
}

for (const lineJoin of ["miter", "bevel", "round"] as const) {
	test(`the inner corner of an open ${lineJoin} stroke has single coverage`, () => {
		const mask = raster(points, lineJoin);
		// The two oblique strips meet inside this pixel. Their union
		// covers 68.26% of it, counting the overlap once.
		expect(mask[23 * 48 + 39]).toBe(174);
		expect(mask[22 * 48 + 38]).toBe(255);
		expect(mask[23 * 48 + 40]).toBe(0);
	});

	test(`a straight subdivision preserves the inner open ${lineJoin} corner`, () => {
		const split: Point[] = [
			...points.slice(0, 2),
			[31, 21],
			...points.slice(2),
		];
		// The point lies on the incoming oblique strip 1/4 of its length
		// from the corner. It does not change where the two strips meet.
		for (const vertices of [split, [...split].reverse()]) {
			expect(raster(vertices, lineJoin)[23 * 48 + 39]).toBe(174);
		}
		expect(raster(split, lineJoin)).toEqual(raster(points, lineJoin));
	});
}
