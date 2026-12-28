import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
	ClusterLevel,
	Direction,
	feature,
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	type ShapeFeature,
	UnicodeBuffer,
} from "../../src/index.ts";

const start = 2 ** 32 + 5;
const reuse = new GlyphBuffer();
const asset = (name: string) =>
	Uint8Array.from(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)))
		.buffer;
const input = (text: string, script = "Latn", direction = Direction.LTR) =>
	new UnicodeBuffer()
		.addStr(text, start)
		.setScript(script)
		.setDirection(direction);
const capture = (run: GlyphBuffer) =>
	[...run].map(({ info, position }) => [
		info.glyphId,
		info.cluster - start,
		position.xAdvance,
		position.xOffset,
		position.yOffset,
	]);
const glyphs = (run: GlyphBuffer) => run.infos.map(({ glyphId }) => glyphId);

test("Inter uses fraction figures and keeps ordinary slash and incomplete fractions", async () => {
	const font = await Font.loadAsync(asset("Inter-Regular.woff2"));
	const source = input("12⁄34 56");
	const expected = [
		[1701, 0, 539, 0, 0],
		[1703, 1, 783, 0, 0],
		[1673, 2, 393, 0, 0],
		[1679, 3, 781, 0, 0],
		[1681, 4, 801, 0, 0],
		[1777, 5, 576, 0, 0],
		[1347, 6, 1215, 0, 0],
		[1349, 7, 1270, 0, 0],
	];
	const retained = shape(font, source);
	expect(capture(retained)).toEqual(expected);
	for (const level of [
		ClusterLevel.MonotoneGraphemes,
		ClusterLevel.MonotoneCharacters,
		ClusterLevel.Characters,
	]) {
		shapeInto(font, source.setClusterLevel(level), reuse);
		expect(capture(reuse)).toEqual(expected);
	}
	const disabled = ["frac", "numr", "dnom"].map((tag) => feature(tag, false));
	shapeInto(font, source, reuse, { features: disabled });
	expect(glyphs(reuse)).toEqual([
		1342, 1343, 1673, 1345, 1346, 1777, 1347, 1349,
	]);

	const control = input("12/34 12⁄ ⁄34 56");
	shapeInto(font, control, reuse);
	expect(capture(reuse)).toEqual(
		capture(shape(font, control, { features: disabled })),
	);
	expect(capture(retained)).toEqual(expected);
});

test("paired figure features keep decimal membership and source clusters through GSUB", () => {
	const font = Font.load(asset("fraction-paired.ttf"));
	const source = input("𝟏𝟐⁄２١ ²⁄1 1/2");
	expect(capture(shape(font, source))).toEqual([
		[9, 0, 609, 0, 0],
		[15, 0, 855, 0, 0],
		[10, 1, 650, 0, 0],
		[3, 2, 363, 0, 0],
		[13, 3, 773, 0, 0],
		[12, 4, 732, 0, 0],
		[1, 5, 281, 0, 0],
		[6, 6, 486, 0, 0],
		[3, 7, 363, 0, 0],
		[5, 8, 445, 0, 0],
		[1, 9, 281, 0, 0],
		[5, 10, 445, 0, 0],
		[2, 11, 322, 0, 0],
		[6, 12, 486, 0, 0],
	]);
	expect(glyphs(shape(font, input("0⁄1")))).toEqual([17, 3, 12]);
	expect(glyphs(shape(font, input("0⁄1", "Deva")))).toEqual([16, 3, 12]);
	expect(glyphs(shape(font, input("١⁄２", "Arab", Direction.RTL)))).toEqual([
		10, 3, 12,
	]);
	expect(
		glyphs(shape(font, input("1⁄2"), { features: [feature("numr", false)] })),
	).toEqual([5, 3, 6]);
});

test("GPOS fraction, pair and context adjustments stay in the eligible range", () => {
	const font = Font.load(asset("fraction-positioning.ttf"));
	const source = input("A12⁄21 A12");
	expect(capture(shape(font, source))).toEqual([
		[7, 0, 527, 0, 0],
		[5, 1, 418, 11, 20],
		[6, 2, 463, 9, 17],
		[3, 3, 380, 0, 0],
		[6, 4, 455, -7, -13],
		[5, 5, 414, -7, -13],
		[1, 6, 281, 0, 0],
		[7, 7, 527, 0, 0],
		[5, 8, 445, 0, 0],
		[6, 9, 486, 0, 0],
	]);
	const enabled = shape(font, source, { features: [feature("numr", true)] });
	expect(capture(enabled).slice(8)).toEqual([
		[5, 8, 422, 9, 17],
		[6, 9, 463, 9, 17],
	]);
	// Inactive fraction lookups do not suppress the legacy kern table.
	const ordinary = shape(font, input("AA 1/2"));
	expect(capture(ordinary).slice(0, 2)).toEqual([
		[7, 0, 510, 0, 0],
		[7, 1, 527, 0, 0],
	]);
	const mixed = shape(font, input("AA 1⁄2"));
	expect(capture(mixed)).toEqual([
		[7, 0, 510, 0, 0],
		[7, 1, 527, 0, 0],
		[1, 2, 281, 0, 0],
		[5, 3, 422, 9, 17],
		[3, 4, 380, 0, 0],
		[6, 5, 455, -7, -13],
	]);
});

test("the fraction feature pair can span the substitution and positioning tables", () => {
	const font = Font.load(asset("fraction-cross-table.ttf"));
	const source = input("1⁄2 12");
	const rows = (features: ShapeFeature[] = []) =>
		capture(shape(font, source, { features }));
	expect(rows()).toEqual([
		[9, 0, 609, 0, 0],
		[3, 1, 363, 0, 0],
		[6, 2, 455, -7, -13],
		[1, 3, 281, 0, 0],
		[5, 4, 445, 0, 0],
		[6, 5, 486, 0, 0],
	]);
	expect(rows([feature("dnom", false)])).toEqual([
		[5, 0, 445, 0, 0],
		[3, 1, 363, 0, 0],
		[6, 2, 486, 0, 0],
		[1, 3, 281, 0, 0],
		[5, 4, 445, 0, 0],
		[6, 5, 486, 0, 0],
	]);
});

test("a font with only frac can make an automatic ligature", () => {
	const font = Font.load(asset("fraction-frac-only.ttf"));
	const source = input("1⁄2 122 1/2");
	expect(glyphs(shape(font, source))).toEqual([9, 1, 5, 6, 6, 1, 5, 2, 6]);
	expect(
		glyphs(shape(font, source, { features: [feature("frac", true)] })),
	).toEqual([9, 1, 13, 1, 5, 2, 6]);
	expect(
		glyphs(shape(font, source, { features: [feature("frac", false)] })),
	).toEqual([5, 3, 6, 1, 5, 6, 6, 1, 5, 2, 6]);
});
