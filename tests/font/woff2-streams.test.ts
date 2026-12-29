import { expect, test } from "bun:test";
import { brotliCompressSync } from "node:zlib";
import { Font } from "../../src/font/font.ts";
import { woff2ToSfnt } from "../../src/font/woff2.ts";
import { Tags } from "../../src/types.ts";

// Minimal transformed glyf table. Two one-point glyphs surround a composite
// that references the first glyph twice. Only the first component sets bit 8.
function fontWithPrograms(
	glyphData: number[],
	instructions: number[],
	options: {
		hmtx?: number[];
		overlap?: boolean;
		extraByte?: boolean;
		flags?: number[];
		components?: number[];
		emptyFirst?: boolean;
		bbox?: number[];
	} = {},
) {
	const streams = [
		[0, options.emptyFirst ? 0 : 1, 255, 255, 0, 1], // contour counts
		options.emptyFirst ? [1] : [1, 1], // points per contour
		options.flags ?? [11, 11], // positive x deltas
		glyphData, // coordinates and program lengths
		options.components ?? [1, 0x22, 0, 0, 0, 0, 0, 2, 0, 0, 1, 0],
		options.bbox ?? [0x40, 0, 0, 0, 0, 42, 0, 0, 0, 43, 0, 0],
		instructions,
	];
	const payload = streams.flat();
	const glyf = new Uint8Array(36 + payload.length + (options.overlap ? 1 : 0));
	const header = new DataView(glyf.buffer);
	if (options.overlap) {
		header.setUint16(2, 1);
		glyf[glyf.length - 1] = 0x80;
	}
	header.setUint16(4, 3);
	streams.forEach((bytes, i) => header.setUint32(8 + 4 * i, bytes.length));
	glyf.set(payload, 36);

	const head = new Uint8Array(54);
	new DataView(head.buffer).setUint32(12, 0x5f0f3cf5);
	const maxp = [0, 0, 0x50, 0, 0, 3];
	const directory = [1, 54, 4, 6, 10, 68, glyf.length, 11, 8, 0];
	const data = [...head, ...maxp, ...glyf];
	if (options.hmtx) {
		directory.push(2, 36, 0x43, 10, options.hmtx.length);
		data.push(...new Uint8Array(35), 2, ...options.hmtx);
	}
	if (options.extraByte) data.push(0);
	const compressed = brotliCompressSync(Uint8Array.from(data));
	const file = new Uint8Array(48 + directory.length + compressed.length);
	const view = new DataView(file.buffer);
	view.setUint32(0, 0x774f4632);
	view.setUint32(4, 0x10000);
	view.setUint32(8, file.length);
	view.setUint16(12, options.hmtx ? 6 : 4);
	view.setUint32(20, compressed.length);
	file.set(directory, 48);
	file.set(compressed, 48 + directory.length);
	return file.buffer;
}

test("WOFF2 stream order does not determine the sfnt directory order", async () => {
	const file = fontWithPrograms([42, 0, 0, 93, 0], [], {
		hmtx: [3, 1, 244, 2, 88],
	});
	const font = await Font.loadAsync(file);
	expect(font.listTables()).toEqual([
		"glyf",
		"head",
		"hhea",
		"hmtx",
		"loca",
		"maxp",
	]);
	expect(font.leftSideBearing(2)).toBe(93);
});

test("WOFF2 keeps each glyph's program aligned with its own outline", async () => {
	// Use a three-byte 255UInt16 to encode the composite's two-byte program.
	const sfnt = await woff2ToSfnt(
		fontWithPrograms([42, 1, 253, 0, 2, 93, 1], [0, 1, 0, 1]),
	);
	const view = new DataView(sfnt);
	const font = Font.load(sfnt);
	const glyf = font.getTableRecord(Tags.glyf)!.offset;
	const loca = font.getTableRecord(Tags.loca)!.offset;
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

test("Inter WOFF2 reconstruction has the required whole-font checksum", async () => {
	const data = await Bun.file("tests/fixtures/Inter-Regular.woff2").arrayBuffer();
	const view = new DataView(await woff2ToSfnt(data));
	let sum = 0;
	for (let i = 0; i < view.byteLength; i += 4) sum = (sum + view.getUint32(i)) >>> 0;
	expect(sum).toBe(0xb1b0afba);
});

test("WOFF2 reconstructs transformed hmtx from advances and glyph xMin values", async () => {
	for (const [flags, ...lsbs] of [[3], [1, 255, 253], [2, 0, 1, 0, 2]]) {
		const hmtx = [flags!, 1, 244, 2, 88, ...lsbs];
		const font = await Font.loadAsync(fontWithPrograms([42, 0, 0, 93, 0], [], { hmtx }));
		expect([0, 1, 2].map((g) => font.advanceWidth(g))).toEqual([500, 600, 600]);
		expect([0, 1, 2].map((g) => font.leftSideBearing(g))).toEqual(
			flags === 1 ? [42, 42, -3] : flags === 2 ? [1, 2, 93] : [42, 42, 93],
		);
	}
});

test("WOFF2 restores the simple overlap flag on the correct glyph", async () => {
	const file = fontWithPrograms([42, 0, 0, 93, 0], [], { overlap: true });
	const view = new DataView(await woff2ToSfnt(file));
	const font = Font.load(view.buffer);
	const glyf = font.getTableRecord(Tags.glyf)!.offset;
	const loca = font.getTableRecord(Tags.loca)!.offset;
	expect(view.getUint8(glyf + 14) & 0x40).toBe(0x40);
	expect(view.getUint8(glyf + view.getUint16(loca + 4) * 2 + 14) & 0x40).toBe(0);
});

test("the glyph parser reads instructions signalled by any composite component", async () => {
	const font = await Font.loadAsync(fontWithPrograms([42, 0, 2, 93, 0], [0xb0, 1]));
	const glyph = font.getGlyph(1);
	expect(glyph?.type === "composite" && [...glyph.instructions]).toEqual([0xb0, 1]);
});

test("WOFF2 rejects undeclared decompressed bytes", async () => {
	const file = fontWithPrograms([42, 0, 0, 93, 0], [], { extraByte: true });
	await expect(woff2ToSfnt(file)).rejects.toThrow();
});

test("WOFF2 rejects missing point flags", async () => {
	const file = fontWithPrograms([42, 0, 0, 93, 0], [], { flags: [11] });
	await expect(woff2ToSfnt(file)).rejects.toThrow();
});

test("WOFF2 rejects explicit bounds on an empty glyph before a composite", async () => {
	const options = {
		emptyFirst: true,
		flags: [11],
		components: [1, 2, 0, 2, 0, 0], // reference the last glyph
		hmtx: [3, 1, 244, 2, 88],
	};
	const bounds = [0, 93, 0, 0, 0, 93, 0, 0];
	const valid = fontWithPrograms([0, 93, 0], [], {
		...options,
		bbox: [0x40, 0, 0, 0, ...bounds],
	});
	expect((await Font.loadAsync(valid)).leftSideBearing(1)).toBe(93);
	const invalid = fontWithPrograms([0, 93, 0], [], {
		...options,
		bbox: [0xc0, 0, 0, 0, 0, 7, 0, 0, 0, 8, 0, 0, ...bounds],
	});
	await expect(Font.loadAsync(invalid)).rejects.toThrow(/bounding box/i);
});

test("WOFF2 rejects truncated component arguments", async () => {
	const file = fontWithPrograms([42, 0, 0, 93, 0], [], { components: [1, 2, 0, 0, 0] });
	await expect(woff2ToSfnt(file)).rejects.toThrow();
});

test("WOFF2 rejects an inconsistent transformed loca length", async () => {
	const file = fontWithPrograms([42, 0, 0, 93, 0], []);
	new Uint8Array(file)[56] = 6; // Three glyphs need four short offsets.
	await expect(woff2ToSfnt(file)).rejects.toThrow(/loca/);
});

test("WOFF2 cannot pair a transformed glyf with an untransformed loca", async () => {
	const file = fontWithPrograms([42, 0, 0, 93, 0], []);
	// A null transform has no separate transform-length field.
	const view = new Uint8Array(file);
	view[55] = 0xcb;
	view[56] = 0;
	const shortened = Uint8Array.from([...view.slice(0, 57), ...view.slice(58)]);
	new DataView(shortened.buffer).setUint32(8, shortened.length);
	await expect(woff2ToSfnt(shortened.buffer)).rejects.toThrow(/loca/);
});
