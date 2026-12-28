import { expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { Reader } from "../../../src/font/binary/reader.ts";
import {
	getBitmapGlyph,
	hasColorBitmap,
	parseCbdt,
	parseCblc,
} from "../../../src/font/tables/cbdt.ts";

const png = [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10];
const metrics = [9, 8, 255, 6, 11, 0, 0, 0];

function strike(format: number, indexFormat: number, declaredLength = 8) {
	const prefix = metrics.slice(0, format === 17 ? 5 : format === 18 ? 8 : 0);
	return bitmapStrike(format, indexFormat, [
		...prefix,
		0,
		0,
		0,
		declaredLength,
		...png,
		0,
		0,
	]);
}

function bitmapStrike(format: number, indexFormat: number, payload: number[]) {
	const bytes = Uint8Array.of(0, 3, 0, 0, ...payload);
	const cbdt = parseCbdt(new Reader(bytes.buffer));
	const index = new DataView(
		new ArrayBuffer(indexFormat === 1 ? 80 : indexFormat === 5 ? 92 : 84),
	);
	index.setUint16(0, 3);
	index.setUint32(4, 1);
	index.setUint32(8, 56);
	index.setUint32(12, index.byteLength - 56);
	index.setUint32(16, 1);
	index.setUint16(48, 3);
	index.setUint16(50, 3);
	index.setUint8(52, 16);
	index.setUint8(53, 16);
	index.setUint8(54, 32);
	index.setUint8(55, 1);
	index.setUint16(56, 3);
	index.setUint16(58, 3);
	index.setUint32(60, 8);
	index.setUint16(64, indexFormat);
	index.setUint16(66, format);
	index.setUint32(68, 4);
	if (indexFormat === 1) {
		index.setUint32(76, bytes.length - 4);
	} else if (indexFormat === 4) {
		index.setUint32(72, 1);
		index.setUint16(76, 3);
		index.setUint16(82, bytes.length - 4);
	} else {
		index.setUint32(72, bytes.length - 4);
		new Uint8Array(index.buffer, 76, 8).set(metrics);
		if (indexFormat === 5) {
			index.setUint32(84, 1);
			index.setUint16(88, 3);
		}
	}
	return { index, cblc: parseCblc(new Reader(index)), cbdt };
}

for (const [format, indexFormat] of [[5, 2], [5, 5], [7, 1]]) {
	test(`CBDT format ${format} keeps bit-aligned pixels with CBLC format ${indexFormat}`, () => {
		const pixels = Array.from({ length: 9 * 8 * 4 }, (_, index) =>
			index % 4 === 3 ? 255 : index % 256,
		);
		const payload = format === 5 ? pixels : [...metrics, ...pixels];
		const { cblc, cbdt } = bitmapStrike(format, indexFormat, payload);
		expect(hasColorBitmap(cblc, 3, 16)).toBe(true);
		expect(getBitmapGlyph(cblc, cbdt, 3, 16)).toEqual({
			imageFormat: format,
			metrics: { height: 9, width: 8, bearingX: -1, bearingY: 6, advance: 11 },
			data: Uint8Array.from(pixels),
		});
	});
}

for (const format of [17, 18, 19]) {
	test(`CBDT ${format} returns the exact length-prefixed PNG without padding`, () => {
		const { cblc, cbdt } = strike(format, format === 19 ? 2 : 1);
		expect(getBitmapGlyph(cblc, cbdt, 3, 16)?.data).toEqual(
			Uint8Array.from(png),
		);
	});
}

for (const Storage of [Uint8Array, Buffer]) {
	test(`CBDT bitmap bytes are independent of ${Storage.name} input`, () => {
		const image = Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNIMZJcAAAC/QFQWnE1gAAAAABJRU5ErkJggg==",
			"base64",
		);
		const { cblc, cbdt } = bitmapStrike(18, 1, [
			1, 1, 0, 1, 1, 0, 0, 0,
			0, 0, 0, image.length,
			...image,
			0, 0,
		]);
		const backing =
			Storage === Buffer
				? Buffer.alloc(cbdt.data.length + 8)
				: new Uint8Array(cbdt.data.length + 8);
		backing.fill(0xa5);
		const data = backing.subarray(3, backing.length - 5);
		data.set(cbdt.data);
		const source = { ...cbdt, data };
		const before = Array.from(backing);

		const bitmap = getBitmapGlyph(cblc, source, 3, 16)!;
		expect(Array.from(bitmap.data)).toEqual(Array.from(image));
		bitmap.data[0] = 0;

		expect({
			input: Array.from(backing),
			repeat: Array.from(getBitmapGlyph(cblc, source, 3, 16)!.data),
		}).toEqual({ input: before, repeat: Array.from(image) });
	});
}

test("CBDT rejects an embedded length larger than the glyph record", () => {
	const { cblc, cbdt } = strike(17, 1, 11);
	expect(getBitmapGlyph(cblc, cbdt, 3, 16)).toBeNull();
});

test("CBDT format 19 gets horizontal metrics from constant-size CBLC records", () => {
	for (const indexFormat of [2, 5]) {
		const { cblc, cbdt } = strike(19, indexFormat);
		expect(getBitmapGlyph(cblc, cbdt, 3, 16)?.metrics).toEqual({
			height: 9,
			width: 8,
			bearingX: -1,
			bearingY: 6,
			advance: 11,
		});
	}
});

test("a sparse strike missing the requested glyph cannot hide another strike", () => {
	const { cblc, cbdt } = strike(17, 1);
	cblc.bitmapSizes.unshift({
		...cblc.bitmapSizes[0]!,
		ppemX: 32,
		indexSubTables: [],
	});
	expect(getBitmapGlyph(cblc, cbdt, 3, 32)?.metrics.width).toBe(8);
});

for (const format of [2, 4, 5]) {
	test(`empty CBLC format ${format} records do not hide a usable strike`, () => {
		const { index, cblc, cbdt } = strike(format === 4 ? 17 : 19, format);
		index.setUint8(52, 32);
		if (format === 4) index.setUint16(82, 0);
		else index.setUint32(72, 0);
		cblc.bitmapSizes.unshift(parseCblc(new Reader(index)).bitmapSizes[0]!);
		expect({
			at32: hasColorBitmap(cblc, 3, 32),
			at16: hasColorBitmap(cblc, 3, 16),
			width: getBitmapGlyph(cblc, cbdt, 3, 32)?.metrics.width,
		}).toEqual({ at32: false, at16: true, width: 8 });
	});
}

test("CBLC format 4 skips a backwards span", () => {
	const { index } = strike(17, 4);
	index.setUint16(78, 8);
	index.setUint16(82, 4);
	expect(hasColorBitmap(parseCblc(new Reader(index)), 3)).toBe(false);
});

for (const format of [4, 5]) {
	test(`CBLC format ${format} only covers glyphs in its own range`, () => {
		const { index, cbdt } = strike(format === 4 ? 17 : 19, format);
		index.setUint16(48, 2); // The strike spans 2–3.
		index.setUint16(56, 2); // This subtable covers only 2.
		index.setUint16(58, 2);
		const cblc = parseCblc(new Reader(index));
		expect(hasColorBitmap(cblc, 3)).toBe(false);
		expect(getBitmapGlyph(cblc, cbdt, 3, 16)).toBeNull();
	});
}

test("CBLC subtable reads stop at the declared indexTablesSize", () => {
	const { index } = strike(17, 1);
	index.setUint32(12, 20);
	expect(() => parseCblc(new Reader(index))).toThrow(RangeError);
});
