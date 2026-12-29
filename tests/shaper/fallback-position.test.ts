import { expect, test } from "bun:test";
import {
	applyFallbackKerning,
	applyFallbackMarkPositioning,
	BufferFlags,
	ClusterLevel,
	Face,
	feature,
	Font,
	GlyphBuffer,
	GlyphClass,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";
import { KerxSubtableType } from "../../src/font/tables/kerx.ts";
import { EMPTY_CLASS_DEF } from "../../src/layout/structures/class-def.ts";
import { getCombiningClass } from "../../src/unicode/normalize.ts";

const fallback = {
	gdef: null,
	glyphId: (cp: number) => cp,
	unitsPerEm: 1000,
	advanceWidth: (id: number) => (getCombiningClass(id) ? 100 : 600),
} as unknown as Font;

const markOn = feature("mark");
const markOff = feature("mark", false);
const markToMarkOff = feature("mkmk", false);

test("disabled mark features do not trigger fallback placement", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoNaskhArabic[wght].ttf");
	const input = new UnicodeBuffer().addStr("بِ");
	const output = new GlyphBuffer();
	for (const [features, offsets] of [
		[
			[],
			[
				[277, -201],
				[308, -31],
			],
		],
		[
			[markOff],
			[
				[-31, -170],
				[0, 0],
			],
		],
		[
			[markOff, markToMarkOff],
			[
				[0, 0],
				[0, 0],
			],
		],
		[
			[markOff, markToMarkOff, markOn],
			[
				[276, -62],
				[308, -31],
			],
		],
		[
			[markOn, markToMarkOff, markOff],
			[
				[0, 0],
				[0, 0],
			],
		],
	] satisfies [(typeof markOn)[], number[][]][]) {
		const options = { direction: "rtl", language: "URD ", features } as const;
		const fresh = shape(font, input, options);
		shapeInto(font, input, output, options);
		expect(fresh.glyphIds()).toEqual([434, 321, 14]);
		expect(fresh.positions.map((p) => p.xAdvance)).toEqual([0, 0, 772]);
		expect(
			fresh.positions.slice(0, 2).map((p) => [p.xOffset, p.yOffset]),
		).toEqual(offsets);
		expect(output.positions).toEqual(fresh.positions);
	}
});

test("mark overrides also control fallback placement in a font without GPOS", () => {
	const font = {
		...fallback,
		advanceWidth: (id: number) => (id === 0x308 ? 0 : 600),
	} as unknown as Font;
	const input = new UnicodeBuffer().addStr("q\u0308");
	const output = new GlyphBuffer();
	for (const [features, attached] of [
		[[], true],
		[[markToMarkOff], true],
		[[markOff], false],
		[[markOff, markOn], true],
		[[markOn, markOff], false],
	] satisfies [(typeof markOn)[], boolean][]) {
		const fresh = shape(font, input, { features });
		shapeInto(font, input, output, { features });
		expect(fresh.positions[1]).toEqual({
			xAdvance: 0,
			yAdvance: 0,
			xOffset: attached ? -300 : 0,
			yOffset: attached ? 700 : 0,
		});
		expect(output.positions).toEqual(fresh.positions);
	}
});

// Only T followed by o in visual order has a kerning adjustment.
const kerned = {
	...fallback,
	kern: {
		subtables: [
			{
				format: 0,
				coverage: { horizontal: true },
				pairs: new Map([[(0x54 << 16) | 0x6f, -80]]),
			},
		],
	},
	advanceWidth: (id: number) =>
		id === 0xad ? 200 : id === 0x2060 ? 0 : fallback.advanceWidth(id),
} as unknown as Font;

test("legacy kerning reads pairs in visual order for RTL", () => {
	const run = (text: string) =>
		shape(kerned, new UnicodeBuffer().addStr(text), { direction: "rtl" });
	expect(run("oT").positions.map((p) => p.xAdvance)).toEqual([520, 600]);
	expect(run("To").getTotalAdvance().x).toBe(1200);
});

test("invisible controls do not interrupt legacy kerning", () => {
	for (const flags of [
		BufferFlags.Default,
		BufferFlags.RemoveDefaultIgnorables,
		BufferFlags.PreserveDefaultIgnorables,
	]) {
		const input = new UnicodeBuffer().addStr("T\u2060\u00ado").setFlags(flags);
		const result = shape(kerned, input);
		expect(result.positions[0]!.xAdvance).toBe(520);
		expect(result.getTotalAdvance().x).toBe(
			flags === BufferFlags.PreserveDefaultIgnorables ? 1320 : 1120,
		);
	}
});

test("legacy kerning crosses an accent without moving it off the base", () => {
	const result = shape(kerned, new UnicodeBuffer().addStr("T\u0308o"));
	expect(result.getTotalAdvance().x).toBe(1120);
	expect(result.positions[0]!.xAdvance + result.positions[1]!.xOffset).toBe(
		250,
	);
});

test("kerx positions a spacing vowel on both sides of the glyph", () => {
	const base = 0x0d30;
	const vowel = 0x0d41;
	const next = 0x0d35;
	const virama = 0x0d4d;
	const glyphIds = new Map([
		[base, 1],
		[vowel, 2],
		[next, 3],
		[virama, 4],
	]);
	const widths = [0, 1287, 725, 1669, 0];
	const classes = {
		firstGlyph: 1,
		nGlyphs: 4,
		classes: Uint8Array.of(1, 2, 3, 4),
	};
	const pairs = new Int16Array(25);
	pairs[1 * 5 + 2] = -80;
	pairs[2 * 5 + 3] = -80;
	pairs[1 * 5 + 3] = -30;
	const font = {
		...fallback,
		glyphId: (cp: number) => glyphIds.get(cp) ?? 0,
		advanceWidth: (id: number) => widths[id]!,
		morx: { chains: [] },
		kerx: {
			subtables: [
				{
					format: KerxSubtableType.SimpleArray,
					coverage: { vertical: false, crossStream: false },
					rowWidth: 10,
					leftClassTable: classes,
					rightClassTable: classes,
					kerningArray: pairs,
				},
			],
		},
	} as unknown as Font;
	const output = new GlyphBuffer();
	for (const direction of ["ltr", "rtl"] as const) {
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			for (const [mark, advances] of [
				[vowel, [1207, 645, 1669]],
				[virama, [1257, 0, 1669]],
			] as const) {
				const ids = [1, glyphIds.get(mark)!, 3];
				const points =
					direction === "ltr" ? [base, mark, next] : [next, mark, base];
				const input = new UnicodeBuffer()
					.addCodepoints(points, 2 ** 32 + 79)
					.setClusterLevel(level);
				const options = { direction, script: "mlym" };
				const fresh = shape(font, input, options);
				expect(fresh.glyphIds()).toEqual(ids);
				expect(fresh.positions.map((p) => p.xAdvance)).toEqual([...advances]);
				shapeInto(font, input, output, options);
				expect(output.infos).toEqual(fresh.infos);
				expect(output.positions).toEqual(fresh.positions);
				shapeInto(font, input, output, {
					...options,
					features: [feature("kern", false)],
				});
				expect(output.glyphIds()).toEqual(ids);
				expect(output.positions.map((p) => p.xAdvance)).toEqual(
					ids.map((id) => widths[id]),
				);
			}
		}
	}
});

test("a hidden character cannot become the base of a fallback accent", () => {
	for (const direction of ["ltr", "rtl"] as const) {
		for (const flags of [
			BufferFlags.Default,
			BufferFlags.RemoveDefaultIgnorables,
			BufferFlags.PreserveDefaultIgnorables,
		]) {
			const input = new UnicodeBuffer().addStr("q\u00ad\u0301").setFlags(flags);
			const result = shape(kerned, input, { direction });
			let x = 0;
			const origins = new Map<number, number>();
			for (const [i, info] of result.infos.entries()) {
				const pos = result.positions[i]!;
				origins.set(info.codepoint, x + pos.xOffset);
				x += pos.xAdvance;
			}
			expect(origins.get(0x301)! - origins.get(0x71)!).toBe(250);
		}
	}
});

for (const [base, accent] of [
	[0x0431, 0x0483],
	[0x1e922, 0x1e944],
]) {
	test(`U+${accent.toString(16)} gets the same fallback with or without a later Latin accent`, () => {
		const input = new UnicodeBuffer().addCodepoints([base, accent]);
		const first = shape(fallback, input).positions[1]!;
		const longer = shape(fallback, input.addStr("q\u0301"));
		expect(first).toEqual(longer.positions[1]!);
		expect(first.xAdvance).toBe(0);
		expect(first.yOffset).toBeGreaterThan(0);
	});
}

test("fallback centers a mark on the same base in either direction", () => {
	const input = new UnicodeBuffer().addStr("שָ");
	const output = new GlyphBuffer();
	for (const direction of ["ltr", "rtl", "ltr"] as const) {
		shapeInto(fallback, input, output, { direction });
		const mark = direction === "ltr" ? 1 : 0;
		const origin = mark === 1 ? output.positions[0]!.xAdvance : 0;
		expect(origin + output.positions[mark]!.xOffset + 50).toBe(300);
	}
});

test("a ligature is the nearest fallback base for a following mark", () => {
	const font = {
		...fallback,
		gdef: {
			glyphClassDef: {
				get: (id: number) =>
					id === 0xfb01 ? GlyphClass.Ligature : GlyphClass.Mark,
			},
		},
	} as unknown as Font;
	const result = shape(font, new UnicodeBuffer().addStr("ﬁ\u0301"));
	expect(result.positions[1]!.xAdvance).toBe(0);
	expect(result.positions[1]!.xOffset).toBe(-350);
});

for (const cp of [0x20dd, 0x20e3, 0x1bc9d, 0x62, 0x10301]) {
	test(`a later accent does not change class-zero U+${cp.toString(16)}`, () => {
		const font = {
			...fallback,
			glyphId: (code: number) => (code === 0x71 ? 1 : 2),
			advanceWidth: (id: number) => (id === 1 ? 600 : 100),
			gdef: {
				glyphClassDef: {
					get: (id: number) => (id === 1 ? GlyphClass.Base : GlyphClass.Mark),
				},
			},
		} as unknown as Font;
		const input = new UnicodeBuffer().addCodepoints([0x71, cp]);
		const out = new GlyphBuffer();
		shapeInto(font, input, out);
		const first = shape(font, input);
		expect(out.positions).toEqual(first.positions);
		shapeInto(font, input.addStr("q\u0301"), out);
		expect(first.positions[1]).toEqual(out.positions[1]);
		const mark = cp !== 0x62 && cp !== 0x10301;
		expect(first.positions[1]!.xOffset).toBe(mark ? -350 : 0);
		expect(first.getTotalAdvance().x).toBe(mark ? 600 : 700);

		out.initFromCodepoints([0x71, cp], [0, 0], font.glyphId);
		out.setAdvance(0, 600);
		out.setAdvance(1, 100);
		applyFallbackMarkPositioning(font, out.infos, out.positions);
		expect(out.positions).toEqual(first.positions);
	});
}

test("an already zero-width class-zero mark keeps its built-in placement", () => {
	const font = {
		...fallback,
		advanceWidth: (id: number) => (id === 0x71 ? 600 : 0),
		gdef: {
			glyphClassDef: {
				get: (id: number) => (id === 0x71 ? GlyphClass.Base : GlyphClass.Mark),
			},
		},
	} as unknown as Font;
	const input = new UnicodeBuffer().addStr("q\u20dd");
	const out = new GlyphBuffer();
	for (const tail of ["", "q\u0301"]) {
		shapeInto(font, input.addStr(tail), out);
		expect(out.positions[1]).toEqual({
			xAdvance: 0,
			yAdvance: 0,
			xOffset: 0,
			yOffset: 0,
		});
	}
});

for (const classes of ["glyph classes", "omitted glyph classes", "no GDEF"]) {
	test(`Lepcha fallback centers a zero-advance vowel with ${classes}`, async () => {
		const font = await Font.fromFile(
			"tests/fixtures/NotoSansLepcha-Regular.ttf",
		);
		const input = new UnicodeBuffer().addCodepoints([0x1c18, 0x1c2c, 0x1c37]);
		const positioned = shape(font, input);
		if (classes === "omitted glyph classes")
			font.gdef!.glyphClassDef = EMPTY_CLASS_DEF;
		if (classes === "no GDEF")
			Object.defineProperty(font, "gdef", { value: null });
		const output = new GlyphBuffer();
		output.initFromCodepointsWithFont(input.codepoints, input.clusters, font);
		for (let i = 0; i < output.length; i++) {
			output.setAdvance(i, font.advanceWidth(output.infos[i]!.glyphId));
		}

		applyFallbackMarkPositioning(font, output.infos, output.positions);
		expect(positioned.positions[1]!.xOffset).toBe(-515);
		expect(output.positions.map((pos) => pos.xOffset)).toEqual([0, -515, -515]);
		expect(output.positions[1]!.xAdvance).toBe(0);
	});
}

test("shaping infers an enclosing mark when GDEF omits the glyph class table", () => {
	const envelope = 0x20dd;
	const font = {
		...fallback,
		gdef: { glyphClassDef: EMPTY_CLASS_DEF },
		advanceWidth: (id: number) => (id === envelope ? 100 : 600),
	} as unknown as Font;
	const output = new GlyphBuffer();
	for (const text of ["q\u20dd", "q", "q\u20dd"]) {
		const input = new UnicodeBuffer().addStr(text);
		shapeInto(font, input, output);
		expect(output.positions).toEqual(shape(font, input).positions);
		expect(output.getTotalAdvance().x).toBe(600);
		if (input.length === 2) expect(output.positions[1]!.xOffset).toBe(-350);
	}
});

test("fallback infers enclosing marks without zeroing class-zero spacing vowels", () => {
	const input = new UnicodeBuffer().addCodepoints([0x71, 0x20dd, 0x0903]);
	const font = {
		...fallback,
		advanceWidth: (id: number) =>
			id === 0x20dd ? 100 : id === 0x0903 ? 200 : 600,
	} as unknown as Font;
	const buffer = new GlyphBuffer();
	buffer.initFromCodepointsWithFont(input.codepoints, input.clusters, font);
	buffer.setAdvance(0, 600);
	buffer.setAdvance(1, 100);
	buffer.setAdvance(2, 200);
	applyFallbackMarkPositioning(font, buffer.infos, buffer.positions);
	expect(buffer.positions.map((pos) => pos.xAdvance)).toEqual([600, 0, 200]);
	expect(buffer.positions.map((pos) => pos.xOffset)).toEqual([0, -350, 0]);
});

test("a zero-advance sign drawn beyond the pen keeps its built-in placement", () => {
	const font = {
		...fallback,
		advanceWidth: (id: number) => (id === 0x71 ? 260 : 0),
		gdef: {
			glyphClassDef: {
				get: (id: number) => (id === 0x71 ? GlyphClass.Base : GlyphClass.Mark),
			},
		},
		getGlyphBounds: () => ({ xMin: 100, xMax: 1028, yMin: -187, yMax: 741 }),
	} as unknown as Font;
	const output = shape(font, new UnicodeBuffer().addStr("q𛲝"));
	expect(output.positions[1]!.xOffset).toBe(0);
	expect(output.positions[1]!.xAdvance).toBe(0);
});

for (const [text, side] of [
	["שׁ", 1],
	["שׂ", 1],
	["בֹ", 1],
	["בֿ", 1],
	["בָ", -1],
	["بً", 1],
	["بٌ", 1],
	["بٍ", -1],
	["بَ", 1],
	["بِ", -1],
	["ܒܑ", 1],
	["กุ", -1],
	["ก่", 1],
	["ກຸ", -1],
	["ກ່", 1],
	["ཀཱ", -1],
	["ཀི", 1],
	["ཀུ", -1],
] as const) {
	test(`the fallback places ${text} on the correct side of the baseline`, () => {
		const input = new UnicodeBuffer().addStr(text);
		const rtl = input.codepoints[0]! < 0x800;
		const font = {
			...fallback,
			// This fixture supplies separate marks so it exercises placement.
			glyphId: (cp: number) => (cp >= 0xfb1d && cp <= 0xfb4e ? 0 : cp),
		} as unknown as Font;
		const result = shape(font, input, { direction: rtl ? "rtl" : "ltr" });
		expect(Math.sign(result.positions[rtl ? 0 : 1]!.yOffset)).toBe(side);
	});
}

test("fallback marks use the active outlines and advance after a change of weight", async () => {
	const font = await Font.fromFile("docs/public/fonts/Inter-Variable.ttf");
	Object.defineProperties(font, {
		gpos: { value: null },
		gsub: { value: null },
	});
	const face = new Face(font);
	const input = new UnicodeBuffer().addStr("q\u0301");
	const out = new GlyphBuffer();
	// Reference positions from Inter without GPOS or GSUB.
	for (const [wght, advance, x, y] of [
		[400, 1254, -966, -2],
		[900, 1322, -1072, 4],
		[400, 1254, -966, -2],
	] as const) {
		face.setVariations({ wght });
		shapeInto(face, input, out);
		const [base, mark] = out.positions;
		expect(base!.xAdvance).toBe(advance);
		expect([mark!.xOffset, mark!.yOffset]).toEqual([x, y]);
	}
});

test("fallback accents use their ink bounds above and below the base", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	Object.defineProperty(font, "gpos", { value: null });
	const input = new UnicodeBuffer().addStr("q\u0323");
	const result = shape(font, input);
	// The top of the dot must be 128 units below the descender of q.
	expect(result.positions[1]!.yOffset).toBe(-418 - 128 + 183);
	expect(result.positions[1]!.xOffset).toBe(-875);
});

test("two fallback accents above one base stack without overlapping", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	Object.defineProperty(font, "gpos", { value: null });
	const result = shape(font, new UnicodeBuffer().addStr("q\u0301\u0308"));
	const acute = font.getGlyphBounds(result.infos[1]!.glyphId)!;
	const dots = font.getGlyphBounds(result.infos[2]!.glyphId)!;
	const top = acute.yMax + result.positions[1]!.yOffset;
	const bottom = dots.yMin + result.positions[2]!.yOffset;
	expect(bottom - top).toBe(128);
});

test("manual fallback attachment honors the advance after kerning", () => {
	const run = new GlyphBuffer();
	run.initFromCodepoints([0x54, 0x308, 0x6f], [0, 0, 2], (cp) => cp);
	for (const [i, info] of run.infos.entries())
		run.setAdvance(i, kerned.advanceWidth(info.glyphId));
	applyFallbackKerning(kerned, run.infos, run.positions);
	applyFallbackMarkPositioning(kerned, run.infos, run.positions);
	expect(run.positions[0]!.xAdvance).toBe(520);
	expect(run.positions[0]!.xAdvance + run.positions[1]!.xOffset).toBe(250);
	expect(run.positions).toEqual(
		shape(kerned, new UnicodeBuffer().addStr("T\u0308o")).positions,
	);
});

test("manual marks keep a base with an explicitly adjusted zero advance", () => {
	const run = new GlyphBuffer();
	run.initFromCodepoints([0x54, 0x308, 0x6f], [0, 0, 2], (cp) => cp);
	run.setAdvance(2, 600);
	applyFallbackMarkPositioning(kerned, run.infos, run.positions);
	expect(run.positions[1]!.xOffset).toBe(250);
});
