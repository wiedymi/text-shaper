import { expect, test } from "bun:test";
import {
	$obliquePath,
	$rasterizeAuto,
	type GlyphPath,
	obliquePath,
	PathBuilder,
	rasterizePath,
} from "../../src/index.ts";

const square: GlyphPath = {
	commands: [
		{ type: "M", x: 3, y: 4 },
		{ type: "L", x: 11, y: 4 },
		{ type: "L", x: 11, y: 12 },
		{ type: "L", x: 3, y: 12 },
		{ type: "Z" },
	],
	bounds: { xMin: 3, yMin: 4, xMax: 11, yMax: 12 },
	flags: 1, // Even-odd outline fill.
};
const empty: GlyphPath = {
	commands: [
		{ type: "M", x: -20, y: 24 },
		{ type: "Z" },
		{ type: "M", x: 32, y: -12 },
	],
	bounds: null,
};
const mixed: GlyphPath = {
	...square,
	commands: [
		...empty.commands.slice(0, 2),
		...square.commands,
		empty.commands[2]!,
	],
};
const options = { padding: 0, flipY: false, spread: 2 };
const slant = 0.5;
const squareBounds = { xMin: 5, yMin: 4, xMax: 17, yMax: 12 };

test("oblique bounds ignore isolated moves and keep the original commands", () => {
	const result = obliquePath(mixed, slant);

	expect(result.commands).toEqual([
		{ type: "M", x: -8, y: 24 },
		{ type: "Z" },
		...obliquePath(square, slant).commands,
		{ type: "M", x: 26, y: -12 },
	]);
	expect(result.flags).toBe(square.flags);
	expect(result.bounds).toEqual(squareBounds);
	expect(mixed.bounds).toEqual(square.bounds);
});

for (const [method, width, height, bearingX, bearingY] of [
	["rasterizeAuto", 12, 8, 5, -4],
	["toSdfAuto", 16, 12, 3, -2],
	["toMsdfAuto", 16, 12, 3, -2],
] as const) {
	test(`${method} sizes an oblique path from its drawable segments`, () => {
		const ordinary = PathBuilder.fromPath(square).oblique(slant);
		const expected = ordinary[method](options).toRasterizedGlyph();
		expect(expected.bitmap.width).toBe(width);
		expect(expected.bitmap.rows).toBe(height);
		expect([expected.bearingX, expected.bearingY]).toEqual([
			bearingX,
			bearingY,
		]);
		expect(expected.bitmap.buffer.some(Boolean)).toBe(true);

		const builder = PathBuilder.fromPath(mixed).oblique(slant);
		const actual = builder[method](options).toRasterizedGlyph();
		expect([actual.bitmap.width, actual.bitmap.rows]).toEqual([width, height]);
		expect(actual).toEqual(expected);
	});

	test(`${method} keeps an oblique path with no segments blank`, () => {
		const blank = PathBuilder.fromPath({ commands: [], bounds: null });
		const expected = blank[method](options).toRasterizedGlyph();
		const builder = PathBuilder.fromPath(empty).oblique(slant);
		expect(expected.bitmap.buffer).toEqual(
			new Uint8Array(expected.bitmap.buffer.length),
		);
		const actual = builder[method](options).toRasterizedGlyph();
		expect([actual.bitmap.width, actual.bitmap.rows]).toEqual([1, 1]);
		expect(actual).toEqual(expected);
		expect(builder.toPath().bounds).toBeNull();
	});
}

test("the oblique pipe does not replace drawable bounds with empty moves", () => {
	const rasterize = $rasterizeAuto(options);
	const actual = rasterize($obliquePath(slant)(mixed));
	expect([actual.width, actual.rows]).toEqual([12, 8]);
	expect(actual).toEqual(rasterize($obliquePath(slant)(square)));
});

test("the bounds include a move when a segment follows its close", () => {
	const path: GlyphPath = {
		commands: [
			{ type: "M", x: -10, y: 8 },
			{ type: "Z" },
			{ type: "L", x: 2, y: 4 },
			{ type: "L", x: 2, y: 12 },
			{ type: "Z" },
		],
		bounds: null,
	};
	const slanted = obliquePath(path, slant);
	expect(slanted.bounds).toEqual({ xMin: -6, yMin: 4, xMax: 8, yMax: 12 });
	const bitmap = rasterizePath(slanted, {
		width: 14,
		height: 8,
		scale: 1,
		offsetX: 6,
		offsetY: -4,
		flipY: false,
	});
	expect(bitmap.buffer[4 * bitmap.pitch + 1]).toBeGreaterThan(0);
});

test("the oblique SVG keeps isolated moves and its drawable frame", () => {
	const svg = PathBuilder.fromPath(mixed).oblique(slant).toSVGElement();
	expect(svg).toContain('width="12" height="8"');
	expect(svg).toContain('fill-rule="evenodd"');
	expect(svg).toContain("M -80 -240 Z");
	expect(svg).toContain("M 260 120");
});
