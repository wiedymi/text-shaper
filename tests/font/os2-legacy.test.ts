import { expect, test } from "bun:test";
import {
	Font,
	getGlyphPathAtSize,
	parseOs2,
	Reader,
	Tags,
} from "../../src/index.ts";

test("reads an OS/2 version 0 table that ends at the character range", () => {
	const backingOffset = 7;
	const cursor = 5;
	const data = new ArrayBuffer(backingOffset + cursor + 78);
	const view = new DataView(data, backingOffset + cursor);
	view.setUint16(4, 700);
	view.setUint16(66, 0x017f);
	view.setInt16(68, 12345);
	const reader = new Reader(new DataView(data, backingOffset, cursor + 68));
	reader.seek(cursor);

	const table = parseOs2(reader);
	expect(table.usWeightClass).toBe(700);
	expect(table.usLastCharIndex).toBe(0x017f);
	expect(table.sTypoAscender).toBe(0);
	expect(table.sTypoDescender).toBe(0);
	expect(table.sTypoLineGap).toBe(0);
	expect(table.usWinAscent).toBe(0);
	expect(table.usWinDescent).toBe(0);
	expect(reader.remaining).toBe(0);

	const truncated = new Reader(view, 0, 70);
	expect(() => parseOs2(truncated)).toThrow(RangeError);
	view.setUint16(0, 1);
	expect(() => parseOs2(new Reader(view, 0, 68))).toThrow(RangeError);
});

test("loads a font with a short OS/2 table and uses its horizontal line metrics", async () => {
	const bytes = await Bun.file(
		"tests/fixtures/NotoSansCoptic-Regular.ttf",
	).arrayBuffer();
	const control = Font.load(bytes);
	const controlOs2 = control.os2!;
	const { offset } = control.getTableRecord(Tags.OS2)!;
	const file = new DataView(bytes);
	for (let i = 0; i < file.getUint16(4); i++) {
		const entry = 12 + 16 * i;
		if (file.getUint32(entry) === Tags.OS2) {
			file.setUint32(entry + 12, 68);
			break;
		}
	}
	file.setUint16(offset, 0);
	// This glyph-path size mode uses hhea when no Windows metrics are present.
	controlOs2.usWinAscent = 0;
	controlOs2.usWinDescent = 0;

	const lazy = Font.load(bytes);
	const eager = Font.load(bytes, { eagerTables: [Tags.OS2] });
	expect(eager.os2).toEqual(lazy.os2);
	expect(lazy.os2).toMatchObject({
		version: 0,
		usWeightClass: controlOs2.usWeightClass,
		achVendID: controlOs2.achVendID,
		usLastCharIndex: controlOs2.usLastCharIndex,
		sTypoAscender: control.ascender,
		sTypoDescender: control.descender,
		sTypoLineGap: control.lineGap,
		usWinAscent: 0,
		usWinDescent: 0,
	});
	expect(lazy.os2).toBe(lazy.os2);
	const glyph = control.glyphIdForChar("Ⲁ");
	expect(glyph).toBeGreaterThan(0);
	expect(getGlyphPathAtSize(lazy, glyph, 32, "freetype-real-dim")).toEqual(
		getGlyphPathAtSize(control, glyph, 32, "freetype-real-dim"),
	);
});
