import { expect, test } from "bun:test";
import {
	type GlyphPath,
	rasterizePath,
	type StrokerOptions,
	strokePath,
} from "../../src/index.ts";

type Point = [number, number];

const concave: Point[] = [
	[12, 12],
	[34, 12],
	[30, 24],
	[34, 34],
	[12, 34],
	[18, 24],
];
const corner: [Point, ...Point[]] = [
	[12, 12],
	[32, 12],
	[32, 22],
	[22, 22],
	[22, 32],
	[12, 32],
];

function contour(points: Point[], closed = true): GlyphPath["commands"] {
	const commands = points.map<GlyphPath["commands"][number]>(([x, y], i) => ({
		type: i === 0 ? "M" : "L",
		x,
		y,
	}));
	if (closed) commands.push({ type: "Z" });
	return commands;
}

function raster(commands: GlyphPath["commands"], options: StrokerOptions) {
	return rasterizePath(strokePath({ commands, bounds: null }, options), {
		width: 48,
		height: 48,
		scale: 1,
		flipY: false,
	}).buffer;
}

for (const lineJoin of ["miter", "bevel", "round"] as const) {
	test(`closed ${lineJoin} joins keep the stroke when a straight side is subdivided`, () => {
		const options = { width: 18, lineJoin };
		const unsplit = raster(contour(concave), options);
		// (32,18) is the exact midpoint of (34,12) and (30,24).
		const midpoint: Point = [32, 18];
		const split = [...concave.slice(0, 2), midpoint, ...concave.slice(2)];
		// Start on the redundant point to put it across the closing seam.
		const seam = [...split.slice(2), ...split.slice(0, 2)];
		expect(unsplit[23 * 48 + 39]).toBe(174);
		for (const points of [split, seam]) {
			expect(raster(contour(points), options)).toEqual(unsplit);
		}
		expect(raster(contour([...split].reverse()), options)).toEqual(
			raster(contour([...concave].reverse()), options),
		);
	});
}

test("a collinear point on the first edge does not change a closed round stroke", () => {
	const options = { width: 18, lineJoin: "round" } as const;
	const split: Point[] = [corner[0], [12.3125, 12], ...corner.slice(1)];
	expect(raster(contour(split), options)).toEqual(
		raster(contour(corner), options),
	);
});

test("subdividing an open edge keeps both original caps", () => {
	const options = { width: 4, lineCap: "square" } as const;
	const direct: Point[] = [
		[12, 12],
		[32, 12],
	];
	const split: Point[] = [
		[12, 12],
		[18, 12],
		[32, 12],
	];
	expect(raster(contour(split, false), options)).toEqual(
		raster(contour(direct, false), options),
	);
});

test("closed reversals and moves between subpaths keep their ink and gaps", () => {
	const options = { width: 4, lineJoin: "round" } as const;
	const first = contour([
		[12, 12],
		[18, 12],
		[24, 12],
	]);
	const second = contour([
		[30, 12],
		[34, 12],
		[38, 12],
	]);
	const mask = raster([...first, ...second], options);
	const row = 12 * 48;
	expect(mask[row + 24]).toBe(255);
	expect(mask[row + 25]).toBeGreaterThan(0);
	expect([...mask.subarray(row + 26, row + 28)]).toEqual([0, 0]);
	expect(mask[row + 28]).toBeGreaterThan(0);
	expect(mask[row + 29]).toBe(255);
});
