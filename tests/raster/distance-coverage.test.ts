import { expect, test } from "bun:test";
import { Font } from "../../src/font/font.ts";
import {
	median,
	msdfAtlasToRGB,
	msdfAtlasToRGBA,
	renderMsdf,
	signedDistanceToLine,
} from "../../src/raster/msdf.ts";
import { renderSdf } from "../../src/raster/sdf.ts";
import { createBottomUpBitmap, PixelMode } from "../../src/raster/types.ts";
import {
	getGlyphPath,
	type GlyphPath,
	OutlineFlags,
} from "../../src/render/path.ts";

const square: GlyphPath = {
	commands: [
		{ type: "M", x: 2, y: 2 },
		{ type: "L", x: 12, y: 2 },
		{ type: "L", x: 12, y: 12 },
		{ type: "L", x: 2, y: 12 },
		{ type: "Z" },
	],
	bounds: null,
};
const opts = { width: 14, height: 14, scale: 1, spread: 4 };
function sample(path: GlyphPath, multi: boolean, x: number, y: number) {
	if (!multi) return renderSdf(path, opts).buffer[opts.width * y + x];
	const bytes = renderMsdf(path, opts).buffer;
	const i = (opts.width * y + x) * 3;
	return median(bytes[i], bytes[i + 1], bytes[i + 2]);
}

test("MSDF median encodes distance to the nearest side, inside and outside", () => {
	expect([sample(square, true, 6, 1), sample(square, true, 6, 2)]).toEqual([
		112, 144,
	]);
});

test("MSDF keeps an exact edge when the squared spread rounds to zero", () => {
	const path: GlyphPath = {
		...square,
		commands: square.commands.map((cmd) =>
			cmd.type === "M" || cmd.type === "L" ? { ...cmd, x: cmd.x + 0.5 } : cmd,
		),
	};
	const spread = (Math.sqrt(Number.MIN_VALUE) / Math.SQRT2) * 0.998;
	const bitmap = renderMsdf(path, { ...opts, spread });
	const row = 6 * bitmap.pitch;
	const channelMedian = (x: number) => {
		const i = row + x * 3;
		return median(bitmap.buffer[i], bitmap.buffer[i + 1], bitmap.buffer[i + 2]);
	};
	expect([1, 2, 3, 11, 12, 13].map(channelMedian)).toEqual([
		0, 128, 255, 255, 128, 0,
	]);
});

test("distance fields keep an exact edge despite roundoff along the edge", () => {
	const path: GlyphPath = {
		commands: [
			{ type: "M", x: -1, y: -0.25 },
			{ type: "L", x: 4.75, y: -0.25 },
			{ type: "L", x: 4.75, y: 4.5 },
			{ type: "L", x: -1, y: 4.5 },
			{ type: "Z" },
		],
		bounds: null,
	};
	for (const spread of [1e-17, Number.MIN_VALUE]) {
		const options = { width: 3, height: 6, scale: 1, spread };
		const gray = renderSdf(path, options);
		const rgb = renderMsdf(path, options);
		const atX = (y: number) => {
			const i = y * rgb.pitch + 3;
			return median(rgb.buffer[i]!, rgb.buffer[i + 1]!, rgb.buffer[i + 2]!);
		};
		expect([3, 4, 5].map((y) => gray.buffer[y * gray.pitch + 1])).toEqual([
			255, 128, 0,
		]);
		expect([3, 4, 5].map(atX)).toEqual([255, 128, 0]);
	}
});

test("the signed line query has no residual along an exact edge", () => {
	const result = signedDistanceToLine(
		1.5,
		4.5,
		{ x: 4.75, y: 4.5 },
		{ x: -1, y: 4.5 },
	);
	expect(result.distance).toBe(0);
	expect(result.t).toBeCloseTo(3.25 / 5.75);
});

for (const multi of [false, true]) {
	const mode = multi ? "MSDF" : "SDF";
	test(`${mode} maps both ends of the spread and the edge to their full byte range`, () => {
		const shifted: GlyphPath = {
			...square,
			commands: square.commands.map((cmd) =>
				cmd.type === "M" || cmd.type === "L"
					? { ...cmd, y: cmd.y + 2.5 }
					: cmd,
			),
		};
		expect([0, 4, 8].map((y) => sample(shifted, multi, 6, y))).toEqual([
			0, 128, 255,
		]);
	});
	test(`${mode} uses nonzero winding by default and honors even-odd`, () => {
		const twice = {
			...square,
			commands: [...square.commands, ...square.commands],
		};
		expect(sample(twice, multi, 6, 6)).toBeGreaterThan(128);
		expect(
			sample({ ...twice, flags: OutlineFlags.EvenOddFill }, multi, 6, 6),
		).toBeLessThan(128);
	});
	test(`${mode} closes a filled contour implicitly`, () => {
		const open = { ...square, commands: square.commands.slice(0, -1) };
		expect(sample(open, multi, 0, 6)).toBe(sample(square, multi, 0, 6));
	});
}

for (const type of ["Q", "C"] as const) {
	test(`SDF treats a straight ${type} like a line between its samples`, () => {
		const path: GlyphPath = {
			commands: [
				{ type: "M", x: -48, y: 2 },
				type === "Q"
					? { type: "Q", x1: 0, y1: 2, x: 48, y: 2 }
					: { type: "C", x1: -16, y1: 2, x2: 16, y2: 2, x: 48, y: 2 },
				{ type: "L", x: 48, y: 12 },
				{ type: "L", x: -48, y: 12 },
				{ type: "Z" },
			],
			bounds: null,
		};
		expect(sample(path, false, 1, 2)).toBe(144);
	});
}

for (const rgba of [false, true]) {
	test(`bottom-up distance atlas exports correct ${rgba ? "RGBA" : "RGB"} rows`, () => {
		const bitmap = createBottomUpBitmap(1, 2, PixelMode.LCD);
		bitmap.buffer.set([40, 50, 60, 10, 20, 30]);
		const atlas = { bitmap, glyphs: new Map(), fontSize: 12 };
		if (rgba)
			expect(msdfAtlasToRGBA(atlas)).toEqual(
				Uint8Array.of(10, 20, 30, 255, 40, 50, 60, 255),
			);
		else
			expect(msdfAtlasToRGB(atlas)).toEqual(
				Uint8Array.of(10, 20, 30, 40, 50, 60),
			);
	});
}

for (const edge of [
	{ type: "L", x: 2.5, y: 2.5 },
	{ type: "Q", x: 2.5, y: 2.5, x1: 2.5, y1: 2.5 },
	{ type: "C", x: 2.5, y: 2.5, x1: 2.5, y1: 2.5, x2: 2.5, y2: 2.5 },
] as const) {
	for (const render of [renderSdf, renderMsdf]) {
		test(`${render.name} ignores a ${edge.type} collapsed to a single point`, () => {
			const path: GlyphPath = {
				commands: [{ type: "M", x: 2.5, y: 2.5 }, edge, { type: "Z" }],
				bounds: null,
			};
			expect(Math.max(...render(path, opts).buffer)).toBe(0);
		});
	}
}

test("a point-only Noto CFF2 glyph has no SDF edge", async () => {
	const font = await Font.fromFile("tests/fixtures/noto-cff2_colr_1.otf");
	const point = getGlyphPath(font, 25892)!;
	expect(point.bounds).toEqual({ xMin: 315, xMax: 315, yMin: 418, yMax: 418 });
	const bitmap = renderSdf(point, {
		...opts,
		offsetX: 2.5 - 315,
		offsetY: 2.5 - 418,
	});
	expect(bitmap.buffer[2 * bitmap.pitch + 2]).toBe(0);
});
