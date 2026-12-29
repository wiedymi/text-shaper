import { expect, test } from "bun:test";
import {
	FillRule,
	type GlyphPath,
	rasterizePath,
	setFillWasmEnabled,
} from "../../src/index.ts";
import { correctFillCoverage } from "../../src/raster/fill-coverage.ts";
import {
	ensureFillWasmReady,
	fillWasmStatus,
} from "../../src/raster/fill-wasm/index.ts";

const width = 80;

function box(x0: number, y0: number, x1: number, y1: number) {
	return [x0, y0, x1, y0, x1, y1, x0, y1];
}

function check(
	contours: number[][],
	index: number,
	coverage: number,
	fillRule = FillRule.NonZero,
) {
	const commands: GlyphPath["commands"] = [];
	for (const contour of contours) {
		for (let i = 0; i < contour.length; i += 2) {
			commands.push({
				type: i === 0 ? "M" : "L",
				x: contour[i],
				y: contour[i + 1],
			});
		}
		commands.push({ type: "Z" });
	}
	// Empty moves reach the wide-path threshold without adding edges.
	while (commands.length <= 64) commands.push({ type: "M", x: 0, y: 0 });
	const options = { width, height: 5, scale: 1, flipY: false, fillRule };
	const previous = fillWasmStatus();
	ensureFillWasmReady();
	try {
		// A new command array on each draw rules out a cached correction.
		const draw = () =>
			rasterizePath({ commands: commands.slice(), bounds: null }, options);
		setFillWasmEnabled(false);
		const scalar = draw();
		expect(scalar.buffer[index]).toBe(coverage);
		setFillWasmEnabled(true);
		expect(draw().buffer).toEqual(scalar.buffer);
	} finally {
		setFillWasmEnabled(!previous.forceDisabled);
	}
}

test("distant crossings split coverage sums but canceled edge ends do not", () => {
	const nested = [box(0, -1, 52 / 256, 2), box(1 / 16, -0.5, 5 / 32, 1.5)];
	// Splitting the row at the crossing rounds the first pixel down by one.
	check([...nested, [5, 0, 8, 1, 5.8, 1, 5.8, 0]], 0, 27, FillRule.EvenOdd);
	check([...nested, [5, 0, 5, 0.34]], 0, 28, FillRule.EvenOdd);
});

test("diagonal crossings keep their pixel bounds across the row", () => {
	check(
		[
			[-0.5, 5, -0.5, 1.25, 3.25, 2.5, -0.5, 3.75],
			[2, -1.25, -0.5, 2.5, 2, 3.75],
			[8.5, 3.75, 6, 1.25, 7.25, 1.25, 8.5, 5],
		],
		3 * width,
		90,
	);
});

test("dense corrections cannot overwrite edges needed for later rows", () => {
	check(
		[box(0.125, 0.55, 79.125, 4.45), box(1.25, 0.2, 79.25, 4.8)],
		4 * width + 1,
		182,
	);
});

test("nearly coincident edges at a pixel boundary keep the original gray", () => {
	check([box(0.1, 0, 0.26, 1), box(1, 0, 1 - Number.EPSILON, 1)], 0, 41);
});

test("a distant row split can discard the tip of a thin triangle", () => {
	check(
		[
			box(0.33, 0, 2.7, 1),
			[0.999999, 0, 1.5000000011, 1, 1.5, 1],
			box(8, 0.0000021, 9, 1),
		],
		0,
		172,
	);
});

test("cached coverage retains pixel indices above 24 bits", () => {
	// A callback lets us exercise a large logical mask without allocating it.
	const path: GlyphPath = {
		commands: [
			{ type: "M", x: 0, y: 0 },
			{ type: "L", x: 0.625, y: 0 },
			{ type: "L", x: 0.625, y: 1 },
			{ type: "L", x: 0, y: 1 },
			{ type: "Z" },
			{ type: "M", x: 0.375, y: 0 },
			{ type: "L", x: 0.75, y: 0 },
			{ type: "L", x: 0.75, y: 1 },
			{ type: "L", x: 0.375, y: 1 },
			{ type: "Z" },
		],
		bounds: null,
	};
	for (const rule of [FillRule.NonZero, FillRule.EvenOdd]) {
		const draw = () => {
			const pixels: number[][] = [];
			correctFillCoverage(path, 65537, 257, 1, 1, 3, 256, rule, (x, y, c) =>
				pixels.push([x, y, c]),
			);
			return pixels;
		};
		const first = draw();
		expect(first).toEqual([[3, 256, rule === FillRule.NonZero ? 192 : 128]]);
		expect(draw()).toEqual(first);
	}
});
