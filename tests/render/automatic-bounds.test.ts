import { expect, test } from "bun:test";
import { PathBuilder } from "../../src/fluent/path-builder.ts";
import { rasterizeAuto } from "../../src/fluent/pipe.ts";
import type { Gradient } from "../../src/raster/gradient.ts";
import {
	getContourBounds,
	getPathBounds,
} from "../../src/raster/outline-decompose.ts";
import { condensePath } from "../../src/raster/synth.ts";
import { FillRule } from "../../src/raster/types.ts";
import {
	combinePaths,
	computeControlBox,
	computeTightBounds,
	scale2D,
	transformOutline2D,
} from "../../src/render/outline-transform.ts";
import type { GlyphPath } from "../../src/render/path.ts";

const rect: GlyphPath = {
	commands: [
		{ type: "M", x: 2, y: 3 },
		{ type: "L", x: 10, y: 3 },
		{ type: "L", x: 10, y: 12 },
		{ type: "L", x: 2, y: 12 },
		{ type: "Z" },
	],
	bounds: { xMin: 2, yMin: 3, xMax: 10, yMax: 12 },
};
const withoutBounds: GlyphPath = { ...rect, bounds: null };
const triangle: GlyphPath = {
	commands: [
		{ type: "M", x: 0, y: 0 },
		{ type: "L", x: 16, y: 0 },
		{ type: "L", x: 16, y: 16 },
		{ type: "Z" },
	],
	bounds: { xMin: 0, yMin: 0, xMax: 16, yMax: 16 },
};
const emptyContour: GlyphPath = {
	commands: [{ type: "M", x: -32, y: 24 }, { type: "Z" }],
	bounds: null,
};
const mixed: GlyphPath = {
	commands: [...emptyContour.commands, ...triangle.commands],
	bounds: null,
};

test("explicit raster padding matches automatic padding and bearings", () => {
	const path = PathBuilder.fromPath(rect).translate(-2, -3);
	const options = { width: 8, height: 9, flipY: false, padding: 2 };
	const padded = path.rasterize(options);
	expect([padded.width, padded.height]).toEqual([12, 13]);
	expect(padded.toRasterizedGlyph()).toEqual(
		path.rasterizeAuto(options).toRasterizedGlyph(),
	);
});

test("explicit gradient padding preserves clipping and color positions", () => {
	const gradient: Gradient = {
		type: "linear",
		x0: 0,
		y0: 0,
		x1: 4,
		y1: 0,
		stops: [
			{ offset: 0, color: [255, 0, 0, 255] },
			{ offset: 1, color: [0, 0, 255, 255] },
		],
	};
	const path = PathBuilder.fromPath(rect);
	const options = { width: 4, height: 5, offsetX: -4, offsetY: 10 };
	const clipped = path.rasterizeWithGradient(gradient, options);
	const padded = path.rasterizeWithGradient(gradient, {
		...options,
		padding: 1,
	});
	expect([padded.width, padded.height]).toEqual([6, 7]);
	expect(padded.toRasterizedGlyph()).toEqual(
		clipped.pad(1).toRasterizedGlyph(),
	);
});

for (const method of ["rasterizeAuto", "toSdfAuto", "toMsdfAuto"] as const) {
	test(`${method} derives omitted bounds for a drawable path`, () => {
		const expected = PathBuilder.fromPath(rect)[method]();
		expect(expected.toGray().some(Boolean)).toBe(true);
		const actual = PathBuilder.fromPath(withoutBounds)[method]();
		expect(actual.width).toBe(expected.width);
		expect(actual.toRasterizedGlyph()).toEqual(expected.toRasterizedGlyph());
	});

	test(`${method} accepts a negative uniform scale`, () => {
		const expected = PathBuilder.fromPath(rect).scale(-1)[method]();
		const actual = PathBuilder.fromPath(rect)[method]({ scale: -1 });
		expect(actual.width).toBe(expected.width);
		expect(actual.toRasterizedGlyph()).toEqual(expected.toRasterizedGlyph());
	});
}

test("automatic bounds for a projected path with no box omit empty contours", () => {
	const project = (path: GlyphPath) =>
		PathBuilder.fromPath(path).perspective([
			[1, 0, 0],
			[0, 1, 0],
			[1 / 64, 0, 1],
		]);
	const options = { scale: 0.25, flipY: false, padding: 0 };
	const expected = project(triangle).rasterizeAuto(options);
	const explicit = project({ ...mixed, bounds: triangle.bounds });
	const path = project(mixed);
	const projected = path.toPath();
	const controlBox = { xMin: -64, yMin: 0, xMax: 12.8, yMax: 48 };

	expect([expected.width, expected.height]).toEqual([4, 4]);
	expect(expected.toGray().some(Boolean)).toBe(true);
	expect(projected.bounds).toBeNull();
	expect(projected.commands).toEqual(explicit.toPath().commands);
	expect(computeControlBox(projected)).toEqual(controlBox);
	expect(computeTightBounds(projected)).toEqual(controlBox);
	expect(explicit.rasterizeAuto(options).toRasterizedGlyph()).toEqual(
		expected.toRasterizedGlyph(),
	);
	expect(path.rasterizeAuto(options).toRasterizedGlyph()).toEqual(
		expected.toRasterizedGlyph(),
	);
});

test("grid-rounded path bounds omit empty contours", () => {
	const expected = { minX: 0, minY: 0, maxX: 4, maxY: 4 };
	expect(getPathBounds(triangle, 0.25, false, true)).toEqual(expected);
	expect(getPathBounds(mixed, 0.25, false, true)).toEqual(expected);
	expect(getPathBounds(emptyContour, 0.25, false, true)).toBeNull();
});

test("the raster pipe derives missing bounds without mutating the path", () => {
	const draw = rasterizeAuto();
	expect(draw(withoutBounds)).toEqual(draw(rect));
	expect(withoutBounds.bounds).toBeNull();
});

test("the auto raster pipe keeps the requested Y direction and origin", () => {
	const triangle = { ...rect, commands: rect.commands.slice(0, 3) };
	const options = { padding: 0, flipY: false };
	const bitmap = rasterizeAuto(options)(triangle);
	expect(bitmap.buffer[0]).toBeGreaterThan(0);
	expect(bitmap.buffer[8 * bitmap.pitch]).toBe(0);
	expect(bitmap).toEqual(
		PathBuilder.fromPath(triangle).rasterizeAuto(options).toBitmap(),
	);
});

test("the auto raster pipe honors an explicit even-odd fill rule", () => {
	const doubled = combinePaths([rect, rect]);
	const options = { padding: 0, fillRule: FillRule.EvenOdd };
	expect(rasterizeAuto()(doubled).buffer.some(Boolean)).toBe(true);
	expect(rasterizeAuto(options)(doubled).buffer.some(Boolean)).toBe(false);
});

test("combining paths includes ink outside the known bounds", () => {
	const negative = transformOutline2D(withoutBounds, scale2D(-1, -1));
	expect(combinePaths([rect, negative]).bounds).toEqual({
		xMin: -10,
		xMax: 10,
		yMin: -12,
		yMax: 12,
	});
});

test("negative horizontal scaling orders the resulting bounds", () => {
	expect(condensePath(rect, -1).bounds).toEqual({
		xMin: -10,
		xMax: -2,
		yMin: 3,
		yMax: 12,
	});
});

for (const flip of [false, true]) {
	test(`negative contour and path scales match pre-scaled geometry, flip = ${flip}`, () => {
		const contour = [
			{ x: 2, y: 3, onCurve: true },
			{ x: 10, y: 12, onCurve: true },
		];
		const scaled = transformOutline2D(rect, scale2D(-0.75, -0.75));
		const expected = getPathBounds(scaled, 1, flip);
		expect(getContourBounds([contour], -0.75, flip)).toEqual(expected);
		expect(getPathBounds(rect, -0.75, flip)).toEqual(expected);
	});
}
