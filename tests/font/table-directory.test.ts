import { expect, test } from "bun:test";
import { Reader } from "../../src/font/binary/reader.ts";
import { Font } from "../../src/font/font.ts";
import { parseFontDirectory } from "../../src/font/tables/sfnt.ts";
import { Tags, tagToString } from "../../src/types.ts";

function fixture(tags: number[], collection = false) {
	const start = collection ? 16 : 0;
	const payload = start + 12 + tags.length * 16;
	const buffer = new ArrayBuffer(payload + tags.length);
	const view = new DataView(buffer);
	if (collection) {
		view.setUint32(0, 0x74746366);
		view.setUint32(4, 0x10000);
		view.setUint32(8, 1);
		view.setUint32(12, start);
	}
	view.setUint32(start, 0x10000);
	view.setUint16(start + 4, tags.length);
	tags.forEach((tag, i) => {
		const entry = start + 12 + i * 16;
		view.setUint32(entry, tag);
		view.setUint32(entry + 4, 0xffffffff - i);
		view.setUint32(entry + 8, payload + i);
		view.setUint32(entry + 12, 1);
		view.setUint8(payload + i, i + 1);
	});
	return { buffer, view, payload };
}

test("directory lookup preserves zero and unsigned tags, order and duplicate resolution", () => {
	for (const tags of [
		[],
		[0],
		[0xffffffff, Tags.name, 0, Tags.name, Tags.head],
	]) {
		const { buffer } = fixture(tags);
		const font = Font.load(buffer);
		const { tables } = parseFontDirectory(new Reader(buffer));
		expect(font.listTables()).toEqual([...tables.keys()].map(tagToString));
		for (const [tag, record] of tables) {
			expect(font.hasTable(tag)).toBe(true);
			expect(font.getTableReader(tag)?.uint8()).toBe(tags.lastIndexOf(tag) + 1);
			expect(font.getTableRecord(tag)).toEqual(record);
		}
		expect(font.hasTable(Tags.GPOS)).toBe(false);
		expect(font.getTableReader(Tags.GPOS)).toBeNull();
		expect(font.getTableRecord(Tags.GPOS)).toBeUndefined();
	}
});

test("repeated reads and duplicate tags keep outstanding records available", () => {
	const { buffer } = fixture([Tags.head, Tags.name, Tags.head]);
	const font = Font.load(buffer);
	const head = font.getTableRecord(Tags.head)!;
	expect(font.getTableRecord(Tags.head)).toBe(head);
	expect(font.getTableReader(Tags.name)?.uint8()).toBe(2);
	const name = font.getTableRecord(Tags.name)!;
	head.offset = name.offset;
	expect(font.getTableReader(Tags.head)?.uint8()).toBe(2);
	expect(font.getTableRecord(Tags.name)).toBe(name);
});

test("font snapshots the directory but reads payload bytes from the original buffer", () => {
	const { buffer, view, payload } = fixture([Tags.name]);
	const font = Font.load(buffer);
	new Uint8Array(buffer, 12, 16).fill(0);
	view.setUint8(payload, 49);
	expect(font.getTableReader(Tags.name)?.uint8()).toBe(49);
	expect(font.getTableRecord(Tags.name)).toEqual({
		tag: Tags.name,
		checksum: 0xffffffff,
		offset: payload,
		length: 1,
	});
});

test("readers honor edits to the same record and retain absolute TTC offsets", () => {
	const { buffer, payload } = fixture([Tags.head, Tags.name], true);
	const font = Font.load(buffer);
	expect(font.getTableReader(Tags.head)?.uint8()).toBe(1);
	const record = font.getTableRecord(Tags.head)!;
	record.offset = payload + 1;
	expect(font.getTableRecord(Tags.head)).toBe(record);
	const reader = font.getTableReader(Tags.head)!;
	expect(reader.uint8()).toBe(2);
	record.length = 0;
	expect(() => font.getTableReader(Tags.head)?.uint8()).toThrow(RangeError);
});

test("truncated directories and out-of-range payloads fail before access", () => {
	const { buffer, view, payload } = fixture([Tags.name]);
	expect(() => Font.load(buffer.slice(0, payload - 1))).toThrow(RangeError);
	view.setUint32(20, 0xffffffff);
	const font = Font.load(buffer);
	expect(() => font.getTableReader(Tags.name)).toThrow(RangeError);
	expect(font.getTableRecord(Tags.name)?.offset).toBe(0xffffffff);
	expect(() => font.getTableReader(Tags.name)).toThrow(RangeError);
	view.setUint16(4, 0xffff);
	expect(() => Font.load(buffer)).toThrow(RangeError);
});
