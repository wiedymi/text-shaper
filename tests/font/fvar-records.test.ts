import { expect, test } from "bun:test";
import { Reader } from "../../src/font/binary/reader.ts";
import { AxisTags, parseFvar } from "../../src/font/tables/fvar.ts";
import { Face, Font, shape, Tags, UnicodeBuffer } from "../../src/index.ts";

function variationRecords() {
	const data = new DataView(new ArrayBuffer(56), 3);
	const start = 3;
	// One axis with an extended record and one named instance.
	data.setUint16(start, 1);
	data.setUint16(start + 2, 1);
	data.setUint16(start + 4, 16);
	data.setUint16(start + 6, 2);
	data.setUint16(start + 8, 1);
	data.setUint16(start + 10, 22);
	data.setUint16(start + 12, 1);
	data.setUint16(start + 14, 12);
	data.setUint32(start + 16, AxisTags.wght);
	data.setInt32(start + 20, 100 * 65536);
	data.setInt32(start + 24, 400 * 65536);
	data.setInt32(start + 28, 900 * 65536);
	data.setUint16(start + 34, 256);
	data.setUint16(start + 38, 257);
	data.setInt32(start + 42, 700 * 65536);
	data.setUint16(start + 46, 258);
	return { data, start };
}

for (const [field, size, offset] of [
	["axis array overlapping the header", 8, 4],
	["short axis stride", 18, 10],
	["short instance stride", 7, 14],
	["missing final stride bytes", 13, 14],
] as const) {
	test(`fvar rejects ${field} before reading records`, () => {
		const { data, start } = variationRecords();
		data.setUint16(start + offset, size);
		const reader = new Reader(data);
		reader.seek(start);
		expect(() => parseFvar(reader)).toThrow(RangeError);
		expect(reader.offset).toBe(start + 16);
	});
}

test("positioned fvar uses the declared extended strides", () => {
	const { data, start } = variationRecords();
	const reader = new Reader(data);
	reader.seek(start);
	const table = parseFvar(reader);
	expect(table.axes).toEqual([
		{
			tag: AxisTags.wght,
			minValue: 100,
			defaultValue: 400,
			maxValue: 900,
			flags: 0,
			axisNameId: 256,
		},
	]);
	expect(table.instances).toEqual([
		{
			subfamilyNameId: 257,
			flags: 0,
			coordinates: [700],
			postScriptNameId: 258,
		},
	]);
	expect(reader.remaining).toBe(0);
});

test("a font with zero variation axes uses its base instance", async () => {
	const data = await Bun.file(
		new URL("../../docs/public/fonts/Inter-Variable.ttf", import.meta.url),
	).arrayBuffer();
	const original = Font.load(data);
	const id = original.glyphIdForChar("A");
	const advance = original.advanceWidth(id);
	const view = new DataView(data);
	const { offset } = original.getTableRecord(Tags.fvar)!;
	view.setUint16(offset + 8, 0);
	view.setUint16(offset + 12, 0);
	const font = Font.load(data, { eagerTables: [Tags.fvar] });
	const face = new Face(font, { wght: 900 });
	expect(font.hasTable(Tags.fvar)).toBe(true);
	expect(font.hasTable(Tags.avar)).toBe(true);
	expect(font.fvar?.axes).toEqual([]);
	expect(font.isVariable).toBe(false);
	expect(face.isVariable).toBe(false);
	expect(font.avar).toBeNull();
	expect(face.normalizedCoords).toEqual([]);
	expect(() => face.setVariations({ toolong: 1 })).not.toThrow();
	expect(face.getAxisValue("wght")).toBeNull();
	expect(face.advanceWidth(id)).toBe(advance);
	const shaped = shape(face, new UnicodeBuffer().addStr("A"));
	expect(shaped.positions[0]?.xAdvance).toBe(advance);
});
