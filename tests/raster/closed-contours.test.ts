import { expect, test } from "bun:test";
import { strokeAsymmetric } from "../../src/raster/asymmetric-stroke.ts";
import { LcdMode, rasterizeLcd } from "../../src/raster/lcd-filter.ts";
import { rasterizePath } from "../../src/raster/rasterize.ts";
import { strokePath } from "../../src/raster/stroker.ts";
import { emboldenPath } from "../../src/raster/synth.ts";
import { type GlyphPath, OutlineFlags } from "../../src/render/path.ts";

const start = { type: "M", x: 4, y: 4 } as const;
const first: GlyphPath = {
	commands: [
		start,
		{ type: "L", x: 12, y: 4 },
		{ type: "L", x: 12, y: 12 },
		{ type: "L", x: 4, y: 12 },
		{ type: "Z" },
	],
	bounds: { xMin: 4, yMin: 4, xMax: 12, yMax: 12 },
};
const second: GlyphPath = {
	commands: [
		start,
		{ type: "L", x: 1, y: 4 },
		{ type: "L", x: 1, y: 1 },
		{ type: "L", x: 4, y: 1 },
		{ type: "Z" },
	],
	bounds: null,
};
const explicit: GlyphPath = {
	commands: [...first.commands, ...second.commands],
	bounds: null,
};
const implicit: GlyphPath = {
	commands: [...first.commands, ...second.commands.slice(1)],
	bounds: null,
};
const options = { width: 16, height: 16, scale: 1, flipY: false };

for (const rasterizer of ["freetype", "libass"] as const) {
	test(`${rasterizer} restarts at the current point after close`, () => {
		const draw = (path: GlyphPath) =>
			rasterizePath(path, { ...options, rasterizer }).buffer;
		const reference = draw(explicit);
		expect(reference[2 * 16 + 2]).toBeGreaterThan(250);
		expect(reference[2 * 16 + 12]).toBeLessThan(5);
		expect(draw(implicit)).toEqual(reference);
	});
}

test("the stroker resumes at the contour origin after close", () => {
	const draw = (path: GlyphPath) => strokePath(path, { width: 1 }).commands;
	expect(draw(implicit)).toEqual(draw(explicit));
});

test("asymmetric stroke resumes at the contour origin after close", () => {
	const draw = (path: GlyphPath) =>
		strokeAsymmetric(path, { xBorder: 1, yBorder: 2 }).outer.commands;
	expect(draw(implicit)).toEqual(draw(explicit));
});

for (const mode of [LcdMode.RGB, LcdMode.BGR, LcdMode.RGB_V, LcdMode.BGR_V]) {
	test(`${LcdMode[mode]} respects even-odd fill`, () => {
		const twice = {
			...first,
			commands: [...first.commands, ...first.commands],
			flags: OutlineFlags.EvenOddFill,
		};
		const bitmap = rasterizeLcd(twice, 16, 16, 1, 0, 16, mode);
		expect(bitmap.buffer.some(Boolean)).toBe(false);
	});
}

test("an emboldened cubic loop survives coincident endpoints", () => {
	const loop: GlyphPath = {
		commands: [
			{ type: "M", x: 2, y: 2 },
			{ type: "C", x1: 2, y1: 20, x2: 20, y2: 2, x: 2, y: 2 },
			{ type: "Z" },
		],
		bounds: null,
	};
	const ink = (path: GlyphPath) =>
		rasterizePath(path, options).buffer.reduce((sum, byte) => sum + byte, 0);
	expect(ink(loop)).toBeGreaterThan(0);
	expect(ink(emboldenPath(loop, 1))).toBeGreaterThan(ink(loop));
});

test("thinning ignores a repeated closing point", () => {
	const repeated: GlyphPath = {
		...first,
		commands: [
			...first.commands.slice(0, -1),
			{ type: "L", x: 4, y: 4 },
			{ type: "Z" },
		],
	};
	expect(emboldenPath(repeated, -1).bounds).toEqual(
		emboldenPath(first, -1).bounds,
	);
});

test("thinning a ring expands its hole and contracts its exterior", () => {
	const ring: GlyphPath = {
		...first,
		commands: [
			...first.commands,
			{ type: "M", x: 7, y: 7 },
			{ type: "L", x: 7, y: 9 },
			{ type: "L", x: 9, y: 9 },
			{ type: "L", x: 9, y: 7 },
			{ type: "Z" },
		],
	};
	const thinned = rasterizePath(emboldenPath(ring, -1), options).buffer;
	expect(thinned[8 * 16 + 4]).toBe(0);
	expect(thinned[8 * 16 + 5]).toBe(255);
	expect(thinned[8 * 16 + 6]).toBe(0);
});
