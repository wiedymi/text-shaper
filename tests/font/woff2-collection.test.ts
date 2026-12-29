import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { Font } from "../../src/index.ts";

function collection(version: number, secondLoca = 7): ArrayBuffer {
	const head = new Uint8Array(54);
	const headView = new DataView(head.buffer);
	headView.setUint32(12, 0x5f0f3cf5);
	headView.setUint16(18, 1000);
	const maxp = new Uint8Array(32);
	new DataView(maxp.buffer).setUint32(0, 0x00010000);
	new DataView(maxp.buffer).setUint16(4, 1);
	const hhea = new Uint8Array(36);
	new DataView(hhea.buffer).setUint32(0, 0x00010000);
	hhea[35] = 1;

	function outline(x: number) {
		const streams = [[0, 1], [1], [11], [x, 0], [], [0, 0, 0, 0], []];
		const glyf = new Uint8Array(36 + streams.flat().length);
		const view = new DataView(glyf.buffer);
		view.setUint16(4, 1);
		streams.forEach((stream, i) => view.setUint32(8 + i * 4, stream.length));
		glyf.set(streams.flat(), 36);
		return glyf;
	}
	const first = outline(10);
	const second = outline(35);
	const directory = [
		1, 54, 4, 32, 2, 36, // Shared head, maxp and hhea.
		10, 16, first.length, 11, 4, 0, 0x43, 4, 3, // First glyf, loca, hmtx.
		10, 16, second.length, 11, 4, 0, 0x43, 4, 3, // Second glyf, loca, hmtx.
	];
	const faces = [
		0, version, 0, 0, 2, // Collection version and font count.
		6, 0, 1, 0, 0, 0, 1, 2, 3, 4, 5,
		6, 0, 1, 0, 0, 0, 1, 2, 6, secondLoca, 8,
	];
	const data = brotliCompressSync(
		Buffer.concat([
			head,
			maxp,
			hhea,
			first,
			Uint8Array.of(3, 1, 244),
			second,
			Uint8Array.of(3, 2, 88),
		]),
	);
	const bytes = new Uint8Array(
		48 + directory.length + faces.length + data.length,
	);
	const header = new DataView(bytes.buffer);
	header.setUint32(0, 0x774f4632);
	header.setUint32(4, 0x74746366);
	header.setUint32(8, bytes.length);
	header.setUint16(12, 9);
	header.setUint32(20, data.length);
	bytes.set(directory, 48);
	bytes.set(faces, 48 + directory.length);
	bytes.set(data, 48 + directory.length + faces.length);
	return bytes.buffer;
}

for (const version of [1, 2]) {
	test(`WOFF2 collection version ${version} selects the indexed outlines and metrics`, async () => {
		const bytes = collection(version);
		const [first, second] = await Promise.all([
			Font.loadAsync(bytes),
			Font.loadAsync(bytes, { collectionIndex: 1 }),
		]);
		expect(first.getGlyphBounds(0)?.xMin).toBe(10);
		expect(second.getGlyphBounds(0)?.xMin).toBe(35);
		expect([first.leftSideBearing(0), first.advanceWidth(0)]).toEqual([
			10, 500,
		]);
		expect([second.leftSideBearing(0), second.advanceWidth(0)]).toEqual([
			35, 600,
		]);
	});
}

test("WOFF2 collections support indexed URL and file loads", async () => {
	const bytes = collection(1);
	const url = `data:font/woff2;base64,${Buffer.from(bytes).toString("base64")}`;
	const dir = await mkdtemp(join(tmpdir(), "text-shaper-woff2-"));
	try {
		const path = join(dir, "collection.woff2");
		await Bun.write(path, bytes);
		const options = { collectionIndex: 1 };
		const [fromURL, fromFile] = await Promise.all([
			Font.fromURL(url, options),
			Font.fromFile(path, options),
		]);
		expect(fromURL.advanceWidth(0)).toBe(600);
		expect(fromFile.getGlyphBounds(0)?.xMin).toBe(35);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("WOFF2 collections reject invalid indices", async () => {
	const bytes = collection(1);
	for (const collectionIndex of [-1, 0.5, 2]) {
		await expect(Font.loadAsync(bytes, { collectionIndex })).rejects.toThrow(
			/TTC collection index/,
		);
	}
});

test("WOFF2 collections keep glyf and loca table pairs together", async () => {
	await expect(Font.loadAsync(collection(1, 4))).rejects.toThrow(
		/collection glyf and loca/,
	);
});
