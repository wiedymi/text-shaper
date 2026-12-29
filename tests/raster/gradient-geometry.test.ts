import { expect, test } from "bun:test";
import {
	$rasterizeWithGradient,
	BitmapBuilder,
	createGradientBitmap,
	type Gradient,
	type GlyphPath,
	interpolateGradient,
	path,
	rasterizePathWithGradient,
} from "../../src/index.ts";

const first: [number, number, number, number] = [255, 0, 0, 63];
const last: [number, number, number, number] = [0, 0, 255, 191];
const middle: [number, number, number, number] = [128, 0, 128, 127];
const stops = [
	{ offset: 0, color: first },
	{ offset: 1, color: last },
];
const square: GlyphPath = {
	commands: [
		{ type: "M", x: 0, y: 0 },
		{ type: "L", x: 2, y: 0 },
		{ type: "L", x: 2, y: 2 },
		{ type: "L", x: 0, y: 2 },
		{ type: "Z" },
	],
	bounds: null,
};
const options = { width: 2, height: 2, scale: 1, flipY: false };

for (const [name, halfLength] of [
	["tiny", 2 ** -600],
	["large", 2 ** 600],
	["opposite extremes", 2 ** 1023],
] as const) {
	const gradient: Gradient = {
		type: "linear",
		x0: -halfLength,
		y0: 0,
		x1: halfLength,
		y1: 0,
		stops,
	};
	const right = halfLength < 1 ? last : middle;
	const expected = [...middle, ...right, ...middle, ...right];

	test(`sample a linear gradient with ${name} endpoints`, () => {
		expect(interpolateGradient(gradient, 0, 0)).toEqual(middle);
		expect(interpolateGradient(gradient, -halfLength, 0)).toEqual(first);
		expect(interpolateGradient(gradient, halfLength, 0)).toEqual(last);
	});

	test(`rasterize a linear gradient with ${name} endpoints`, () => {
		const result = createGradientBitmap(2, 2, gradient);
		expect([...result.buffer]).toEqual(expected);
	});

	test(`rasterize a transformed path with ${name} linear endpoints`, () => {
		const result = path(square)
			.scale(2)
			.rasterizeWithGradient(gradient, { ...options, scale: 0.5 })
			.toBitmap();
		expect([...result.buffer]).toEqual(expected);
	});
}

for (const [name, halfRadius] of [
	["tiny", 2 ** -600],
	["large", 2 ** 600],
] as const) {
	const gradient: Gradient = {
		type: "radial",
		cx: -halfRadius,
		cy: 0,
		radius: halfRadius * 2,
		stops,
	};
	const other = halfRadius < 1 ? last : middle;
	const expected = [...middle, ...other, ...other, ...other];

	test(`sample a radial gradient with a ${name} radius`, () => {
		expect(interpolateGradient(gradient, 0, 0)).toEqual(middle);
		expect(interpolateGradient(gradient, -halfRadius, 0)).toEqual(first);
		expect(interpolateGradient(gradient, halfRadius, 0)).toEqual(last);
	});

	test(`rasterize a path with a ${name} radial gradient and a reused target`, () => {
		const storage = new Uint8Array(18);
		storage[0] = 37;
		storage[17] = 59;
		const out = storage.subarray(1, 17);
		const result = rasterizePathWithGradient(square, gradient, {
			...options,
			out,
		});
		expect([...result.buffer]).toEqual(expected);
		expect(result.buffer).toBe(out);
		expect([storage[0], storage[17]]).toEqual([37, 59]);
	});

	test(`rasterize a ${name} radial gradient through fluent and pipe APIs`, () => {
		const filled = BitmapBuilder.fromGradient(2, 2, gradient).toBitmap();
		const masked = $rasterizeWithGradient(gradient, options)(square);
		expect([[...filled.buffer], [...masked.buffer]]).toEqual([
			expected,
			expected,
		]);
	});
}
