import { expect, test } from "bun:test";
import { BitmapBuilder } from "../../src/fluent/bitmap-builder.ts";
import { adaptiveBlur, cascadeBlur } from "../../src/raster/cascade-blur.ts";
import {
	createBitmap,
	createBottomUpBitmap,
	PixelMode,
} from "../../src/raster/types.ts";

test("a zero vertical radius leaves all coverage on one row", () => {
	const src = createBitmap(5, 3);
	src.buffer[7] = 255;
	const out = cascadeBlur(src, 1, 0);
	const center = Math.floor(out.rows / 2);
	const row = out.buffer.subarray(center * out.pitch, (center + 1) * out.pitch);
	expect(row.reduce((a, b) => a + b, 0)).toBeCloseTo(255, -1);
	expect(row).toEqual(row.slice().reverse());
	expect(out.buffer.reduce((a, b) => a + b, 0)).toEqual(
		row.reduce((a, b) => a + b, 0),
	);
});

test("adaptive blur honors independent radii even for small kernels", () => {
	const src = createBitmap(5, 3);
	src.buffer[7] = 255;
	const out = adaptiveBlur(src, 2, 0);
	expect(out.buffer[6]).toBeGreaterThan(0);
	expect(out.buffer[2]).toBe(0);
});

test("blur preserves opaque interiors across cascade levels", () => {
	for (const radius of [0.25, 1, 3, 6, 10]) {
		const src = createBitmap(101, 101);
		src.buffer.fill(255);
		const out = cascadeBlur(src, radius);
		expect(
			out.buffer[
				Math.floor(out.rows / 2) * out.pitch + Math.floor(out.width / 2)
			],
		).toBe(255);
	}
});

test("cascade shrink and expansion are symmetric across axes", () => {
	const a = createBitmap(9, 7);
	const b = createBitmap(7, 9);
	a.buffer[8] = b.buffer[8 * b.pitch] = 255;
	const x = cascadeBlur(a, 4, 1);
	const y = cascadeBlur(b, 1, 4);
	expect(x.width).toBe(y.rows);
	expect(x.rows).toBe(y.width);
	for (let row = 0; row < x.rows; row++) {
		for (let col = 0; col < x.width; col++) {
			expect(x.buffer[row * x.pitch + col]).toBe(y.buffer[col * y.pitch + row]);
		}
	}
});

test("cascade blur unpacks mono and bottom-up inputs", () => {
	const gray = createBitmap(3, 2);
	gray.buffer[0] = 255;
	const mono = createBitmap(3, 2, PixelMode.Mono);
	mono.buffer[0] = 128;
	const bottom = createBottomUpBitmap(3, 2);
	bottom.buffer[3] = 255;
	const expected = cascadeBlur(gray, 1);
	expect(cascadeBlur(mono, 1)).toEqual(expected);
	expect(cascadeBlur(bottom, 1)).toEqual(expected);
});

for (const mode of [PixelMode.LCD, PixelMode.LCD_V]) {
	test(`cascade preserves independent ${PixelMode[mode]} channels and the source`, () => {
		const src = createBitmap(5, 3, mode);
		const channels = src.pitch / src.width;
		src.buffer[7 * channels + 1] = 255;
		const out = cascadeBlur(src, 2, 0);
		expect(out.pixelMode).toBe(mode);
		expect(src.buffer[7 * channels + 1]).toBe(255);
		expect(out.buffer[6 * channels + 1]).toBeGreaterThan(0);
		expect(out.buffer[6 * channels]).toBe(0);
		expect(out.buffer[2 * channels + 1]).toBe(0);
	});
}

test("RGBA cascade preserves the visible hue and the source", () => {
	const src = createBitmap(5, 3, PixelMode.RGBA);
	src.buffer.set([0, 255, 0, 255], 7 * 4);
	const original = new Uint8Array(src.buffer);
	const out = cascadeBlur(src, 2, 0);
	expect(out.pixelMode).toBe(PixelMode.RGBA);
	expect(src.buffer).toEqual(original);
	expect(out.buffer.slice(6 * 4, 6 * 4 + 3)).toEqual(Uint8Array.of(0, 255, 0));
	expect(out.buffer[6 * 4 + 3]).toBeGreaterThan(0);
	expect(out.buffer.slice(2 * 4, 3 * 4)).toEqual(new Uint8Array(4));
});

test("blur growth preserves the glyph origin", () => {
	const src = createBitmap(9, 9);
	src.buffer[4 * src.pitch + 4] = 255;
	const builder = BitmapBuilder.fromBitmapWithBearing(src, -4, 4);
	for (const blurred of [
		builder.cascadeBlur(1),
		builder.fastBlur(4),
		builder.adaptiveBlur(4),
	]) {
		const { bitmap, bearingX, bearingY } = blurred.toRasterizedGlyph();
		const peak = Math.max(...bitmap.buffer);
		expect(peak).toBeGreaterThan(0);
		expect(bitmap.buffer[bearingY * bitmap.pitch - bearingX]).toBe(peak);
	}
});

// Isolate each case so a regression cannot block the rest of the suite.
for (const [name, expression] of [
	["box", "boxBlur(src, Number.MAX_VALUE)"],
	["dilate", "emboldenBitmap(src, Number.MAX_VALUE, 0)"],
	["cascade", "cascadeBlur(src, Number.MAX_VALUE)"],
]) {
	test(`${name} terminates for a radius too large to increment`, () => {
		const result = Bun.spawnSync({
			cmd: [
				process.execPath,
				"-e",
				`import {boxBlur} from "./src/raster/blur.ts";
				import {cascadeBlur} from "./src/raster/cascade-blur.ts";
				import {emboldenBitmap} from "./src/raster/bitmap-utils.ts";
				import {createBitmap} from "./src/raster/types.ts";
				const src = createBitmap(1, 1);
				src.buffer[0] = 255;
				try {
					const out = ${expression};
					if ("${name}" === "cascade" || out.buffer[0] !== 255) process.exit(1);
				} catch (error) {
					if ("${name}" !== "cascade" || !(error instanceof RangeError)) throw error;
				}`,
			],
			timeout: 1000,
		});
		expect(result.exitCode).toBe(0);
	});
}
