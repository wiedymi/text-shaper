import { expect, test } from "bun:test";
import {
	Face,
	Font,
	MarkRounding,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";
import { Reader } from "../../src/font/binary/reader.ts";
import { parseGpos } from "../../src/font/tables/gpos.ts";
import { parseGsub } from "../../src/font/tables/gsub.ts";
import { createShapePlan } from "../../src/shaper/shape-plan.ts";
import { feature } from "../../src/shaper/features.ts";

test("Adobe VF changes currency glyphs with weight and restores the default", async () => {
	const bytes = await Bun.file(
		new URL("../fixtures/AdobeVFPrototype.otf", import.meta.url),
	).arrayBuffer();
	const font = Font.load(bytes);
	const face = new Face(font);
	function currency(disable = false) {
		return shape(face, new UnicodeBuffer().addStr("$¢"), {
			script: "latn",
			features: disable ? [feature("rvrn", false)] : [],
		}).infos.map((g) => g.glyphId);
	}
	expect(currency()).toEqual([5, 98]);
	face.setVariations({ wght: 900 });
	expect(currency()).toEqual([312, 311]);
	expect(currency(true)).toEqual([5, 98]);
	face.setVariations({ wght: 200 });
	expect(currency()).toEqual([5, 98]);
});

// A latn kern feature using lookup 0. The alternate feature has no lookups.
function layout(records: number[], rest: number[] = [], limit = 0) {
	const words = [
		1,
		1,
		14,
		34,
		48,
		0,
		58,
		1,
		0x6c61,
		0x746e,
		8,
		4,
		0,
		0,
		0xffff,
		1,
		0,
		1,
		0x6b65,
		0x726e,
		8,
		0,
		1,
		0,
		1,
		4,
		1,
		0,
		0,
		1,
		0,
		0,
		records.length / 4,
		...records,
		...rest,
	];
	const bytes = new ArrayBuffer(1 + words.length * 2);
	const data = new DataView(bytes);
	words.forEach((word, i) => data.setUint16(1 + i * 2, word));
	return new Reader(bytes, 1, words.length * 2 - limit);
}
const disable = [1, 0, 1, 0, 0, 12, 0, 0];
const range = [1, 0, 6, 1, 0, 0x2000, 0x3000];
function plan(reader: Reader) {
	const font = {
		gpos: parseGpos(reader),
		gsub: null,
		fvar: { axes: [{}] },
	} as unknown as Font;
	return (x: number) =>
		createShapePlan(font, "latn", null, "ltr", [], [x]).gposLookups.length;
}
test("GPOS substitutes only inside the inclusive axis range", () => {
	const count = plan(layout([0, 16, 0, 30], [...range, ...disable]));
	expect([0.49, 0.5, 0.75, 0.76, 0.5].map(count)).toEqual([1, 0, 0, 1, 0]);
});
test("a universal no-op record takes precedence over later substitutions", () => {
	expect(plan(layout([0, 0, 0, 0, 0, 0, 0, 24], disable))(0)).toBe(1);
	expect(plan(layout([0, 0, 0, 16], disable))(0)).toBe(0);
});
test("unsupported conditions and missing axes cannot enable substitutions", () => {
	for (const condition of [
		[1, 0, 6, 99],
		[1, 0, 6, 1, 1, 0, 0x4000],
	]) {
		expect(
			plan(
				layout(
					[0, 16, 0, 16 + condition.length * 2],
					[...condition, ...disable],
				),
			)(0),
		).toBe(1);
	}
});
test("an unsupported substitution version allows the next record to match", () => {
	expect(
		plan(layout([0, 0, 0, 24, 0, 0, 0, 30], [2, 0, 0, ...disable]))(0),
	).toBe(0);
});
test("truncated optional data cannot read beyond the layout table", () => {
	expect(plan(layout([0, 0, 0, 16], disable, 1))(0)).toBe(1);
	const reader = layout([0, 0, 0, 16], disable);
	const table = parseGsub(reader);
	expect(table.featureVariations?.featureVariationRecords).toHaveLength(1);
	expect(table.featureVariations).toBe(table.featureVariations);
});

test("HVAR uses the final mapping for the last Adobe currency glyph", async () => {
	const font = Font.load(
		await Bun.file(
			new URL("../fixtures/AdobeVFPrototype.otf", import.meta.url),
		).arrayBuffer(),
	);
	const face = new Face(font, { wght: 900 });
	expect(face.advanceWidth(312)).toBe(560);
});

test("Recursive varies kerning without changing the original plan", async () => {
	const font = Font.load(
		await Bun.file(
			new URL(
				"../../docs/public/fonts/Recursive-Variable.ttf",
				import.meta.url,
			),
		).arrayBuffer(),
	);
	const face = new Face(font, { MONO: 0, slnt: -15, CRSV: 0 });
	function pair() {
		return shape(face, new UnicodeBuffer().addStr("li"), {
			script: "latn",
		}).positions.map((p) => p.xAdvance);
	}
	const original = pair();
	face.setVariations({ MONO: 1 });
	expect(pair()).toEqual([600, 600]);
	face.setVariations({ MONO: 0 });
	expect(pair()).toEqual(original);
	face.setVariations({ CRSV: 0.1 });
	expect(
		shape(face, new UnicodeBuffer().addStr("a"), { script: "latn" }).infos[0]!
			.glyphId,
	).toBe(993);
});

test("axis normalization rounds before and after the avar mapping", async () => {
	const font = Font.load(
		await Bun.file(
			new URL("../fixtures/AdobeVFPrototype.otf", import.meta.url),
		).arrayBuffer(),
	);
	const face = new Face(font, { wght: 207 });
	expect(face.normalizedCoords[0]).toBe(-15916 / 16384);
	face.setVariations({ wght: 310 });
	expect(face.normalizedCoords[0]).toBe(-8620 / 16384);
});

test("variable mark anchors track the face, including stacked Arabic marks", async () => {
	const font = Font.load(
		await Bun.file(
			new URL(
				"../../docs/public/fonts/NotoSansArabic-Variable.ttf",
				import.meta.url,
			),
		).arrayBuffer(),
	);
	const face = new Face(font, { wght: 300 });
	function marks() {
		return shape(face, new UnicodeBuffer().addStr("\u062e\u0637 \u0639\u064e\u0631\u064e\u0628\u0650\u064a\u0651"), {
			script: "arab",
			direction: "rtl",
		})
			.positions.filter((p) => !p.xAdvance)
			.map((p) => [p.xOffset, p.yOffset]);
	}
	expect(marks()).toEqual([
		[70, -318],
		[199, -231],
		[-38, -179],
		[40, -4],
		[-26, -107],
		[99, -31],
		[95, -135],
	]);
});

test("variation parsing is lazy and safe on frozen tables with oversized counts", () => {
	const reader = layout([0, 0, 0, 16], disable);
	const table = parseGsub(reader);
	Object.freeze(table);
	expect(table.featureVariations?.featureVariationRecords).toHaveLength(1);
	const data = new DataView(new ArrayBuffer(24));
	[1, 1, 14, 14, 14, 0, 16, 0, 1, 0, 0xffff, 0xffff].forEach((v, i) =>
		data.setUint16(i * 2, v),
	);
	const invalid = parseGsub(new Reader(data));
	expect(invalid.featureVariations).toBeUndefined();
	expect(invalid.featureVariations).toBeUndefined();
});

test("mark rounding stays local to each call, including stacked offsets and reused buffers", async () => {
	const font = Font.load(
		await Bun.file(
			new URL(
				"../../docs/public/fonts/NotoSansArabic-Variable.ttf",
				import.meta.url,
			),
		).arrayBuffer(),
	);
	const face = new Face(font, { wght: 300 });
	const text = new UnicodeBuffer().addStr("\u0628\u0650");
	const options = { script: "arab", direction: "rtl" } as const;
	const output = shape(face, text, options);
	const offsets = () => output.positions.map((p) => [p.xOffset, p.yOffset]);
	const original = [
		[339, -199],
		[417, -24],
		[0, 0],
	];
	const metrics = output.positions.map((p) => [p.xAdvance, p.yAdvance]);
	expect(offsets()).toEqual(original);
	const glyphs = output.infos.map((g) => [g.glyphId, g.cluster]);
	shapeInto(face, text, output, {
		...options,
		markRounding: MarkRounding.PerAttachment,
	});
	expect(offsets()).toEqual([
		[339, -198],
		[417, -23],
		[0, 0],
	]);
	expect(output.positions.map((p) => [p.xAdvance, p.yAdvance])).toEqual(
		metrics,
	);
	expect(output.infos.map((g) => [g.glyphId, g.cluster])).toEqual(glyphs);
	shapeInto(face, text, output, {
		...options,
		markRounding: MarkRounding.PerAnchor,
	});
	expect(offsets()).toEqual(original);
	shapeInto(face, text, output, options);
	expect(offsets()).toEqual(original);
});

test("attachment rounding uses fractional anchors after changing weight", async () => {
	const font = Font.load(
		await Bun.file(
			new URL("../fixtures/NotoNaskhArabic[wght].ttf", import.meta.url),
		).arrayBuffer(),
	);
	const face = new Face(font, { wght: 510 });
	const text = new UnicodeBuffer().addStr("\u064a\u0651");
	const options = {
		script: "arab",
		direction: "rtl",
		markRounding: MarkRounding.PerAttachment,
	} as const;
	const marks = () =>
		shape(face, text, options).positions.map((p) => p.xOffset);
	expect(marks()).toEqual([106, 141, 0]);
	face.setVariations({ wght: 700 });
	expect(marks()).not.toEqual([106, 141, 0]);
	face.setVariations({ wght: 510 });
	expect(marks()).toEqual([106, 141, 0]);
	expect(
		shape(face, text, { script: "arab", direction: "rtl" }).positions.map(
			(p) => p.xOffset,
		),
	).toEqual([106, 140, 0]);
});
