import { expect, test } from "bun:test";
import { brotliCompressSync } from "node:zlib";
import { Font } from "../../src/font/font.ts";

const base = await Bun.file("tests/fixtures/Inter-Regular.woff2").bytes();
const xml = '<metadata version="1.0"><uniqueid id="Text"/></metadata>';
const metadata = brotliCompressSync(Buffer.from(xml));

function withBlocks(meta: boolean, priv: boolean) {
	const end = base.length + (meta ? metadata.length : 0);
	const privateStart = Math.ceil(end / 4) * 4;
	const file = new Uint8Array(priv ? privateStart + 3 : end);
	file.set(base);
	const view = new DataView(file.buffer);
	view.setUint32(8, file.length);
	if (meta) {
		view.setUint32(28, base.length);
		view.setUint32(32, metadata.length);
		view.setUint32(36, xml.length);
		file.set(metadata, base.length);
	}
	if (priv) {
		view.setUint32(40, privateStart);
		view.setUint32(44, 3);
		file.set([1, 2, 3], privateStart);
	}
	return view;
}

test("WOFF2 accepts aligned optional blocks and ignores advisory sizes", async () => {
	for (const meta of [false, true]) {
		for (const priv of [false, true]) {
			const view = withBlocks(meta, priv);
			view.setUint16(14, 1); // Reserved values must not cause rejection.
			view.setUint32(16, 1); // Reconstructed sfnt size is only a hint.
			expect((await Font.loadAsync(view.buffer)).numGlyphs).toBe(2937);
		}
	}
});

for (const [problem, change] of [
	["incorrect file length", (v: DataView) => v.setUint32(8, v.byteLength - 1)],
	[
		"metadata inside compressed data",
		(v: DataView) => v.setUint32(28, base.length - 4),
	],
	[
		"private data inside metadata",
		(v: DataView) => v.setUint32(40, v.getUint32(40) - 4),
	],
	["metadata past EOF", (v: DataView) => v.setUint32(32, v.byteLength)],
	["private data past EOF", (v: DataView) => v.setUint32(44, 4)],
	["bytes after private data", (v: DataView) => v.setUint32(44, 2)],
	[
		"gap before private data",
		(v: DataView) => v.setUint32(32, metadata.length - 4),
	],
] as const) {
	test(`WOFF2 rejects ${problem}`, async () => {
		const view = withBlocks(true, true);
		change(view);
		await expect(
			Font.loadAsync(view.buffer).then((f) => f.numGlyphs),
		).rejects.toThrow(/WOFF2/);
	});
}

test("WOFF2 rejects an undeclared suffix after compressed data", async () => {
	const view = withBlocks(false, true);
	view.setUint32(40, 0);
	view.setUint32(44, 0);
	await expect(
		Font.loadAsync(view.buffer).then((f) => f.numGlyphs),
	).rejects.toThrow(/WOFF2/);
});

test("WOFF2 rejects nonzero padding before private data", async () => {
	const view = withBlocks(true, true);
	const pad = view.getUint32(40) - 1;
	view.setUint32(32, pad - base.length);
	view.setUint8(pad, 1);
	await expect(
		Font.loadAsync(view.buffer).then((f) => f.numGlyphs),
	).rejects.toThrow(/WOFF2/);
});
