import { expect, test } from "bun:test";
import {
	emboldenPath,
	type GlyphPath,
	type PathCommand,
	PathBuilder,
	PixelMode,
	rasterizePath,
	strokeAsymmetric,
	strokeAsymmetricCombined,
} from "../../src/index.ts";

function rectangle(x: number, reverse = false): PathCommand[] {
	const left = reverse ? x + 10 : x;
	const right = reverse ? x : x + 10;
	return [
		{ type: "M", x: left, y: 5 },
		{ type: "L", x: right, y: 5 },
		{ type: "L", x: right, y: 15 },
		{ type: "L", x: left, y: 15 },
		{ type: "Z" },
	];
}

function boxes(second = 17, reverse = false): GlyphPath {
	return {
		commands: [...rectangle(5), ...rectangle(second, reverse)],
		bounds: null,
	};
}

const border = { xBorder: 2, yBorder: 1, lineJoin: "miter" } as const;

for (const rasterizer of ["freetype", "libass"] as const) {
	for (const reverse of [false, true]) {
		test(`${rasterizer} draws the shared asymmetric border once, reverse = ${reverse}`, () => {
			const source = boxes(17, reverse);
			for (const outline of [
				strokeAsymmetricCombined(source, border),
				strokeAsymmetric(source, border).outer,
				PathBuilder.fromPath(source).strokeAsymmetricCombined(border).toPath(),
			]) {
				const { buffer } = rasterizePath(outline, {
					width: 32,
					height: 20,
					scale: 1,
					offsetX: 0.25,
					offsetY: 0.625,
					flipY: false,
					rasterizer,
				});
				// Both strokes cover the same 3/8 of the pixel in the shared strip.
				expect(buffer[4 * 32 + 16]).toBe(96);
				expect(buffer[4 * 32 + 13]).toBe(96);
			}
		});
	}

	test(`${rasterizer} keeps shared coverage after copying and moving the border`, () => {
		const outline = PathBuilder.fromPath(
			strokeAsymmetricCombined(boxes(), border),
		)
			.translate(1, -2)
			.clone()
			.toPath();
		for (const [pixelMode, expected] of [
			[PixelMode.Gray, [96]],
			[PixelMode.RGBA, [0, 0, 0, 96]],
			[PixelMode.Mono, [0]],
			[PixelMode.LCD, [96, 96, 96]],
			[PixelMode.LCD_V, [96, 96, 96]],
		] as const) {
			const storage = new Uint8Array(expected.length + 2).fill(91);
			const out = storage.subarray(1, -1);
			out.fill(0);
			const { buffer } = rasterizePath(outline, {
				width: 1,
				height: 1,
				scale: 1,
				offsetX: 0.25 - 17,
				offsetY: 0.625 - 2,
				flipY: false,
				pixelMode,
				rasterizer,
				out,
			});
			expect(buffer).toBe(out);
			expect([...storage]).toEqual([91, ...expected, 91]);
		}
	});
}

test("round and bolded borders match the nonzero fill of their generated outlines", () => {
	const rounded = strokeAsymmetricCombined(boxes(), {
		...border,
		lineJoin: "round",
	});
	const bold = emboldenPath(boxes(), 2);
	for (const rasterizer of ["freetype", "libass"] as const) {
		for (const [path, y, expected] of [
			[rounded, 4, 75],
			[bold, 3, 54],
		] as const) {
			const bitmap = rasterizePath(path, {
				width: 32,
				height: 20,
				scale: 1,
				offsetX: 0.25,
				offsetY: 0.625,
				flipY: false,
				rasterizer,
			});
			expect(bitmap.buffer[y * 32 + 16]).toBe(expected);
		}
	}
});

test("touching asymmetric borders retain their ordinary nonzero coverage", () => {
	for (const second of [19, 20]) {
		const outline = strokeAsymmetricCombined(boxes(second), border);
		expect(outline.flags ?? 0).toBe(0);
		const { buffer } = rasterizePath(outline, {
			width: 32,
			height: 20,
			scale: 1,
			offsetX: 0.25,
			offsetY: 0.625,
			flipY: false,
		});
		expect(buffer[4 * 32 + 16]).toBe(96);
	}
});

test("a vertical-only border retains the gap between the boxes", () => {
	const outline = strokeAsymmetricCombined(boxes(), { ...border, xBorder: 0 });
	expect(outline.flags ?? 0).toBe(0);
	const { buffer } = rasterizePath(outline, {
		width: 32,
		height: 20,
		scale: 1,
		offsetX: 0.25,
		offsetY: 0.625,
		flipY: false,
	});
	expect(buffer[4 * 32 + 16]).toBe(0);
});
