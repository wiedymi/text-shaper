import { expect, test } from "bun:test";
import {
	$transformBitmap3D,
	BitmapBuilder,
	createBitmap,
	type Matrix3x3,
	pipe,
	transformBitmap3D,
} from "../../src/index.ts";

const cases: {
	name: string;
	matrix: Matrix3x3;
	unit: number;
	bounds: [number, number, number, number];
	pixels: number[];
}[] = [
	{
		name: "large",
		matrix: [
			[1.5, 0, -1.5],
			[0, 1, 0],
			[0.5, 0, 1],
		],
		unit: 2 ** 1023,
		bounds: [-2, 0, 4, 2],
		pixels: [5, 16, 37, 40, 25, 29, 0, 0],
	},
	{
		name: "subnormal",
		matrix: [
			[1, 0, 0.125],
			[0, 1, 0],
			[0.125, 0, 1],
		],
		unit: 2 ** -1070,
		bounds: [0, 0, 3, 2],
		pixels: [10, 26, 48, 42, 42, 28],
	},
];

for (const { name, matrix, unit, bounds, pixels } of cases) {
	for (const sign of [1, -1]) {
		const projection = matrix.map((row) =>
			row.map((value) => sign * unit * value),
		) as Matrix3x3;
		const source = createBitmap(4, 2);
		source.buffer.set([10, 20, 30, 40, 50, 60, 70, 80]);
		const expected = Uint8Array.from(pixels);
		const builder = BitmapBuilder.fromBitmap(source);

		test(`direct projection with ${name} homogeneous units and sign ${sign}`, () => {
			const { bitmap, bearingX, bearingY } = transformBitmap3D(
				source,
				projection,
			);
			expect([bearingX, bearingY, bitmap.width, bitmap.rows]).toEqual(bounds);
			expect(bitmap.buffer).toEqual(expected);
		});

		test(`fluent projection with ${name} homogeneous units and sign ${sign}`, () => {
			const { bitmap, bearingX, bearingY } = builder
				.transform3D(projection)
				.toRasterizedGlyph();
			expect([bearingX, bearingY, bitmap.width, bitmap.rows]).toEqual(bounds);
			expect(bitmap.buffer).toEqual(expected);
		});

		test(`pipe projection with ${name} homogeneous units and sign ${sign}`, () => {
			const bitmap = pipe(source, $transformBitmap3D(projection));
			expect([bitmap.width, bitmap.rows]).toEqual(bounds.slice(2));
			expect(bitmap.buffer).toEqual(expected);
		});
	}
}
