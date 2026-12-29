import { expect, test } from "bun:test";
import {
	FillRule,
	PixelMode,
	rasterizePath,
	strokePath,
} from "../../src/index.ts";
import type { GlyphPath } from "../../src/render/path.ts";

const open = [
	[8, 12],
	[34, 12],
	[20, 12],
	[18, 25],
	[31, 34],
] as const;
const closed = [
	[8, 12],
	[20, 12],
	[20, 4],
	[20, 12],
	[34, 12],
	[34, 35],
	[8, 35],
] as const;

function trace(points: ReadonlyArray<readonly [number, number]>, close = false) {
	const commands: GlyphPath["commands"] = points.map(([x, y], i) => ({
		type: i === 0 ? "M" : "L",
		x,
		y,
	}));
	if (close) commands.push({ type: "Z" });
	return { commands, bounds: null };
}

test.each([
	[PixelMode.Gray, [96]],
	[PixelMode.Mono, [0]],
	[PixelMode.RGBA, [0, 0, 0, 96]],
	[PixelMode.LCD, [96, 96, 96]],
	[PixelMode.LCD_V, [96, 96, 96]],
])("an open partial retrace covers its edge once in mode %s", (pixelMode, expected) => {
	const divided = [...open.slice(0, 2), [28, 12] as const, ...open.slice(2)];
	for (const points of [open, divided]) {
		for (const ordered of [points, [...points].reverse()]) {
			for (const lineCap of ["butt", "round", "square"] as const) {
				const outline = strokePath(trace(ordered), {
					width: 2,
					lineJoin: "round",
					lineCap,
				});
				const guarded = new Uint8Array(expected.length + 2).fill(97);
				const out = guarded.subarray(1, -1);
				out.fill(0);
				const bitmap = rasterizePath(outline, {
					width: 1,
					height: 1,
					scale: 1,
					offsetX: 0.25 - 21,
					offsetY: 0.625 - 11,
					flipY: false,
					pixelMode,
					out,
				});
				// One strip covers three eighths of this pixel.
				expect(Array.from(bitmap.buffer)).toEqual(expected);
				expect(bitmap.buffer).toBe(out);
				expect([guarded[0], guarded.at(-1)]).toEqual([97, 97]);
			}
		}
	}
});

test.each(["freetype", "libass"] as const)(
	"a closed partial retrace covers its branch and junction once with %s",
	(rasterizer) => {
		const sample = (outline: GlyphPath, offsetX: number, offsetY: number) =>
			rasterizePath(outline, {
				width: 1,
				height: 1,
				scale: 1,
				offsetX,
				offsetY,
				flipY: false,
				rasterizer,
			}).buffer[0];
		const seamAtTurn = [...closed.slice(2), ...closed.slice(0, 2)];
		for (const points of [closed, seamAtTurn]) {
			for (const ordered of [points, [...points].reverse()]) {
				const outline = strokePath(trace(ordered, true), {
					width: 2,
					lineJoin: "round",
				});
				// One strip covers one quarter and five eighths, respectively.
				expect(sample(outline, 0.75 - 19, 0.25 - 5)).toBe(64);
				expect(sample(outline, 0.25 - 20, 0.625 - 13)).toBe(159);
			}
		}
	},
);

test("an explicit even-odd fill clears the twice-covered retrace", () => {
	const outline = strokePath(trace(open), { width: 2, lineJoin: "round" });
	const bitmap = rasterizePath(outline, {
		width: 1,
		height: 1,
		scale: 1,
		offsetX: 0.25 - 21,
		offsetY: 0.625 - 11,
		flipY: false,
		fillRule: FillRule.EvenOdd,
	});
	// Both strips cover the same portion of this pixel.
	expect(bitmap.buffer[0]).toBe(0);
});
