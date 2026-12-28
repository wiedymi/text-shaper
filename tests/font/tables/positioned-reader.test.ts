import { expect, test } from "bun:test";
import { parseFvar } from "../../../src/font/tables/fvar.ts";
import {
	parseAttachList,
	parseGdef,
	parseLigCaretList,
	parseMarkGlyphSets,
} from "../../../src/font/tables/gdef.ts";
import { parseGlyf, parseGlyph } from "../../../src/font/tables/glyf.ts";
import { parseGpos } from "../../../src/font/tables/gpos.ts";
import { parseGsub } from "../../../src/font/tables/gsub.ts";
import { parseGvar } from "../../../src/font/tables/gvar.ts";
import {
	parseHvar,
	parseItemVariationStore,
} from "../../../src/font/tables/hvar.ts";
import { parseMvar } from "../../../src/font/tables/mvar.ts";
import { getTrackingValue, parseTrak } from "../../../src/font/tables/trak.ts";
import {
	BaselineTag,
	Font,
	getBaselineForScript,
	getExtenderGlyphs,
	getFontFamily,
	getGlyphDelta,
	getMinMaxExtent,
	parseBase,
	parseFeatureList,
	parseJstf,
	parseLookupHeaders,
	parseMath,
	parseName,
	parseScriptList,
	Reader,
	type Tag,
	Tags,
	tag,
} from "../../../src/index.ts";

const adobe = await Bun.file(
	"tests/fixtures/AdobeVFPrototype.otf",
).arrayBuffer();
const inter = await Bun.file(
	"docs/public/fonts/Inter-Variable.ttf",
).arrayBuffer();
const arabic = await Bun.file(
	"tests/fixtures/NotoNaskhArabic[wght].ttf",
).arrayBuffer();
const latin = tag("latn");

function atTable(bytes: ArrayBuffer, table: Tag): Reader {
	const { offset, length } = Font.load(bytes).getTableRecord(table)!;
	const reader = new Reader(bytes, 0, offset + length);
	reader.seek(offset);
	return reader;
}

test("name storage is relative to the start of the name table", () => {
	const names = parseName(atTable(adobe, Tags.name));
	expect(getFontFamily(names)).toBe("Adobe Variable Font Prototype");
});

test("fvar reads axes and named instances from the table start", () => {
	const parsed = parseFvar(atTable(adobe, Tags.fvar));
	expect(parsed.axes.map((a) => a.tag)).toEqual([tag("wght"), tag("CNTR")]);
	expect(parsed.instances).toEqual(Font.load(adobe).fvar!.instances);
});

test("HVAR resolves the store and maps from the table start", () => {
	expect(parseHvar(atTable(inter, Tags.HVAR))).toEqual(Font.load(inter).hvar!);
});

test("MVAR resolves the variation store from the table start", () => {
	expect(parseMvar(atTable(inter, Tags.MVAR))).toEqual(Font.load(inter).mvar!);
});

test("an item variation store resolves its regions and deltas from its start", () => {
	const reader = atTable(inter, Tags.HVAR);
	const start = reader.offset;
	reader.skip(4);
	reader.seek(start + reader.offset32());
	expect(parseItemVariationStore(reader)).toEqual(
		Font.load(inter).hvar!.itemVariationStore,
	);
});

test("gvar locates both shared tuples and glyph data from the table start", () => {
	const parsed = parseGvar(atTable(arabic, Tags.gvar), Font.load(arabic).numGlyphs);
	expect(parsed.sharedTuples).toEqual([[1]]);
	expect(getGlyphDelta(parsed, 100, 0, [1])).toEqual({ x: 3, y: 9 });
});

test("GDEF offsets use the table start across eager and deferred reads", () => {
	const parsed = parseGdef(atTable(arabic, Tags.GDEF));
	const expected = Font.load(arabic).gdef!;
	expect(parsed.glyphClassDef.get(3)).toBe(1);
	expect(parsed.ligCaretList?.get(237)).toEqual(expected.ligCaretList!.get(237)!);
	expect(parsed.markGlyphSets?.has(0, 303)).toBe(true);
	expect(parsed.itemVariationStore).toEqual(expected.itemVariationStore!);
});

test("a positioned GDEF attachment list uses its own origin", () => {
	const reader = words(0, 0, 0, 0, 6, 1, 12, 1, 1, 7, 2, 1, 3);
	reader.seek(8);
	expect(parseAttachList(reader).get(7)).toEqual({ pointIndices: [1, 3] });
});

test("a positioned GDEF ligature caret list uses its own origin", () => {
	const reader = atTable(arabic, Tags.GDEF);
	const start = reader.offset;
	reader.skip(8);
	reader.seek(start + reader.offset16());
	expect(parseLigCaretList(reader).get(237)).toEqual({
		caretValues: [453, 692, 960],
	});
});

test("a positioned GDEF mark glyph sets table uses its own origin", () => {
	const reader = atTable(arabic, Tags.GDEF);
	const start = reader.offset;
	reader.skip(12);
	reader.seek(start + reader.offset16());
	const sets = parseMarkGlyphSets(reader);
	expect(sets.has(0, 303)).toBe(true);
	expect(sets.has(0, 3)).toBe(false);
});

test("loca glyph offsets are relative to the start of glyf", () => {
	const font = Font.load(inter);
	const a = font.glyphIdForChar("A");
	const glyf = parseGlyf(atTable(inter, Tags.glyf));
	expect(parseGlyph(glyf, font.loca!, a)).toEqual(font.getGlyph(a)!);
});

for (const [name, tableTag, parse] of [
	["GPOS", Tags.GPOS, parseGpos],
	["GSUB", Tags.GSUB, parseGsub],
] as const) {
	test(`${name} resolves its directories from the table start`, () => {
		const reader = atTable(adobe, tableTag);
		const expected = parse(reader.sliceFrom(reader.offset));
		const table = parse(reader);
		expect(table.scriptList.scripts).toEqual(expected.scriptList.scripts);
		expect(table.featureList.features).toEqual(expected.featureList.features);
		expect(table.featureVariations).toEqual(expected.featureVariations);
		expect(table.lookups.map((l) => l.type)).toEqual(
			expected.lookups.map((l) => l.type),
		);
	});

	for (const [list, field, read] of [
		["scripts", 4, parseScriptList],
		["features", 6, parseFeatureList],
		["lookups", 8, parseLookupHeaders],
	] as const) {
		test(`${name} ${list} use offsets relative to the list start`, () => {
			const reader = atTable(adobe, tableTag);
			const start = reader.offset;
			reader.skip(field);
			reader.seek(start + reader.offset16());
			const expected = read(reader.sliceFrom(reader.offset));
			expect(read(reader)).toEqual(expected);
		});
	}
}

test("MATH constants and coverage use the table start", async () => {
	const bytes = await Bun.file(
		"tests/fonts/STIXTwoMath-Regular.otf",
	).arrayBuffer();
	const math = parseMath(atTable(bytes, Tags.MATH));
	expect(math.constants?.axisHeight.value).toBe(258);
	expect(math.glyphInfo?.italicsCorrection?.values.length).toBe(889);
	expect(math.variants?.vertGlyphConstruction.length).toBe(118);
});

test("BASE axis offsets use the table start and allow an absent vertical axis", () => {
	const base = parseBase(atTable(adobe, Tags.BASE));
	expect(getBaselineForScript(base, latin, BaselineTag.ideo)).toBe(-165);
	expect(base.vertAxis).toBeNull();
});

test("Adobe has Latin baseline values and no default min/max extents", () => {
	const base = Font.load(adobe).base!;
	expect(getBaselineForScript(base, latin, BaselineTag.romn)).toBe(0);
	expect(getMinMaxExtent(base, latin)).toBeNull();
});

function words(...values: number[]): Reader {
	const view = new DataView(new ArrayBuffer(values.length * 2));
	for (let i = 0; i < values.length; i++) view.setUint16(i * 2, values[i]!);
	return new Reader(view);
}

test("trak locates the track, sizes and tracking values from the table start", () => {
	const reader = words(
		0, 0, 0, 0, // Prefix outside the table.
		1, 0, 0, 12, 0, 0, // Header with horizontal data.
		1, 1, 0, 28, // One track and one size.
		0, 0, 256, 32, // Track zero and its per-size data offset.
		12, 0, -16, // 12 point size with -16 tracking.
	);
	reader.seek(8);
	const data = parseTrak(reader).horizData!;
	expect(data.sizeTable).toEqual([12]);
	expect(getTrackingValue(data, 0, 12)).toBe(-16);
});

test("a BASE script can omit baseline values and provide only extents", () => {
	const base = parseBase(
		words(
			1,
			0,
			8,
			0, // Header and horizontal axis.
			0,
			4,
			1,
			0x6c61,
			0x746e,
			8, // Latin, no tag list.
			0,
			6,
			0, // No baseline data, default min/max table at offset 6.
			6,
			10,
			0,
			1,
			-200,
			1,
			750,
		),
	);
	expect(base.horizAxis?.baseScriptList[0]?.baseValues).toBeNull();
	expect(getMinMaxExtent(base, latin)).toEqual({
		minCoord: -200,
		maxCoord: 750,
	});
});

test("JSTF script offsets use the table start", () => {
	const reader = words(
		0,
		0,
		0,
		0, // Prefix outside the table.
		1,
		0,
		1,
		0x6172,
		0x6162,
		12, // One Arabic script.
		6,
		0,
		0,
		1,
		25, // One extender glyph.
	);
	reader.seek(8);
	expect(getExtenderGlyphs(parseJstf(reader), tag("arab"))).toEqual([25]);
});
