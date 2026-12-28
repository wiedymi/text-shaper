import { expect, test } from "bun:test";
import { Reader } from "../../src/font/binary/reader.ts";
import { Font } from "../../src/font/font.ts";
import { parseCff } from "../../src/font/tables/cff.ts";
import { parseCff2 } from "../../src/font/tables/cff2.ts";
import {
	getNameById,
	NameId,
	PlatformId,
	parseName,
	WindowsEncodingId,
} from "../../src/font/tables/name.ts";
import { getEmbeddingPermission, parseOs2 } from "../../src/font/tables/os2.ts";
import { resolveFontScale } from "../../src/raster/size.ts";

// The two skew components are real numbers with an empty mantissa and a bare dot.
const matrix = [
	30, 0x1c, 0x3f, 30, 0xff, 30, 0xaf, 30, 0x1c, 0x3f, 139, 139, 12, 7,
];

test("CFF FontMatrix accepts both decimal encodings of zero", () => {
	// biome-ignore format: keep the INDEX records separate
	const bytes = Uint8Array.of(
		1, 0, 4, 1,
		0, 1, 1, 1, 2, 70, // Name
		0, 1, 1, 1, matrix.length + 1, ...matrix, // Top DICT
		0, 0, 0, 0, // String and Global Subr
	);
	const cff = parseCff(new Reader(bytes.buffer));
	expect(cff.topDicts[0]?.fontMatrix).toEqual([0.001, 0, 0, 0.001, 0, 0]);
});

test("CFF2 FontMatrix accepts both decimal encodings of zero", () => {
	const bytes = Uint8Array.of(2, 0, 5, 0, matrix.length, ...matrix, 0, 0, 0, 0);
	const cff = parseCff2(new Reader(bytes.buffer));
	expect(cff.topDict.fontMatrix).toEqual([0.001, 0, 0, 0.001, 0, 0]);
});

for (const [version, flags, expected] of [
	[0, 0x000e, "editable"],
	[1, 0x0006, "preview"],
	[2, 0x000c, "editable"],
	[4, 0x0006, "restricted"],
] as const) {
	test(`OS/2 version ${version} resolves combined embedding bits to ${expected}`, () => {
		const data = new DataView(new ArrayBuffer(96));
		data.setUint16(0, version);
		data.setUint16(8, flags);
		const table = parseOs2(new Reader(data));
		expect(getEmbeddingPermission(table)).toBe(expected);
		expect(table.fsType).toBe(flags);
	});
}

test("Windows Symbol names use UTF-16BE", () => {
	const words = [
		0,
		1,
		18, // One name record.
		PlatformId.Windows,
		WindowsEncodingId.Symbol,
		0x0409,
		NameId.FontFamily,
		6,
		0,
		0x0041,
		0x03a9,
		0x4e2d,
	];
	const view = new DataView(new ArrayBuffer(words.length * 2));
	words.forEach((word, index) => view.setUint16(index * 2, word));
	const names = parseName(new Reader(view));
	expect(getNameById(names, NameId.FontFamily, 0x0409)).toBe("AΩ中");
});

test.each([
	[WindowsEncodingId.ShiftJIS, 0x0411, "日本語"],
	[WindowsEncodingId.Johab, 0x0412, "한글"],
] as const)(
	"decodes UTF-16BE names for Windows encoding %i",
	(encoding, language, name) => {
		const prefix = 3;
		const text = name.split("").map((character) => character.charCodeAt(0));
		const textLength = text.length * 2;
		// biome-ignore format: keep the two name records separate
		const words = [
			0, 2, 30,
			PlatformId.Windows, encoding, language, NameId.FontFamily, textLength, 0,
			PlatformId.Windows, encoding, language, NameId.FullName, 1, textLength,
			...text,
		];
		const view = new DataView(new ArrayBuffer(prefix + words.length * 2 + 1));
		words.forEach((word, index) => view.setUint16(prefix + index * 2, word));
		view.setUint8(view.byteLength - 1, 1); // Incomplete FullName code unit.
		const reader = new Reader(view);
		reader.seek(prefix);
		const names = parseName(reader);
		expect(getNameById(names, NameId.FontFamily, language)).toBe(name);
		expect(getNameById(names, NameId.FontFamily)).toBe(name);
		expect(getNameById(names, NameId.FullName, language)).toBeNull();
	},
);

test("Windows Unicode full repertoire names have the same priority as BMP names", () => {
	const nameId = NameId.SampleText;
	const names = {
		format: 0,
		records: [
			{
				platformId: PlatformId.Macintosh,
				encodingId: 0,
				languageId: 0,
				nameId,
				value: "ABC",
			},
			{
				platformId: PlatformId.Windows,
				encodingId: WindowsEncodingId.UnicodeFullRepertoire,
				languageId: 0x0409,
				nameId,
				value: "ABC🌝",
			},
		],
	};
	expect(getNameById(names, nameId)).toBe("ABC🌝");
	expect(getNameById(names, nameId, 0)).toBe("ABC");
});

test("Recursive's Mac Roman and Windows feature names use the same quotes", async () => {
	const font = await Font.fromFile("docs/public/fonts/Recursive-Variable.ttf");
	const names = font.name!;
	expect(getNameById(names, 256, 0x0409)).toBe("Single-story ‘a’");
	expect(getNameById(names, 256, 0)).toBe("Single-story ‘a’");
});

test("TrueType height sizing includes the line gap used by the rasterizer", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansCoptic-Regular.ttf");
	font.hhea.lineGap = 138;
	expect(font.height).toBe(1500);
	expect(font.scaleForSize(15, "height")).toBe(0.01);
	expect(font.scaleForSize(15, "height")).toBe(
		resolveFontScale(font, 15, "height"),
	);
	expect(font.scaleForSize(15)).toBe(15 / font.unitsPerEm);
});

test("CFF height sizing excludes its nonzero line gap", async () => {
	const font = await Font.fromFile("tests/fonts/STIXTwoMath-Regular.otf");
	expect(font.lineGap).toBe(250);
	expect(font.height).toBe(1000);
	expect(font.scaleForSize(15, "height")).toBe(0.015);
});

test.each([
	[0, [0x83, 0xdb, 0xdc, 0xde, 0xdf], "É€‹ﬁﬂ"],
	[15, [0xa0, 0xdc, 0xdd, 0xde, 0xdf, 0xe0], "ÝÐðÞþý"],
	[17, [0xda, 0xdb, 0xdc, 0xdd, 0xde, 0xdf], "ĞğİıŞş"],
	[18, [0xc6, 0xc8, 0xd0, 0xe6, 0xe8, 0xf0], "ĆČĐćčđ"],
	[25, [0x89, 0xc1, 0xdb, 0xfe], "ČŃŘĢ"],
	[30, [0xa0, 0xdc, 0xdd, 0xde, 0xdf, 0xe0], "ÝÐðÞþý"],
	[36, [0x50, 0xe8, 0x52], "PËR"],
	[37, [0xae, 0xaf, 0xbe, 0xbf, 0xde, 0xdf], "ĂȘășȚț"],
	[38, [0x89, 0xc1, 0xdb, 0xfe], "ČŃŘĢ"],
	[40, [0xc6, 0xc8, 0xd0, 0xe6, 0xe8, 0xf0], "ĆČĐćčđ"],
] as const)(
	"decodes Macintosh Roman names for language %i",
	(languageId, bytes, expected) => {
		const prefixLength = 5;
		const stringOffset = 18;
		const text = Uint8Array.of(0x41, ...bytes, 0x5a);
		const words = [
			0, 1, stringOffset, // Header and one name record.
			PlatformId.Macintosh, 0, languageId, NameId.SampleText, text.length, 0,
		];
		const data = new Uint8Array(prefixLength + stringOffset + text.length);
		const view = new DataView(data.buffer);
		words.forEach((word, index) => view.setUint16(prefixLength + 2 * index, word));
		data.set(text, prefixLength + stringOffset);
		const reader = new Reader(view);
		reader.seek(prefixLength);
		expect(getNameById(parseName(reader), NameId.SampleText, languageId)).toBe(
			`A${expected}Z`,
		);
	},
);
