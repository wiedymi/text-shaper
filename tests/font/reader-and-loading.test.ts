import { expect, test } from "bun:test";
import { Reader } from "../../src/font/binary/reader.ts";
import { Font } from "../../src/font/font.ts";
import { parseTtcHeader } from "../../src/font/ttc.ts";
import { Tags } from "../../src/types.ts";

test("LONGDATETIME reads signed 64-bit dates before the 1904 epoch", () => {
	const reader = new Reader(new Uint8Array(8).fill(255).buffer);
	expect(reader.longDateTime()).toBe(-1n);
});

test("a truncated LONGDATETIME does not consume its high word", () => {
	const reader = new Reader(new ArrayBuffer(7));
	expect(() => reader.longDateTime()).toThrow(RangeError);
	expect(reader.offset).toBe(0);
});

test("UTF-16BE rejects a partial code unit without stealing the next field", () => {
	const reader = new Reader(Uint8Array.of(0, 65, 0, 66).buffer);
	expect(() => reader.utf16be(3)).toThrow(RangeError);
	expect(reader.offset).toBe(0);
});

test("UTF-16BE reads long strings and preserves a split surrogate pair", () => {
	const text = `${"字".repeat(8191)}🌏${"a".repeat(1 << 20)}`;
	const data = new DataView(new ArrayBuffer(text.length * 2 + 1));
	for (let i = 0; i < text.length; i++)
		data.setUint16(i * 2, text.charCodeAt(i));
	const reader = new Reader(data);
	expect(reader.utf16be(text.length * 2)).toBe(text);
	expect(reader.remaining).toBe(1);
});

test("TTC v2 reads the signature length before its offset", () => {
	const view = new DataView(new ArrayBuffer(80));
	[0x74746366, 0x20000, 1, 28, 0x44534947, 16, 64].forEach((value, i) =>
		view.setUint32(i * 4, value),
	);
	const header = parseTtcHeader(view.buffer);
	expect([header.dsigLength, header.dsigOffset]).toEqual([16, 64]);
});

test("short non-collection buffers return null from Font.collection", () => {
	for (let size = 0; size < 4; size++)
		expect(Font.collection(new ArrayBuffer(size))).toBeNull();
});

test("eagerTables parses only the requested font tables at load time", async () => {
	const buffer = await Bun.file(
		"tests/fixtures/NotoSansCoptic-Regular.ttf",
	).arrayBuffer();
	const lazy = Font.load(buffer);
	const eager = Font.load(buffer, { eagerTables: [Tags.head, Tags.GSUB] });
	const expected = lazy.head.unitsPerEm;
	const view = new DataView(buffer);
	view.setUint16(lazy.getTableRecord(Tags.head)!.offset + 18, expected + 1);
	view.setUint16(lazy.getTableRecord(Tags.maxp)!.offset + 4, 70);
	expect(eager.unitsPerEm).toBe(expected);
	expect(eager.numGlyphs).toBe(70);
	expect(Font.load(buffer).unitsPerEm).toBe(expected + 1);
});

test("string reads reject invalid lengths before reading", () => {
	for (const length of [-1, 1.5, Number.NaN, 6]) {
		for (const method of ["ascii", "utf16be"] as const) {
			const reader = new Reader(new ArrayBuffer(4));
			expect(() => reader[method](length)).toThrow();
			expect(reader.offset).toBe(0);
		}
	}
});
