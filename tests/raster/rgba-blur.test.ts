import { expect, test } from "bun:test";
import { BitmapBuilder } from "../../src/fluent/bitmap-builder.ts";
import { blur as pipeBlur, boxBlur as pipeBoxBlur } from "../../src/fluent/pipe.ts";
import { boxBlur, gaussianBlurXY } from "../../src/raster/blur.ts";
import { type Bitmap, createBitmap, PixelMode } from "../../src/raster/types.ts";

for (const pitch of [-12, 12]) {
	for (const [name, blur, pixel] of [
		["box", (bitmap: Bitmap) => boxBlur(bitmap, 1), [201, 6, 34, 149]],
		["gaussian", (bitmap: Bitmap) => gaussianBlurXY(bitmap, 0, 1), [255, 0, 0, 179]],
	] as const) {
		test(`${name} RGBA blur weights colors by alpha with pitch ${pitch}`, () => {
			const backing = new Uint8Array(2 * Math.abs(pitch) + 4).fill(73);
			const buffer = backing.subarray(2, -2);
			const bitmap = { ...createBitmap(2, 2, PixelMode.RGBA), pitch, buffer };
			buffer.set([255, 0, 0, 255, 210, 10, 10, 255], 0);
			buffer.set([0, 0, 255, 0, 10, 10, 210, 85], 12);

			expect(blur(bitmap)).toBe(bitmap);
			expect(buffer.slice(0, 4)).toEqual(Uint8Array.from(pixel));
			if (name === "gaussian") {
				expect(buffer.slice(4, 8)).toEqual(Uint8Array.of(185, 10, 35, 204));
			}
			expect(backing.slice(10, 14)).toEqual(new Uint8Array(4).fill(73));
			expect(backing.slice(22, 26)).toEqual(new Uint8Array(4).fill(73));
			expect([backing[0], backing[1], backing[26], backing[27]]).toEqual([
				73, 73, 73, 73,
			]);
		});
	}
}

test("color blur wrappers keep the source and ignore hidden color", () => {
	const bitmap = createBitmap(2, 1, PixelMode.RGBA);
	const source = Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 0);
	bitmap.buffer.set(source);
	const builder = BitmapBuilder.fromBitmap(bitmap);
	for (const result of [
		builder.blur(1).toBitmap(),
		builder.boxBlur(1).toBitmap(),
		builder.adaptiveBlur(1).toBitmap(),
		builder.adaptiveBlur(4).toBitmap(),
		builder.cascadeBlur(4).toBitmap(),
		builder.fastBlur(4).toBitmap(),
		pipeBlur(1)(bitmap),
		pipeBoxBlur(1)(bitmap),
	]) {
		expect(result.buffer.slice(0, 3)).toEqual(Uint8Array.of(255, 0, 0));
		expect(result.buffer[3]).toBeGreaterThan(0);
		expect(result.buffer[3]).toBeLessThan(255);
		expect(result.buffer.slice(4, 7)).toEqual(Uint8Array.of(255, 0, 0));
	}
	expect(builder.toBitmap().buffer).toEqual(source);
	expect(bitmap.buffer).toEqual(source);
});

test("identity blurs keep the stored RGB of clear pixels", () => {
	const bitmap = createBitmap(1, 2, PixelMode.RGBA);
	const source = Uint8Array.of(14, 28, 56, 0, 84, 112, 140, 0);
	bitmap.buffer.set(source);
	expect(boxBlur(bitmap, 0.5).buffer).toEqual(source);
	expect(gaussianBlurXY(bitmap, 0, 0).buffer).toEqual(source);
	expect(gaussianBlurXY(bitmap, 2, 0).buffer).toEqual(source);
	expect(gaussianBlurXY(bitmap, 1e-170, 1e-170).buffer).toEqual(source);
});
