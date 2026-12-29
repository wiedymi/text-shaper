import { expect, test } from "bun:test";
import { UnicodeBuffer } from "../../../src/buffer/unicode-buffer.ts";
import { Reader } from "../../../src/font/binary/reader.ts";
import { Font } from "../../../src/font/font.ts";
import { getGlyphId, readCmap } from "../../../src/font/tables/cmap.ts";
import { feature } from "../../../src/shaper/features.ts";
import { releaseBuffer, shape } from "../../../src/shaper/shaper.ts";
import { Tags } from "../../../src/types.ts";

function encoding(
	view: DataView,
	index: number,
	platform: number,
	id: number,
	offset: number,
) {
	const pos = 4 + index * 8;
	view.setUint16(pos, platform);
	view.setUint16(pos + 2, id);
	view.setUint32(pos + 4, offset);
}

function group(
	view: DataView,
	offset: number,
	format: number,
	start: number,
	end: number,
	id: number,
) {
	view.setUint16(offset, format);
	view.setUint32(offset + 4, 28);
	view.setUint32(offset + 12, 1);
	view.setUint32(offset + 16, start);
	view.setUint32(offset + 20, end);
	view.setUint32(offset + 24, id);
}

test("legacy Unicode mappings take precedence over Mac Roman byte codes", () => {
	// In Big Caslon, Mac Roman maps 0xA0 to a dagger and Unicode U+00A0 to a space.
	const view = new DataView(new ArrayBuffer(310));
	view.setUint16(2, 2);
	encoding(view, 0, 0, 1, 20);
	encoding(view, 1, 1, 0, 48);
	group(view, 20, 12, 160, 160, 176);
	view.setUint16(50, 262);
	view.setUint8(54 + 160, 134);
	expect(getGlyphId(readCmap(new Reader(view)), 160)).toBe(176);
});

test("format 13 maps every character in a range to one glyph before and after exposing groups", () => {
	const view = new DataView(new ArrayBuffer(40));
	view.setUint16(2, 1);
	encoding(view, 0, 0, 6, 12);
	group(view, 12, 13, 0x20000, 0x2a6df, 9);
	const table = readCmap(new Reader(view));
	expect(getGlyphId(table, 0x20013)).toBe(9);
	expect(getGlyphId(table, 0x2a6df)).toBe(9);
	expect(getGlyphId(table, 0x2a6e0)).toBe(0);
	const subtable = table.bestSubtable!;
	if (!("groups" in subtable)) throw new Error("expected grouped cmap");
	subtable.groups[0]!.startGlyphId = 21;
	expect(getGlyphId(table, 0x20013)).toBe(21);
});

test("Mac Roman fallback translates Unicode before indexing a byte map", () => {
	const view = new DataView(new ArrayBuffer(274));
	view.setUint16(2, 1);
	encoding(view, 0, 1, 0, 12);
	view.setUint16(14, 262);
	const bytes = new Uint8Array(view.buffer, 18);
	bytes[0x41] = 34;
	bytes[0x80] = 123; // Ä
	bytes[0xa0] = 203; // Dagger
	bytes[0xca] = 96; // Non-breaking space
	bytes[0xd2] = 200; // Left double quote
	const table = readCmap(new Reader(view));
	expect(getGlyphId(table, 0x201c)).toBe(200);
	expect(getGlyphId(table, 0x00a0)).toBe(96);
	expect(getGlyphId(table, 0x2020)).toBe(203);
	expect(getGlyphId(table, 0x00c4)).toBe(123);
	expect(getGlyphId(table, 0x41)).toBe(34);
	expect(getGlyphId(table, 0x80)).toBe(0);
	expect(getGlyphId(table, 0x100c4)).toBe(0);
	const raw = table.subtables.get("1-0");
	if (raw?.format !== 0) throw new Error("expected a byte map");
	expect(raw.lookup(0xd2)).toBe(200);
	raw.glyphIdArray[0xd2] = 19;
	expect(getGlyphId(table, 0x201c)).toBe(19);
});

test("replacing the Macintosh byte map updates raw and Unicode lookups", () => {
	const view = new DataView(new ArrayBuffer(274));
	view.setUint16(2, 1);
	encoding(view, 0, 1, 0, 12);
	view.setUint16(14, 262);
	view.setUint8(18 + 0xd2, 200);
	const table = readCmap(new Reader(view));
	const raw = table.subtables.get("1-0");
	const selected = table.bestSubtable;
	if (raw?.format !== 0 || selected?.format !== 0)
		throw new Error("expected a byte map");
	const lookup = raw.lookup;
	expect(lookup(0xd2)).toBe(200);
	expect(getGlyphId(table, 0x201c)).toBe(200);

	raw.glyphIdArray = new Uint8Array(256);
	raw.glyphIdArray[0xd2] = 23;
	expect(lookup(0xd2)).toBe(23);
	expect(getGlyphId(table, 0x201c)).toBe(23);
	expect(selected.glyphIdArray).toBe(raw.glyphIdArray);

	const replacement = new Uint8Array(256);
	replacement[0xd2] = 65;
	selected.glyphIdArray = replacement;
	expect(raw.glyphIdArray).toBe(replacement);
	expect(lookup(0xd2)).toBe(65);
	expect(getGlyphId(table, 0x201c)).toBe(65);

	Object.freeze(raw);
	expect(() => {
		selected.glyphIdArray = new Uint8Array(256);
	}).toThrow(TypeError);
	expect(getGlyphId(table, 0x201c)).toBe(65);
});

test("replacing variation selector records changes subsequent shaping", async () => {
	const font = await Font.fromFile(
		"tests/fixtures/variation-selector-substitution.ttf",
		{ eagerTables: [Tags.cmap] },
	);
	const subtable = font.cmap.subtables.get("0-5");
	if (subtable?.format !== 14) throw new Error("expected a variation map");
	const lookup = subtable.lookupVariation;
	const input = new UnicodeBuffer().addStr("A\ufe0f");
	const options = { features: [feature("ccmp", false)] };
	const ids = () => {
		const output = shape(font, input, options);
		const result = output.glyphIds();
		releaseBuffer(output);
		return result;
	};
	expect(lookup(0x41, 0xfe0f)).toBe(5);
	expect(ids()).toEqual([5]);

	subtable.varSelectorRecords = [
		{
			varSelector: 0xfe0f,
			defaultUVS: null,
			nonDefaultUVS: [{ unicodeValue: 0x41, glyphId: 3 }],
		},
	];
	expect(lookup(0x41, 0xfe0f)).toBe(3);
	expect(ids()).toEqual([3]);

	subtable.varSelectorRecords = [];
	expect(lookup(0x41, 0xfe0f)).toBeUndefined();
	expect(ids()).toEqual([font.glyphId(0x41)]);
});

test.each(["copied", "derived"] as const)(
	"%s variation selector maps use their own records",
	async (kind) => {
		const font = await Font.fromFile(
			"tests/fixtures/variation-selector-substitution.ttf",
			{ eagerTables: [Tags.cmap] },
		);
		const original = font.cmap.subtables.get("0-5");
		if (original?.format !== 14) throw new Error("expected a variation map");
		const alternate: typeof original =
			kind === "copied" ? { ...original } : Object.create(original);
		alternate.varSelectorRecords = [
			{
				varSelector: 0xfe0e,
				defaultUVS: [{ startUnicodeValue: 0x41, additionalCount: 0 }],
				nonDefaultUVS: null,
			},
			{
				varSelector: 0xfe0f,
				defaultUVS: null,
				nonDefaultUVS: [{ unicodeValue: 0x41, glyphId: 3 }],
			},
		];
		const originalLookup = original.lookupVariation;
		expect(originalLookup(0x41, 0xfe0f)).toBe(5);
		expect(alternate.lookupVariation(0x41, 0xfe0f)).toBe(3);
		expect(alternate.lookupVariation(0x41, 0xfe0e)).toBe("default");

		const input = new UnicodeBuffer().addStr("A\ufe0f");
		const options = { features: [feature("ccmp", false)] };
		const shapeIds = () => {
			const output = shape(font, input, options);
			const ids = output.glyphIds();
			releaseBuffer(output);
			return ids;
		};
		expect(shapeIds()).toEqual([5]);
		font.cmap.subtables.set("0-5", alternate);
		expect(shapeIds()).toEqual([3]);
		font.cmap.subtables.set("0-5", original);
		expect(shapeIds()).toEqual([5]);
	},
);

for (const [language, byte, codePoint, wrongCodePoint, name] of [
	[18, 0xde, 0x015e, 0xfb01, "Turkish"],
	[31, 0xde, 0x00de, 0xfb01, "Faroese"],
	[37, 0xe8, 0x00cb, 0x0164, "Albanian"],
	[41, 0xc8, 0x010c, 0x00bb, "Slovenian"],
] as const) {
	test.each([0, 4, 12, 13])(
		`Macintosh cmap format %i uses the ${name} byte map`,
		(format) => {
			const view = new DataView(new ArrayBuffer(274));
			view.setUint16(2, 1);
			encoding(view, 0, 1, 0, 12);
			if (format === 0) {
				view.setUint16(14, 262);
				view.setUint16(16, language);
				view.setUint8(18 + byte, 181);
			} else if (format === 4) {
				const words = [
					4, 32, language, 4, 4, 1, 0, byte, 0xffff, 0, byte, 0xffff,
					181 - byte, 1, 0, 0,
				];
				words.forEach((word, index) => view.setUint16(12 + index * 2, word));
			} else {
				group(view, 12, format, byte, byte, 181);
				view.setUint32(20, language);
			}

			const table = readCmap(new Reader(view));
			const raw = table.subtables.get("1-0");
			expect(raw?.lookup(byte)).toBe(181);
			expect(getGlyphId(table, codePoint)).toBe(181);
			expect(getGlyphId(table, wrongCodePoint)).toBe(0);
			if (raw?.format === 0) {
				raw.glyphIdArray[byte] = 23;
				expect(getGlyphId(table, codePoint)).toBe(23);
			}
		},
	);
}

function symbolMap() {
	// A Macintosh byte map and a Windows Symbol format 4 map, as in Webdings.
	const view = new DataView(new ArrayBuffer(322));
	view.setUint16(2, 2);
	encoding(view, 0, 1, 0, 20);
	encoding(view, 1, 3, 0, 282);
	view.setUint16(22, 262);
	view.setUint8(26 + 65, 36);
	const words = [
		4,
		40,
		0,
		6,
		4,
		1,
		2,
		66,
		0xf042,
		0xffff,
		0,
		66,
		0xf041,
		0xffff,
		8 - 66,
		36 - 0xf041,
		1,
		0,
		0,
		0,
	];
	words.forEach((word, i) => view.setUint16(282 + 2 * i, word));
	return readCmap(new Reader(view));
}

test("Windows Symbol mappings expose private-use glyphs and preserve low codes", () => {
	const table = symbolMap();
	expect(getGlyphId(table, 0xf041)).toBe(36);
	expect(getGlyphId(table, 0x41)).toBe(36);
	expect(getGlyphId(table, 0xf042)).toBe(37);
	expect(getGlyphId(table, 0x42)).toBe(8); // Direct mapping wins over alias.
	expect(getGlyphId(table, 0x141)).toBe(0);
	const raw = table.subtables.get("3-0");
	if (raw?.format !== 4) throw new Error("expected a segment map");
	expect(raw.lookup(0x41)).toBeUndefined();
	raw.idDeltas[1] = 17 - 0xf041;
	expect(getGlyphId(table, 0xf041)).toBe(17);
	expect(getGlyphId(table, 0x41)).toBe(17);
});

function symbolSegments(
	segments: [start: number, end: number, delta: number, offset: number][],
	glyphs: number[],
) {
	const count = segments.length;
	const entrySelector = Math.floor(Math.log2(count));
	const searchRange = 2 << entrySelector;
	const length = 16 + 8 * count + 2 * glyphs.length;
	const view = new DataView(new ArrayBuffer(12 + length));
	view.setUint16(2, 1);
	encoding(view, 0, 3, 0, 12);
	const words = [
		4,
		length,
		0,
		count * 2,
		searchRange,
		entrySelector,
		count * 2 - searchRange,
		...segments.map((row) => row[1]),
		0,
		...segments.map((row) => row[0]),
		...segments.map((row) => row[2]),
		...segments.map((row) => row[3]),
		...glyphs,
	];
	words.forEach((word, i) => view.setUint16(12 + 2 * i, word));
	return readCmap(new Reader(view));
}

test("replacing format 4 segment columns uses the updated count in both cmap views", () => {
	const sentinel: [number, number, number, number] = [0xffff, 0xffff, 1, 0];
	const table = symbolSegments([[0xf041, 0xf041, 0, 4], sentinel], [7]);
	const longer = symbolSegments(
		[
			[0xf041, 0xf041, 2, 8],
			[0xf043, 0xf043, 11 - 0xf043, 0],
			[0xf045, 0xf046, 3, 6],
			sentinel,
		],
		[11, 0, 19],
	);
	const shorter = symbolSegments([[0xf043, 0xf044, 1, 4], sentinel], [22, 3]);
	const raw = table.subtables.get("3-0");
	const selected = table.bestSubtable;
	if (raw?.format !== 4 || selected?.format !== 4)
		throw new Error("expected a segment map");
	const lookup = raw.lookup;
	for (let i = 0; i < 20; i++) expect(lookup(0xf041)).toBe(7);
	expect(getGlyphId(table, 0x41)).toBe(7);

	for (const [edit, reference] of [[selected, longer], [raw, shorter]] as const) {
		const replacement = reference.subtables.get("3-0");
		if (replacement?.format !== 4) throw new Error("expected a segment map");
		edit.endCodes = replacement.endCodes;
		edit.startCodes = replacement.startCodes;
		edit.idDeltas = replacement.idDeltas;
		edit.idRangeOffsets = replacement.idRangeOffsets;
		edit.glyphIdArray = replacement.glyphIdArray;
		if (edit === raw) expect(lookup(0xf045)).toBeUndefined();
		edit.segCount = replacement.segCount;

		for (let cp = 0x41; cp <= 0x47; cp++) {
			expect(lookup(0xf000 + cp)).toBe(replacement.lookup(0xf000 + cp));
			expect(getGlyphId(table, cp)).toBe(getGlyphId(reference, cp));
		}
		expect(raw.segCount).toBe(replacement.segCount);
		expect(selected.segCount).toBe(replacement.segCount);
	}
	Object.freeze(raw);
	expect(() => {
		selected.segCount = 0;
	}).toThrow(TypeError);
	expect(getGlyphId(table, 0x43)).toBe(23);
});

test.each(["raw", "selected"] as const)(
	"freezing the %s format 4 view blocks column replacement through that view",
	(view) => {
		const sentinel: [number, number, number, number] = [0xffff, 0xffff, 1, 0];
		const table = symbolSegments([[0xf041, 0xf041, 0, 4], sentinel], [7]);
		const raw = table.subtables.get("3-0");
		const selected = table.bestSubtable;
		if (raw?.format !== 4 || selected?.format !== 4)
			throw new Error("expected a segment map");

		const lookup = raw.lookup;
		for (let i = 0; i < 20; i++) expect(lookup(0xf041)).toBe(7);
		Object.freeze(view === "raw" ? raw : selected);

		const columns = {
			endCodes: new Uint16Array([0xf042, 0xffff]),
			startCodes: new Uint16Array([0xf040, 0xffff]),
			idDeltas: new Int16Array([4, 1]),
			idRangeOffsets: new Uint16Array([0, 0]),
			glyphIdArray: new Uint16Array([19]),
		};
		const frozenViews = view === "raw" ? [raw, selected] : [selected];
		for (const target of frozenViews) {
			for (const [key, column] of Object.entries(columns))
				expect(() => Reflect.set(target, key, column)).toThrow(TypeError);
			expect(lookup(0xf041)).toBe(7);
			expect(getGlyphId(table, 0x41)).toBe(7);
		}

		if (view === "selected") {
			raw.glyphIdArray = columns.glyphIdArray;
			expect(lookup(0xf041)).toBe(19);
			expect(getGlyphId(table, 0x41)).toBe(19);
		}
		raw.glyphIdArray[0] = 23;
		expect(lookup(0xf041)).toBe(23);
		expect(getGlyphId(table, 0x41)).toBe(23);
	},
);

test.each([12, 13] as const)(
	"freezing a format %i map blocks group replacement but keeps its lookup",
	(format) => {
		const view = new DataView(new ArrayBuffer(40));
		view.setUint16(2, 1);
		encoding(view, 0, 0, format === 12 ? 4 : 6, 12);
		group(view, 12, format, 0x20000, 0x20002, 9);
		const table = readCmap(new Reader(view));
		const subtable = table.bestSubtable;
		if (subtable?.format !== format) throw new Error("expected a grouped map");
		const lookup = subtable.lookup;
		const expected = format === 12 ? 10 : 9;
		for (let i = 0; i < 20; i++) expect(lookup(0x20001)).toBe(expected);
		Object.freeze(subtable);

		expect(() => {
			subtable.groups = [
				{ startCharCode: 0x20000, endCharCode: 0x20002, startGlyphId: 21 },
			];
		}).toThrow(TypeError);
		expect(lookup(0x20001)).toBe(expected);
		expect(getGlyphId(table, 0x20001)).toBe(expected);

		subtable.groups[0]!.startGlyphId = 23;
		const edited = format === 12 ? 24 : 23;
		expect(lookup(0x20001)).toBe(edited);
		expect(getGlyphId(table, 0x20001)).toBe(edited);
	},
);

test("variation maps reject NaN in either code point", async () => {
	const font = await Font.fromFile(
		"tests/fixtures/variation-selector-substitution.ttf",
	);
	const subtable = font.cmap.subtables.get("0-5");
	if (subtable?.format !== 14) throw new Error("expected a variation map");

	expect(subtable.lookupVariation(0x41, 0xfe0f)).toBe(5);
	expect([
		subtable.lookupVariation(Number.NaN, 0xfe0f),
		subtable.lookupVariation(0x41, Number.NaN),
	]).toEqual([undefined, undefined]);
});

test("default variation ranges contain only integer code points", async () => {
	const font = await Font.fromFile(
		"tests/fixtures/variation-selector-substitution.ttf",
	);
	const subtable = font.cmap.subtables.get("0-5");
	if (subtable?.format !== 14) throw new Error("expected a variation map");
	subtable.varSelectorRecords = [
		{
			varSelector: 0xfe0e,
			defaultUVS: [{ startUnicodeValue: 0x41, additionalCount: 1 }],
			nonDefaultUVS: null,
		},
	];

	expect(subtable.lookupVariation(0x41, 0xfe0e)).toBe("default");
	expect(subtable.lookupVariation(0x42, 0xfe0e)).toBe("default");
	expect(subtable.lookupVariation(0x41 + 0.5, 0xfe0e)).toBeUndefined();
});
