import { expect, test } from "bun:test";
import {
	FillRule,
	PixelMode,
	path,
	rasterizePath,
	strokePath,
} from "../../src/index.ts";
import type { GlyphPath } from "../../src/render/path.ts";

function shortReturn(endY: number, reverse: boolean): GlyphPath {
	const points = [
		{ x: 5, y: 10 },
		{ x: 17, y: 10 },
		{ x: 14, y: endY },
	];
	if (reverse) points.reverse();
	return {
		commands: points.map((point, i) => ({ ...point, type: i ? "L" : "M" })),
		bounds: { xMin: 5, yMin: 10, xMax: 17, yMax: endY },
	};
}

const sample = {
	width: 1,
	height: 1,
	scale: 1,
	offsetX: 0.25 - 16,
	offsetY: 0.625 - 8,
	flipY: false,
};

test.each([
	[PixelMode.Mono, [0]],
	[PixelMode.Gray, [96]],
	[PixelMode.RGBA, [0, 0, 0, 96]],
	[PixelMode.LCD, [96, 96, 96]],
	[PixelMode.LCD_V, [96, 96, 96]],
] as const)("a short returning side covers its shared edge once in mode %s", (pixelMode, expected) => {
	for (const reverse of [false, true]) {
		for (const lineJoin of ["miter", "round", "bevel"] as const) {
			for (const lineCap of ["butt", "round", "square"] as const) {
				const stroke = strokePath(shortReturn(10.25, reverse), {
					width: 4,
					lineJoin,
					lineCap,
				});
				// The horizontal strip covers the bottom 3/8 of this pixel.
				// The short return and join add no area outside that strip here.
				for (const rasterizer of ["freetype", "libass"] as const) {
					const guarded = new Uint8Array(expected.length + 2).fill(73);
					const out = guarded.subarray(1, -1);
					out.fill(0);
					const bitmap = rasterizePath(stroke, {
						...sample,
						pixelMode,
						rasterizer,
						out,
					});
					expect(Array.from(bitmap.buffer)).toEqual(Array.from(expected));
					expect(bitmap.buffer).toBe(out);
					expect([guarded[0], guarded.at(-1)]).toEqual([73, 73]);
				}
			}
		}
	}
});

test.each([
	"miter",
	"bevel",
] as const)("a short straight retrace covers its shared edge once with a %s join", (lineJoin) => {
	for (const reverse of [false, true]) {
		for (const lineCap of ["butt", "round", "square"] as const) {
			const stroke = strokePath(shortReturn(10, reverse), {
				width: 4,
				lineJoin,
				lineCap,
			});
			const moved = path(stroke).translate(3, 2).toPath();
			// Both strips cover the same 3/8 of this pixel.
			for (const rasterizer of ["freetype", "libass"] as const) {
				const options = {
					...sample,
					offsetX: 0.25 - 18,
					offsetY: 0.625 - 10,
					rasterizer,
				};
				expect(rasterizePath(moved, options).buffer[0]).toBe(96);
				const evenOdd = { ...options, fillRule: FillRule.EvenOdd };
				const unmarked = { commands: moved.commands, bounds: moved.bounds };
				expect(rasterizePath(moved, evenOdd).buffer).toEqual(
					rasterizePath(unmarked, evenOdd).buffer,
				);
			}
		}
	}
});

test("an ordinary right-angle join keeps its coverage", () => {
	const stroke = strokePath(
		{
			commands: [
				{ type: "M", x: 5, y: 10 },
				{ type: "L", x: 17, y: 10 },
				{ type: "L", x: 17, y: 18 },
			],
			bounds: null,
		},
		{ width: 4, lineJoin: "miter" },
	);
	expect(rasterizePath(stroke, sample).buffer[0]).toBe(96);
	expect(stroke.flags ?? 0).toBe(0);
});
