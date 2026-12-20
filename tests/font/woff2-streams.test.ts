import { expect, test } from "bun:test";
import { brotliCompressSync } from "node:zlib";
import { woff2ToSfnt } from "../../src/font/woff2.ts";

// Minimal transformed glyf table. Two one-point glyphs surround a composite
// that references the first glyph twice. Only the first component sets bit 8.
function fontWithPrograms(glyphData: number[], instructions: number[]) {
	const streams = [
		[0, 1, 255, 255, 0, 1], // contour counts
		[1, 1], // points per contour
		[11, 11], // positive x deltas
		glyphData, // coordinates and program lengths
		[1, 0x22, 0, 0, 0, 0, 0, 2, 0, 0, 1, 0], // components
		[0x40, 0, 0, 0, 0, 42, 0, 0, 0, 43, 0, 0], // bbox
		instructions,
	];
	const payload = streams.flat();
	const glyf = new Uint8Array(36 + payload.length);
	const header = new DataView(glyf.buffer);
	header.setUint16(4, 3);
	streams.forEach((bytes, i) => header.setUint32(8 + 4 * i, bytes.length));
	glyf.set(payload, 36);

	const head = new Uint8Array(54);
	const maxp = [0, 0, 0x50, 0, 0, 3];
	const compressed = brotliCompressSync(
		Uint8Array.from([...head, ...maxp, ...glyf]),
	);
	const directory = [1, 54, 4, 6, 10, 68, glyf.length, 11, 8, 0];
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

test("WOFF2 keeps each glyph's program aligned with its own outline", async () => {
	// Use a three-byte 255UInt16 to encode the composite's two-byte program.
	const sfnt = await woff2ToSfnt(
		fontWithPrograms([42, 1, 253, 0, 2, 93, 1], [0, 1, 0, 1]),
	);
	const view = new DataView(sfnt);
	const glyf = view.getUint32(12 + 2 * 16 + 8);
	const loca = view.getUint32(12 + 3 * 16 + 8);
	const offset = (i: number) => glyf + 2 * view.getUint16(loca + i * 2);
	expect([...new Uint8Array(sfnt, offset(0) + 12, 3)]).toEqual([0, 1, 0]);
	expect([...new Uint8Array(sfnt, offset(1) + 22, 4)]).toEqual([0, 2, 1, 0]);
	expect(view.getInt16(offset(2) + 2)).toBe(93);
	expect([...new Uint8Array(sfnt, offset(2) + 12, 3)]).toEqual([0, 1, 1]);
});

test("WOFF2 rejects a program longer than the available instruction data", async () => {
	await expect(
		woff2ToSfnt(fontWithPrograms([42, 1, 3, 93, 1], [0, 1])),
	).rejects.toThrow(/instruction/i);
});

test("WOFF2 rejects a truncated composite program length", async () => {
	await expect(
		woff2ToSfnt(fontWithPrograms([42, 1, 253, 0], [0])),
	).rejects.toThrow(/instruction length/i);
});
