import { expect, test } from "bun:test";
import {
	FillRule,
	type GlyphPath,
	type PathCommand,
	PixelMode,
	path,
	rasterizePath,
	strokePath,
} from "../../src/index.ts";

function returnPath(closed = false, reverse = false, seam = 0): GlyphPath {
	const points: [number, number][] = [
		[0, 0],
		[10, 0],
		[-2, 9],
		[-2, 16],
		[16, 16],
		[16, -1.5],
		[12.5, -1.5],
	];
	if (closed) points.push([12.5, -8], [0, -8]);
	if (reverse) points.reverse();
	const commands = [
		...points.slice(seam),
		...points.slice(0, seam),
	].map<PathCommand>(([x, y], i) => ({ type: i ? "L" : "M", x, y }));
	if (closed) commands.push({ type: "Z" });
	return { commands, bounds: null };
}

const onePixel = { width: 1, height: 1, scale: 1, flipY: false };
const buttPixel = { offsetX: -11.75, offsetY: 1.625 };
const squarePixel = { offsetX: -10.75, offsetY: 1.625 };
const roundPixel = { offsetX: -11.75, offsetY: 0.625 };
const monoPixel = { offsetX: -11.65625, offsetY: 1.625 };

for (const rasterizer of ["freetype", "libass"] as const) {
	test(`${rasterizer} covers a distant miter and return once`, () => {
		for (const reverse of [false, true]) {
			for (const [lineCap, sample, expected] of [
				["butt", buttPixel, 135],
				["square", squarePixel, 135],
				["round", roundPixel, 64],
			] as const) {
				const outline = strokePath(returnPath(false, reverse), {
					width: 2,
					lineCap,
				});
				// With butt and square caps, the return covers 1/4. The miter
				// covers 3/8 of the remaining 3/4, for a total of 17/32.
				const draw = { ...onePixel, ...sample, rasterizer };
				expect(rasterizePath(outline, draw).buffer[0]).toBe(expected);
				const unmarked = { commands: outline.commands, bounds: outline.bounds };
				const evenOdd = { ...draw, fillRule: FillRule.EvenOdd };
				expect(rasterizePath(outline, evenOdd).buffer).toEqual(
					rasterizePath(unmarked, evenOdd).buffer,
				);
			}
		}
	});

	test(`${rasterizer} preserves closed miter coverage across the seam`, () => {
		for (const reverse of [false, true]) {
			for (const seam of [0, 1, 6]) {
				const outline = strokePath(returnPath(true, reverse, seam), {
					width: 2,
				});
				expect(
					rasterizePath(outline, { ...onePixel, ...squarePixel, rasterizer })
						.buffer[0],
				).toBe(135);
			}
		}
	});
}

for (const [pixelMode, expected] of [
	[PixelMode.Mono, [0]],
	[PixelMode.RGBA, [0, 0, 0, 135]],
	[PixelMode.LCD, [135, 135, 135]],
	[PixelMode.LCD_V, [135, 135, 135]],
] as const) {
	test(`${PixelMode[pixelMode]} keeps miter coverage after translation and Y reflection`, () => {
		const sample = pixelMode === PixelMode.Mono ? monoPixel : buttPixel;
		const outline = path(strokePath(returnPath(), { width: 2 }))
			.translate(2, -3)
			.toPath();
		const guarded = new Uint8Array(expected.length + 2).fill(97);
		const out = guarded.subarray(1, -1);
		out.fill(0);
		const bitmap = rasterizePath(outline, {
			...onePixel,
			offsetX: sample.offsetX - 2,
			offsetY: -sample.offsetY - 2,
			flipY: true,
			pixelMode,
			out,
		});
		// At the Mono sample the union covers 121/256 of the pixel.
		expect(Array.from(bitmap.buffer)).toEqual(Array.from(expected));
		expect(bitmap.buffer).toBe(out);
		expect([guarded[0], guarded.at(-1)]).toEqual([97, 97]);
	});
}

test("a bevel or miter limit leaves the distant strip by itself", () => {
	for (const [lineJoin, miterLimit] of [
		["bevel", 4],
		["round", 4],
		["miter", 3],
	] as const) {
		const outline = strokePath(returnPath(), {
			width: 2,
			lineJoin,
			miterLimit,
		});
		expect(outline.flags ?? 0).toBe(0);
		expect(
			rasterizePath(outline, { ...onePixel, ...buttPixel }).buffer[0],
		).toBe(64);
	}
});

test("a distant strip that misses the miter keeps the ordinary stroke", () => {
	const source = returnPath();
	source.commands[source.commands.length - 1] = { type: "L", x: 13.5, y: -1.5 };
	const outline = strokePath(source, { width: 2 });
	expect(outline.flags ?? 0).toBe(0);
});
