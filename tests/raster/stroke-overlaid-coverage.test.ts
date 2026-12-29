import { expect, test } from "bun:test";
import {
	clonePath,
	combinePaths,
	FillRule,
	LcdMode,
	PixelMode,
	path,
	rasterizeLcd,
	rasterizePath,
	strokePath,
} from "../../src/index.ts";
import type { GlyphPath } from "../../src/render/path.ts";

const points = [
	{ x: 12, y: 26 },
	{ x: 36, y: 20 },
	{ x: 16, y: 24 },
	{ x: 14, y: 38 },
];
const source: GlyphPath = {
	commands: points.map((point, i) => ({ ...point, type: i === 0 ? "M" : "L" })),
	bounds: null,
};
const outline = strokePath(source, {
	width: 8,
	lineCap: "round",
	lineJoin: "round",
});

test.each([
	[PixelMode.Gray, [199]],
	[PixelMode.RGBA, [0, 0, 0, 199]],
	[PixelMode.LCD, [199, 199, 199]],
	[PixelMode.LCD_V, [199, 199, 199]],
])("an open near retrace covers its shared edge once in mode %s", (pixelMode, expected) => {
	const bytes = new Uint8Array(expected.length + 2).fill(91);
	const out = bytes.subarray(1, -1);
	out.fill(0);
	const bitmap = rasterizePath(outline, {
		width: 1,
		height: 1,
		scale: 1,
		offsetX: -24,
		offsetY: -18,
		flipY: false,
		pixelMode,
		out,
	});
	// A 256 × 256 winding sample gives 51,072 covered points.
	expect(Array.from(bitmap.buffer)).toEqual(expected);
	expect(bitmap.buffer).toBe(out);
	expect([bytes[0], bytes[bytes.length - 1]]).toEqual([91, 91]);
});

test("a transformed near retrace retains the same coverage when flipped or clipped", () => {
	const moved = path(outline).translate(4, -5).toPath();
	const bitmap = rasterizePath(moved, {
		width: 40,
		height: 40,
		scale: 1,
		offsetY: 39,
	});
	expect(bitmap.buffer[25 * bitmap.pitch + 28]).toBe(199);
	expect(
		rasterizePath(moved, {
			width: 1,
			height: 1,
			scale: 1,
			offsetX: -28,
			offsetY: 14,
			rasterizer: "libass",
		}).buffer[0],
	).toBe(199);
});

test.each([
	"butt",
	"round",
	"square",
] as const)("a near retrace keeps its edge with %s caps", (lineCap) => {
	for (const lineJoin of ["miter", "round", "bevel"] as const) {
		const stroke = strokePath(source, { width: 8, lineCap, lineJoin });
		const bitmap = rasterizePath(stroke, {
			width: 1,
			height: 1,
			scale: 1,
			offsetX: -24,
			offsetY: -18,
			flipY: false,
		});
		expect(bitmap.buffer[0]).toBe(199);
	}
});

test.each([
	0, 1,
])("a closed near retrace keeps coverage with start point %s", (first) => {
	const loop = [...points.slice(first), ...points.slice(0, first)];
	const commands: GlyphPath["commands"] = loop.map((point, i) => ({
		...point,
		type: i === 0 ? "M" : "L",
	}));
	commands.push({ type: "Z" });
	for (const lineJoin of ["miter", "round", "bevel"] as const) {
		const stroke = strokePath(
			{ commands, bounds: null },
			{ width: 8, lineJoin },
		);
		const bitmap = rasterizePath(stroke, {
			width: 1,
			height: 1,
			scale: 1,
			offsetX: -24,
			offsetY: -18,
			flipY: false,
		});
		expect(bitmap.buffer[0]).toBe(199);
	}
});

test("the near retrace keeps the mono threshold and LCD subpixel layout", () => {
	const mono = rasterizePath(outline, {
		width: 1,
		height: 1,
		scale: 2,
		offsetX: -68,
		offsetY: -32,
		flipY: false,
		pixelMode: PixelMode.Mono,
	});
	expect(Array.from(mono.buffer)).toEqual([0]);
	const centerOnly = [0, 0, 1, 0, 0];
	const horizontal = rasterizeLcd(
		outline,
		1,
		1,
		1,
		-24,
		19,
		LcdMode.RGB,
		centerOnly,
	);
	const vertical = rasterizeLcd(
		outline,
		1,
		1,
		1,
		-24,
		19,
		LcdMode.RGB_V,
		centerOnly,
	);
	expect(Array.from(horizontal.buffer)).toEqual([182, 199, 216]);
	expect(Array.from(vertical.buffer)).toEqual([255, 255, 86]);
});

test("a near retrace carries coverage through a copy and a combined outline", () => {
	const combined = combinePaths([
		clonePath(outline),
		path(outline).translate(45, 0).toPath(),
		{
			commands: [
				{ type: "M", x: 1, y: 1 },
				{ type: "L", x: 5, y: 1 },
				{ type: "L", x: 5, y: 5 },
				{ type: "L", x: 1, y: 5 },
				{ type: "Z" },
			],
			bounds: null,
		},
	]);
	const options = { width: 1, height: 1, scale: 1, flipY: false };
	const sample = (x: number, y: number) =>
		rasterizePath(combined, {
			...options,
			offsetX: -x,
			offsetY: -y,
		}).buffer[0];
	// Separate contours lie outside the viewport in each edge sample.
	expect([
		sample(24, 18),
		sample(69, 18),
		sample(24, 20),
		sample(2, 2),
	]).toEqual([199, 199, 255, 255]);
});

const cornerPoints = [
	{ x: 12, y: 12 },
	{ x: 34, y: 12 },
	{ x: 30, y: 24 },
	{ x: 34, y: 34 },
	{ x: 12, y: 34 },
	{ x: 18, y: 24 },
];

function cornerStroke(
	reverse: boolean,
	lineCap: "butt" | "round" | "square" = "round",
	lineJoin: "miter" | "round" | "bevel" = "round",
) {
	const points = reverse ? [...cornerPoints].reverse() : cornerPoints;
	const commands: GlyphPath["commands"] = points.map((point, index) => ({
		...point,
		type: index === 0 ? "M" : "L",
	}));
	return strokePath(
		{ commands, bounds: null },
		{ width: 12, lineCap, lineJoin },
	);
}

const cornerPixel = {
	width: 1,
	height: 1,
	scale: 1,
	offsetX: 0.25 - 25,
	offsetY: 0.5 - 28,
	flipY: false,
};

test.each([
	[PixelMode.Gray, [218]],
	[PixelMode.RGBA, [0, 0, 0, 218]],
	[PixelMode.LCD, [218, 218, 218]],
	[PixelMode.LCD_V, [218, 218, 218]],
])("a short inner corner counts shared edge coverage once in mode %s", (pixelMode, expected) => {
	for (const reverse of [false, true]) {
		const bitmap = rasterizePath(cornerStroke(reverse), {
			...cornerPixel,
			pixelMode,
		});
		// Native stroke and nonzero fill both give 218 at this translated pixel.
		expect(Array.from(bitmap.buffer)).toEqual(expected);
	}
});

test.each([
	"butt",
	"round",
	"square",
] as const)("a short inner corner retains its libass edge with %s caps", (lineCap) => {
	for (const lineJoin of ["miter", "round", "bevel"] as const) {
		const bitmap = rasterizePath(cornerStroke(false, lineCap, lineJoin), {
			...cornerPixel,
			rasterizer: "libass",
		});
		expect(bitmap.buffer[0]).toBe(218);
	}
});

test("a short inner join keeps coverage through a copy, transform, and combined path", () => {
	const outline = cornerStroke(false);
	const moved = path(clonePath(outline)).translate(2, -2).toPath();
	const combined = combinePaths([
		moved,
		path(outline).translate(45, 0).toPath(),
	]);
	const bytes = new Uint8Array([91, 0, 91]);
	const out = bytes.subarray(1, 2);
	const bitmap = rasterizePath(combined, {
		...cornerPixel,
		offsetX: 0.25 - 27,
		offsetY: 26.5,
		flipY: true,
		out,
	});
	expect(bitmap.buffer).toBe(out);
	expect(Array.from(bytes)).toEqual([91, 218, 91]);
});

test("even-odd resolves the overlap and keeps the unaffected cap coverage", () => {
	const outline = cornerStroke(false);
	const capPixel = { ...cornerPixel, offsetX: 0.25 - 11, offsetY: 0.5 - 6 };
	expect(rasterizePath(outline, capPixel).buffer[0]).toBe(110);
	expect(
		rasterizePath(outline, { ...capPixel, rasterizer: "libass" }).buffer[0],
	).toBe(91);
	// The odd-winding portion covers 153 of 255 levels in this pixel.
	expect(
		rasterizePath(outline, { ...cornerPixel, fillRule: FillRule.EvenOdd })
			.buffer[0],
	).toBe(153);
});

test("the overlap correction applies the mono threshold and keeps LCD channel order", () => {
	const outline = cornerStroke(false);
	const mono = rasterizePath(outline, {
		...cornerPixel,
		scale: 0.5,
		offsetX: 0.25 - 12,
		offsetY: 0.75 - 14,
		pixelMode: PixelMode.Mono,
	});
	expect(mono.buffer[0]).toBe(0);
	const weights = [0, 0, 1, 0, 0];
	const horizontal = rasterizeLcd(
		outline,
		1,
		1,
		1,
		cornerPixel.offsetX,
		28.5,
		LcdMode.RGB,
		weights,
	);
	const vertical = rasterizeLcd(
		outline,
		1,
		1,
		1,
		cornerPixel.offsetX,
		28.5,
		LcdMode.RGB_V,
		weights,
	);
	expect(Array.from(horizontal.buffer)).toEqual([149, 252, 255]);
	expect(Array.from(vertical.buffer)).toEqual([255, 210, 191]);
});
