import { expect, test } from "bun:test";
import {
	ceilPixel,
	downscale,
	floorPixel,
	fracPixel,
	hypot,
	ONE_PIXEL,
	roundPixel,
	truncPixel,
	upscale,
	vectorLength,
} from "../../src/raster/fixed-point.ts";

test("round and ceil stay positive at the last signed 32-bit subpixel", () => {
	expect(roundPixel(0x7fffffff)).toBe(0x800000);
	expect(ceilPixel(0x7fffffff)).toBe(0x80000000);
});

for (const sign of [-1, 1]) {
	test(`signed 26.6 coordinates survive a round trip, sign = ${sign}`, () => {
		const coordinate = sign * 0x3456789a;
		expect(upscale(coordinate)).toBe(coordinate * 4);
		expect(downscale(coordinate * 4)).toBe(coordinate);
	});

	test(`wide pixel boundaries preserve the integer part, sign = ${sign}`, () => {
		const subpixel = sign * (0x80000000 + 17);
		const lower = subpixel - fracPixel(subpixel);
		expect(floorPixel(subpixel)).toBe(lower);
		expect(truncPixel(subpixel)).toBe(lower / ONE_PIXEL);
		expect(ceilPixel(subpixel)).toBe(lower + ONE_PIXEL);
	});
}

test("the vector approximation does not wrap intermediate products", () => {
	const large = 0x40000000;
	const expected = large + (3 * large) / 8;
	expect(hypot(large, -large)).toBe(expected);
	expect(vectorLength(-large, large)).toBe(expected);
});
