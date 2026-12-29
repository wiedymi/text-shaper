import { expect, test } from "bun:test";
import { Font, getGlyphPath, Tags } from "../../src/index.ts";
import { resolveFontSize } from "../../src/raster/size.ts";

// Put two distinct outlines at the same glyph index. The sfnt version
// selects the active format. Both raw tables must remain accessible.
const tt = await Font.fromFile("tests/fixtures/NotoSansCoptic-Regular.ttf");
const cff = await Font.fromFile("tests/fonts/STIXTwoMath-Regular.otf");
const id = tt.glyphIdForChar("Ⲁ");

function mixedFont(version: number) {
	const tags = [
		Tags.CFF,
		Tags.glyf,
		Tags.head,
		Tags.hhea,
		Tags.loca,
		Tags.maxp,
	];
	const tables = tags.map((tag) => {
		const reader = (tag === Tags.CFF ? cff : tt).getTableReader(tag)!;
		return reader.bytes(reader.length);
	});
	let offset = 12 + tags.length * 16;
	const align = (n: number) => (n + 3) & ~3;
	const view = new DataView(
		new ArrayBuffer(tables.reduce((n, data) => n + align(data.length), offset)),
	);
	view.setUint32(0, version);
	view.setUint16(4, tags.length);
	for (const [i, data] of tables.entries()) {
		const entry = 12 + i * 16;
		view.setUint32(entry, tags[i]!);
		view.setUint32(entry + 8, offset);
		view.setUint32(entry + 12, data.length);
		new Uint8Array(view.buffer, offset, data.length).set(data);
		offset += align(data.length);
	}
	return Font.load(view.buffer);
}

for (const [version, source] of [
	[0x4f54544f, cff],
	[0x10000, tt],
] as const) {
	test(`sfnt version ${version.toString(16)} selects the outline for all paths`, () => {
		const font = mixedFont(version);
		expect(font.getGlyphContours(id)).toEqual(source.getGlyphContours(id));
		expect(font.getGlyphBounds(id)).toEqual(source.getGlyphBounds(id));
		expect(font.getGlyphContoursAndBounds(id)).toEqual(
			source.getGlyphContoursAndBounds(id),
		);
		expect(font.getGlyphContoursWithVariation(id, [])).toEqual(
			source.getGlyphContoursWithVariation(id, []),
		);
		expect(getGlyphPath(font, id)).toEqual(getGlyphPath(source, id));
		expect(font.cff).not.toBeNull();
		expect(font.getGlyph(id)).toEqual(tt.getGlyph(id));
	});

	test(`sfnt version ${version.toString(16)} selects the height convention`, () => {
		const font = mixedFont(version);
		font.hhea.lineGap = 200;
		const height = font.ascender - font.descender + (source === tt ? 200 : 0);
		expect(font.height).toBe(height);
		expect(resolveFontSize(font, height, "height")).toBe(font.unitsPerEm);
	});
}
