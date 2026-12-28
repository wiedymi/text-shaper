import { expect, test } from "bun:test";
import { PathBuilder } from "../../src/fluent/path-builder.ts";
import { rasterize } from "../../src/fluent/pipe.ts";
import { computeControlBox } from "../../src/render/outline-transform.ts";
import { type GlyphPath, OutlineFlags } from "../../src/render/path.ts";
import {
	strokeAsymmetric,
	strokeAsymmetricCombined,
} from "../../src/raster/asymmetric-stroke.ts";
import { rasterizePath } from "../../src/raster/rasterize.ts";
import { strokePath } from "../../src/raster/stroker.ts";
import { FillRule } from "../../src/raster/types.ts";

const rect: GlyphPath = {
	commands: [
		{ type: "M", x: 5, y: 5 },
		{ type: "L", x: 15, y: 5 },
		{ type: "L", x: 15, y: 15 },
		{ type: "L", x: 5, y: 15 },
		{ type: "Z" },
	],
	bounds: { xMin: 5, yMin: 5, xMax: 15, yMax: 15 },
};
const reversed: GlyphPath = {
	...rect,
	commands: [
		rect.commands[0],
		...rect.commands.slice(1, 4).reverse(),
		rect.commands[4],
	],
};
const opts = { width: 20, height: 20, scale: 1, flipY: false };
const raster = (path: GlyphPath) => rasterizePath(path, opts).buffer;

test("a closed stroke leaves the interior clear under nonzero filling", () => {
	const mask = raster(strokePath(rect, { width: 4 }));
	expect(mask[210]).toBe(0);
	expect(mask.filter(Boolean)).toHaveLength(14 * 14 - 6 * 6);
	expect(raster(strokePath(reversed, { width: 4 }))).toEqual(mask);
});

test("asymmetric miter joins meet at the offset edge intersections", () => {
	const { outer, inner } = strokeAsymmetric(rect, {
		xBorder: 2,
		yBorder: 1,
		lineJoin: "miter",
	});
	expect(computeControlBox(outer)).toEqual({
		xMin: 3,
		xMax: 17,
		yMin: 4,
		yMax: 16,
	});
	expect(computeControlBox(inner)).toEqual({
		xMin: 7,
		xMax: 13,
		yMin: 6,
		yMax: 14,
	});
});

for (const lineJoin of ["round", "bevel", "miter"] as const) {
	test(`reversing the winding keeps ${lineJoin} joins on the same side`, () => {
		const options = { xBorder: 2, yBorder: 1, lineJoin };
		const forward = raster(strokeAsymmetricCombined(rect, options));
		const backward = raster(strokeAsymmetricCombined(reversed, options));
		for (let i = 0; i < forward.length; i++)
			expect(Math.abs(forward[i] - backward[i])).toBeLessThanOrEqual(1);
	});
}

test("a zero Y border only expands the horizontal edges", () => {
	const { outer } = strokeAsymmetric(rect, {
		xBorder: 2,
		yBorder: 0,
		lineJoin: "miter",
	});
	expect(raster(outer).filter(Boolean)).toHaveLength(14 * 10);
});

test("an open right-angle miter extends perpendicular to the bisector of the directions", () => {
	const angle = { ...rect, commands: rect.commands.slice(0, 3) };
	const outline = strokePath(angle, { width: 4, lineJoin: "miter" });
	expect(outline.commands).toContainEqual({ type: "L", x: 17, y: 3 });
});

const doubled = {
	...rect,
	flags: OutlineFlags.EvenOddFill,
	commands: [...rect.commands, ...rect.commands],
};
test("path flags determine the default fill and an explicit rule overrides them", () => {
	expect(raster(doubled)[210]).toBe(0);
	expect(
		rasterizePath(doubled, { ...opts, fillRule: FillRule.NonZero }).buffer[210],
	).toBe(255);
});

test("fluent APIs preserve the path's fill rule", () => {
	expect(PathBuilder.fromPath(doubled).rasterize(opts).toGray()[210]).toBe(0);
	expect(rasterize(opts)(doubled).buffer[210]).toBe(0);
});

test("the rasterize pipe passes through the caller's output buffer", () => {
	const out = new Uint8Array(20 * 20);
	expect(rasterize({ ...opts, out })(rect).buffer).toBe(out);
});

test("stroke bounds include projecting miter tips", () => {
	const triangle: GlyphPath = {
		bounds: { xMin: 0, yMin: 0, xMax: 10, yMax: 10 },
		commands: [
			{ type: "M", x: 0, y: 0 },
			{ type: "L", x: 5, y: 10 },
			{ type: "L", x: 10, y: 0 },
			{ type: "Z" },
		],
	};
	const asymmetric = strokeAsymmetric(triangle, {
		xBorder: 1,
		yBorder: 1,
		lineJoin: "miter",
	});
	for (const outline of [
		strokePath(triangle, { width: 2 }),
		asymmetric.outer,
	]) {
		const bounds = computeControlBox(outline);
		expect(outline.bounds!.yMax).toBeGreaterThanOrEqual(bounds.yMax);
		expect(outline.bounds!.xMin).toBeLessThanOrEqual(bounds.xMin);
	}
});

test("combined bounds include a hole's projecting miter", () => {
	const path: GlyphPath = {
		bounds: null,
		commands: [
			{ type: "M", x: 0, y: 0 },
			{ type: "L", x: 30, y: 0 },
			{ type: "L", x: 30, y: 30 },
			{ type: "L", x: 0, y: 30 },
			{ type: "Z" },
			{ type: "M", x: 5, y: 7 },
			{ type: "L", x: 5, y: 23 },
			{ type: "L", x: 29, y: 15 },
			{ type: "Z" },
		],
	};
	const ring = strokeAsymmetricCombined(path, {
		xBorder: 2,
		yBorder: 2,
		lineJoin: "miter",
	});
	expect(ring.bounds).toEqual(computeControlBox(ring));
	const mask = PathBuilder.fromPath(ring).rasterizeAuto({ padding: 0 });
	expect(mask.width).toBe(38);
	expect(mask.toGray().some((pixel, i) => i % 38 >= 34 && pixel > 0)).toBe(
		true,
	);
});

for (const [xBorder, yBorder] of [
	[2, 0],
	[0, 2],
]) {
	test(`a one-axis border (${xBorder}, ${yBorder}) offsets both sides of a diamond`, () => {
		const corners = [
			[5, 10],
			[10, 15],
			[15, 10],
			[10, 5],
		];
		const area = (path: GlyphPath) =>
			raster(path).reduce((sum, pixel) => sum + pixel, 0) / 255;
		for (const points of [corners, corners.toReversed()]) {
			const diamond: GlyphPath = {
				commands: [
					...points.map(([x, y], i) => ({
						type: i ? ("L" as const) : ("M" as const),
						x,
						y,
					})),
					{ type: "Z" },
				],
				bounds: null,
			};
			const options = { xBorder, yBorder };
			const { outer, inner } = strokeAsymmetric(diamond, options);
			// Add a 4×10 strip to the outer diamond. The inner diamond
			// has two 6 px diagonals. Allow for antialiased edge rounding.
			expect(area(outer)).toBeCloseTo(50 + 4 * 10, 0);
			expect(area(inner)).toBeCloseTo((6 * 6) / 2, 0);
			expect(area(strokeAsymmetricCombined(diamond, options))).toBeCloseTo(
				72,
				0,
			);
		}
	});
}
