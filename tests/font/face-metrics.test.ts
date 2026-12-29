import { expect, test } from "bun:test";
import { HeadFlags } from "../../src/font/tables/head.ts";
import { Direction, Face, Font, shape, UnicodeBuffer } from "../../src/index.ts";

const inter = await Bun.file(
	new URL("../../docs/public/fonts/Inter-Variable.ttf", import.meta.url),
).arrayBuffer();

test("missing horizontal metrics do not propagate NaN into variable runs", () => {
	const font = Font.load(inter);
	font.hhea.numberOfHMetrics = 0;
	const face = new Face(font);
	const glyph = font.glyphIdForChar("A");
	expect([
		font.advanceWidth(glyph),
		face.advanceWidth(glyph),
		shape(face, new UnicodeBuffer().addStr("A")).positions[0]?.xAdvance,
	]).toEqual([0, 0, 0]);
});

test("negative and fractional glyph IDs do not produce missing metrics", () => {
	const font = Font.load(inter);
	const face = new Face(font, { wght: 900 });
	for (const id of [-1, 0.5]) {
		expect([
			font.advanceWidth(id),
			font.leftSideBearing(id),
			face.advanceWidth(id),
			face.leftSideBearing(id),
		]).toEqual([0, 0, 0, 0]);
	}
});

// Reference widths from hb-shape with the optional HVAR table removed.
for (const [letter, width] of [
	["A", 1628],
	["Á", 1628],
	[" ", 408],
] as const) {
	test(`gvar phantom points supply the width of "${letter}" without HVAR`, () => {
		const font = Font.load(inter);
		Object.defineProperty(font, "hvar", { value: null });
		const face = new Face(font, { wght: 900 });
		const glyph = face.glyphIdForChar(letter);
		expect(face.advanceWidth(glyph)).toBe(width);
		expect(
			shape(face, new UnicodeBuffer().addStr(letter)).positions[0]?.xAdvance,
		).toBe(width);
		face.setVariations({ wght: 400 });
		expect(face.advanceWidth(glyph)).toBe(font.advanceWidth(glyph));
	});
}

test("left side bearing tracks the varied minimum x with no HVAR side-bearing map", () => {
	const font = Font.load(inter);
	const face = new Face(font, { wght: 900 });
	expect(font.hvar?.lsbMapping).toBeNull();
	const glyph = face.glyphIdForChar("A");
	expect(face.leftSideBearing(glyph)).toBe(46);
	face.setVariations({ wght: 100 });
	expect(face.leftSideBearing(glyph)).toBe(66);
	face.setVariations({ wght: 400 });
	expect(face.leftSideBearing(glyph)).toBe(52);
});

test("a failed variation update leaves user values and normalized coordinates consistent", () => {
	const face = new Face(Font.load(inter), { wght: 900 });
	const before = face.advanceWidth(2);
	const coords = face.normalizedCoords.slice();
	expect(() => face.setVariations({ wght: 100, toolong: 1 })).toThrow();
	expect(face.getAxisValue("wght")).toBe(900);
	expect(face.normalizedCoords).toEqual(coords);
	face.setVariations({});
	expect(face.advanceWidth(2)).toBe(before);
});

test("assigning an unrecognized axis does not make it part of the font", () => {
	const face = new Face(Font.load(inter), { XXXX: 7 });
	expect(face.getAxisValue("XXXX")).toBeNull();
});

function heavyInterA(font: Font) {
	const glyph = font.glyphIdForChar("A");
	const tuples = font.gvar!.glyphVariationData[glyph]!.tupleVariationHeaders;
	return tuples.find((h) => h.peakTuple?.[0] === 0 && h.peakTuple[1] === 1)!;
}

test("legacy variable fonts measure the left bearing from the first phantom point", () => {
	// Older fonts such as Zycon can have a nonzero horizontal origin.
	const font = Font.load(inter);
	const glyph = font.glyphIdForChar("A");
	font.head.flags &= ~HeadFlags.LeftSidebearingAtX0;
	font.hmtx.hMetrics[glyph]!.lsb -= 26;
	const face = new Face(font, { wght: 900 });
	// Inter A has 18 outline points. Move phantom point 18 by -12.
	const heavy = heavyInterA(font);
	heavy.deltas[18]!.x = -12;
	// Varied xMin = 46. The varied origin is 26 - 12 = 14.
	expect(face.leftSideBearing(glyph)).toBe(32);
	face.setVariations({ wght: 400 });
	expect(face.leftSideBearing(glyph)).toBe(26);
});

test("a gvar width rounds the distance between phantom points once", () => {
	const font = Font.load(inter);
	Object.defineProperty(font, "hvar", { value: null });
	const glyph = font.glyphIdForChar("A");
	const heavy = heavyInterA(font);
	// At half weight the two ends move by 0.5 and 1 unit.
	heavy.deltas[18]!.x = 1;
	heavy.deltas[19]!.x = 2;
	Object.defineProperty(font, "avar", { value: null });
	const face = new Face(font, { wght: 650 });
	expect(face.normalizedCoords).toEqual([0, 0.5]);
	expect(face.advanceWidth(glyph)).toBe(1414);
	expect(
		shape(face, new UnicodeBuffer().addStr("A")).positions[0]?.xAdvance,
	).toBe(1414);
});

for (const source of ["gvar", "HVAR"]) {
	test(`${source} cannot make a glyph's advance width negative`, () => {
		const font = Font.load(inter);
		const glyph = font.glyphIdForChar("A");
		if (source === "HVAR") {
			const hvar = font.hvar!;
			const { outer, inner } = hvar.advanceWidthMapping!.mapData[glyph]!;
			const data = hvar.itemVariationStore.itemVariationData[outer]!;
			data.deltaSets[inner]![0] = -1500;
		} else {
			Object.defineProperty(font, "hvar", { value: null });
			const heavy = heavyInterA(font);
			heavy.deltas[19]!.x = -1500;
		}
		const face = new Face(font, { wght: 900 });
		expect(face.advanceWidth(glyph)).toBe(0);
		expect(
			shape(face, new UnicodeBuffer().addStr("A")).positions[0]?.xAdvance,
		).toBe(0);
		// A cached signed delta still applies to the current writable metric.
		font.hmtx.hMetrics[glyph]!.advanceWidth = 1600;
		expect(face.advanceWidth(glyph)).toBe(100);
	});
}

const phantomFont = await Bun.file(
	new URL("../fixtures/variable-phantom-metrics.ttf", import.meta.url),
).arrayBuffer();

test("a shared horizontal advance applies only to integer glyph IDs", () => {
	for (const expanded of [false, true]) {
		const font = Font.load(phantomFont);
		if (expanded) void font.hmtx;
		const face = new Face(font, { wght: 900 });
		expect(font.advanceWidth(1)).toBe(500);
		expect(face.advanceWidth(1)).toBe(512);
		expect(font.advanceWidth(99999)).toBe(500);
		expect(face.advanceWidth(99999)).toBe(500);
		for (const glyphId of [0.5, 1.5, Infinity]) {
			expect(font.advanceWidth(glyphId)).toBe(0);
			expect(face.advanceWidth(glyphId)).toBe(0);
		}
	}
});

for (const initialOriginAtZero of [true, false]) {
	test(`gvar left bearings inherit the metrics component with ${initialOriginAtZero ? "zero" : "nonzero"} initial origins`, () => {
		const font = Font.load(phantomFont);
		Object.defineProperty(font, "hvar", { value: null });
		const ids = [1, 2, 3, 4, 5, 6];
		const base = [0, 0, 20, 0, 0, 0];
		if (initialOriginAtZero) {
			font.head.flags |= HeadFlags.LeftSidebearingAtX0;
		} else {
			base[1] = -7;
		}
		// This fixture stores one complete hmtx record followed by bearings.
		font.hmtx.leftSideBearings.splice(0, ids.length, ...base);
		const face = new Face(font);
		const bearings = () => ids.map((id) => face.leftSideBearing(id));
		expect(bearings()).toEqual(base);
		face.setVariations({ wght: 900 });
		expect(bearings()).toEqual(
			initialOriginAtZero
				? [-2, -3, 18, -3, 0, -3]
				: [-2, -10, 18, -10, 0, -10],
		);
		face.setVariations({ wght: 400 });
		expect(bearings()).toEqual(base);
	});
}

test("an explicit HVAR left-bearing map takes precedence over gvar", () => {
	const font = Font.load(phantomFont);
	font.hvar!.lsbMapping = {
		format: 0,
		entryFormat: 3,
		mapCount: 1,
		innerIndexBitCount: 4,
		mapData: [{ outer: 0, inner: 1 }],
	};
	const face = new Face(font, { wght: 900 });
	expect(face.leftSideBearing(4)).toBe(12);
});

// C scales and offsets its metrics component. D has two flagged components
// and uses the last. F inherits through D and has no variation tuple of its own.
for (const explicit of [false, true]) {
	test(`varied composites use ${explicit ? "HVAR and VVAR" : "inherited gvar advances"}`, () => {
		const font = Font.load(phantomFont);
		if (!explicit) {
			Object.defineProperties(font, {
				hvar: { value: null },
				vvar: { value: null },
			});
		}
		const face = new Face(font);
		const input = new UnicodeBuffer().addStr("ABCDEF");
		for (const weight of [400, 900, 400]) {
			face.setVariations({ wght: weight });
			// HarfBuzz 15 design-unit widths and vertical positions.
			const widths =
				weight === 400
					? [500, 500, 500, 500, 500, 500]
					: explicit
						? [512, 524, 536, 548, 440, 572]
						: [530, 560, 530, 560, 480, 560];
			const heights =
				weight === 400
					? [900, 900, 900, 900, 900, 900]
					: explicit
						? [920, 930, 940, 950, 840, 970]
						: [960, 960, 960, 960, 870, 960];
			const origins =
				weight === 400
					? [300, 300, 300, 300, 300, 300]
					: [360, 350, 360, 350, 300, 350];
			expect(widths.map((_, i) => face.advanceWidth(i + 1))).toEqual(widths);
			input.setDirection(Direction.LTR);
			expect(shape(face, input).positions.map((p) => p.xAdvance)).toEqual(
				widths,
			);
			input.setDirection(Direction.TTB);
			const positions = shape(face, input).positions;
			expect(positions.map((p) => -p.yAdvance)).toEqual(heights);
			expect(positions.map((p) => -p.yOffset)).toEqual(origins);
			expect(positions.map((p) => p.xOffset)).toEqual(
				widths.map((width) => -Math.trunc(width / 2)),
			);
		}
	});
}

test("a cyclic metrics component falls back and can be repaired", () => {
	const font = Font.load(phantomFont);
	Object.defineProperty(font, "hvar", { value: null });
	const face = new Face(font, { wght: 900 });
	const glyph = font.getGlyph(6);
	if (glyph?.type !== "composite") throw new Error("Missing composite");
	const component = glyph.components[0]!;
	const original = component.glyphId;
	component.glyphId = 6;
	expect(face.advanceWidth(6)).toBe(500);
	component.glyphId = original;
	expect(face.advanceWidth(6)).toBe(560);
});
