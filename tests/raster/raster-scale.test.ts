import { expect, test } from "bun:test";
import {
	$rasterizeAuto,
	$rasterizeWithGradient,
	FillRule,
	type Gradient,
	type GlyphPath,
	LcdMode,
	PathBuilder,
	PixelMode,
	rasterizeLcd,
	rasterizePath,
	rasterizePathWithGradient,
} from "../../src/index.ts";

function rectangle(unit = 1): GlyphPath {
	return {
		commands: [
			{ type: "M", x: unit, y: unit },
			{ type: "L", x: 3 * unit, y: unit },
			{ type: "L", x: 3 * unit, y: 3 * unit },
			{ type: "L", x: unit, y: 3 * unit },
			{ type: "Z" },
		],
		bounds: null,
	};
}

const options = { width: 4, height: 4, scale: 1, flipY: false };

for (const rasterizer of ["freetype", "libass"] as const) {
	test(`${rasterizer} draws a box with a large finite scale`, () => {
		const normal = rasterizePath(rectangle(), { ...options, rasterizer });
		expect(normal.buffer[5]).toBeGreaterThan(250);
		const scale = 2 ** (rasterizer === "libass" ? 1018 : 1016);
		const actual = rasterizePath(rectangle(1 / scale), {
			...options,
			rasterizer,
			scale,
		});
		expect(actual).toEqual(normal);
	});
}

for (const mode of [
	PixelMode.Mono,
	PixelMode.RGBA,
	PixelMode.LCD,
	PixelMode.LCD_V,
]) {
	test(`large signed scales preserve ${PixelMode[mode]} pixels and caller storage`, () => {
		const normal = rasterizePath(rectangle(), {
			...options,
			scale: -1,
			offsetX: 4,
			offsetY: 4,
			pixelMode: mode,
			fillRule: FillRule.EvenOdd,
		});
		expect(normal.buffer.some(Boolean)).toBe(true);
		const scale = 2 ** 1023;
		const storage = new Uint8Array(normal.buffer.length + 2);
		storage[0] = 53;
		storage[storage.length - 1] = 91;
		const out = storage.subarray(1, -1);
		const actual = rasterizePath(rectangle(1 / scale), {
			...options,
			scale: -scale,
			offsetX: 4,
			offsetY: 4,
			pixelMode: mode,
			fillRule: FillRule.EvenOdd,
			out,
		});
		expect(actual.buffer).toBe(out);
		expect(actual).toEqual(normal);
		expect([storage[0], storage[storage.length - 1]]).toEqual([53, 91]);
	});
}

for (const mode of [LcdMode.RGB, LcdMode.BGR, LcdMode.RGB_V, LcdMode.BGR_V]) {
	test(`filtered ${LcdMode[mode]} keeps placement across subpixel overflow`, () => {
		const normal = rasterizeLcd(rectangle(), 4, 4, 1, 0, 4, mode);
		expect(normal.buffer.some(Boolean)).toBe(true);
		for (const scale of [2 ** 1015, 2 ** 1023]) {
			expect(
				rasterizeLcd(rectangle(1 / scale), 4, 4, scale, 0, 4, mode),
			).toEqual(normal);
		}
	});
}

test("automatic framing keeps raster content at a large finite scale", () => {
	const scale = 2 ** 1023;
	const auto = { padding: 1, flipY: false };
	const normal = PathBuilder.fromPath(rectangle())
		.rasterizeAuto(auto)
		.toRasterizedGlyph();
	expect(normal.bitmap.buffer[5]).toBe(255);
	const path = rectangle(1 / scale);
	expect(
		PathBuilder.fromPath(path)
			.rasterizeAuto({ ...auto, scale })
			.toRasterizedGlyph(),
	).toEqual(normal);
	expect($rasterizeAuto({ ...auto, scale })(path)).toEqual(normal.bitmap);
});

test("gradient coverage preserves a box drawn with a large finite scale", () => {
	const gradient: Gradient = {
		type: "linear",
		x0: 1,
		y0: 0,
		x1: 3,
		y1: 0,
		stops: [
			{ offset: 0, color: [255, 0, 0, 63] },
			{ offset: 1, color: [0, 0, 255, 191] },
		],
	};
	const normal = rasterizePathWithGradient(rectangle(), gradient, options);
	expect(normal.buffer.slice(20, 28)).toEqual(
		Uint8Array.of(255, 0, 0, 63, 128, 0, 128, 127),
	);
	const scale = 2 ** 1023;
	const path = rectangle(1 / scale);
	expect($rasterizeWithGradient(gradient, { ...options, scale })(path)).toEqual(
		normal,
	);
	expect(
		PathBuilder.fromPath(path)
			.rasterizeWithGradient(gradient, { ...options, scale })
			.toBitmap(),
	).toEqual(normal);
});
