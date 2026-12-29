import { expect, test } from "bun:test";
import { brotliCompressSync } from "node:zlib";
import { Font, Tags } from "../../src/index.ts";

function base128(value: number): number[] {
	const bytes = [value & 127];
	while (value > 127) {
		value >>>= 7;
		bytes.unshift(128 | (value & 127));
	}
	return bytes;
}

// Each contour starts at a glyph-specific X, moves right one unit per
// point, then moves up one unit. The horizontal flags form a single run.
function shortLoca(count: number, points = 12): ArrayBuffer {
	const contours = new Uint8Array(2 * count);
	const sizes = Uint8Array.from(
		points < 253 ? [points] : [253, points >> 8, points],
	);
	const pointCounts = new Uint8Array(sizes.length * count);
	const flags = new Uint8Array(points * count).fill(11);
	const data = new Uint8Array((points + 1) * count).fill(1);
	for (let i = 0; i < count; i++) {
		contours[2 * i + 1] = 1;
		pointCounts.set(sizes, i * sizes.length);
		flags[(i + 1) * points - 1] = 1;
		data[i * (points + 1)] = (i % 200) + 1;
		data[(i + 1) * (points + 1) - 1] = 0; // No instructions.
	}
	const bbox = new Uint8Array(4 * Math.ceil(count / 32));
	const header = new DataView(new ArrayBuffer(36));
	header.setUint16(4, count);
	header.setUint32(8, contours.length);
	header.setUint32(12, pointCounts.length);
	header.setUint32(16, flags.length);
	header.setUint32(20, data.length);
	header.setUint32(28, bbox.length);
	const glyf = Buffer.concat([
		new Uint8Array(header.buffer),
		contours,
		pointCounts,
		flags,
		data,
		bbox,
	]);
	const head = new DataView(new ArrayBuffer(54));
	head.setUint32(12, 0x5f0f3cf5);
	const maxp = new DataView(new ArrayBuffer(32));
	maxp.setUint32(0, 0x10000);
	maxp.setUint16(4, count);
	maxp.setUint16(6, points);
	maxp.setUint16(8, 1);
	const compressed = brotliCompressSync(
		Buffer.concat([
			new Uint8Array(head.buffer),
			new Uint8Array(maxp.buffer),
			glyf,
		]),
	);
	const directory = [
		1,
		54,
		4,
		32,
		10,
		...base128(count * (points + 18)),
		...base128(glyf.length),
		11,
		...base128(2 * (count + 1)),
		0,
	];
	const file = new Uint8Array(48 + directory.length + compressed.length);
	const view = new DataView(file.buffer);
	view.setUint32(0, 0x774f4632);
	view.setUint32(4, 0x10000);
	view.setUint32(8, file.length);
	view.setUint16(12, 4);
	view.setUint32(20, compressed.length);
	file.set(directory, 48);
	file.set(compressed, 48 + directory.length);
	return file.buffer;
}

test("WOFF2 short loca can use the final representable word", async () => {
	// 14 header bytes + 3 flag bytes + 12 deltas + 1 pad byte = 30 per glyph.
	const font = await Font.loadAsync(shortLoca(4369));
	expect(font.loca?.isShort).toBe(true);
	expect(font.loca?.offsets.at(-1)).toBe(2 * 0xffff);
	expect(font.getTableRecord(Tags.glyf)?.length).toBe(2 * 0xffff);
	expect(font.getGlyphContours(4368)?.[0]?.at(-1)).toEqual({
		x: 179,
		y: 1,
		onCurve: true,
	});
});

test("WOFF2 rejects a short loca overflow instead of wrapping", async () => {
	await expect(Font.loadAsync(shortLoca(4370))).rejects.toThrow(/loca/);
});

test("WOFF2 splits flag repetitions after 256 points", async () => {
	const font = await Font.loadAsync(shortLoca(1, 258));
	const contour = font.getGlyphContours(0)?.[0];
	expect(contour).toHaveLength(258);
	expect(contour?.at(-1)).toEqual({ x: 257, y: 1, onCurve: true });
});
