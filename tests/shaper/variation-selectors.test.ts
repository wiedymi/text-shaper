import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { GlyphBuffer } from "../../src/buffer/glyph-buffer.ts";
import { UnicodeBuffer } from "../../src/buffer/unicode-buffer.ts";
import { Font } from "../../src/font/font.ts";
import type { CmapTable } from "../../src/font/tables/cmap.ts";
import { feature } from "../../src/shaper/features.ts";
import { releaseBuffer, shape, shapeInto } from "../../src/shaper/shaper.ts";
import { applyVariationSelectors } from "../../src/shaper/variation-selectors.ts";
import {
	BufferFlags,
	ClusterLevel,
	Direction,
	type GlyphInfo,
	type GlyphPosition,
} from "../../src/types.ts";

const INTER_PATH = "tests/fixtures/Inter-Regular.woff2";
const ARIAL_PATH = "/System/Library/Fonts/Supplemental/Arial.ttf";
const APPLE_COLOR_EMOJI_PATH = "/System/Library/Fonts/Apple Color Emoji.ttc";
const HIRAGINO_GB_PATH = "/System/Library/Fonts/Hiragino Sans GB.ttc";

function loadCollectionFace(path: string): Font {
	const raw = readFileSync(path);
	const buffer = raw.buffer.slice(
		raw.byteOffset,
		raw.byteOffset + raw.byteLength,
	) as ArrayBuffer;
	const collection = Font.collection(buffer);
	if (!collection) throw new Error(`not a font collection: ${path}`);
	return collection.get(0);
}

function shapeText(font: Font, text: string): GlyphInfo[] {
	const unicodeBuffer = new UnicodeBuffer();
	unicodeBuffer.addStr(text);
	const glyphBuffer = shape(font, unicodeBuffer);
	const infos = glyphBuffer.infos.map((info) => ({ ...info }));
	releaseBuffer(glyphBuffer);
	return infos;
}

function shapePositionedText(
	font: Font,
	text: string,
): { infos: GlyphInfo[]; positions: GlyphPosition[] } {
	const unicodeBuffer = new UnicodeBuffer();
	unicodeBuffer.addStr(text);
	const glyphBuffer = shape(font, unicodeBuffer);
	const result = {
		infos: glyphBuffer.infos.map((info) => ({ ...info })),
		positions: glyphBuffer.positions.map((position) => ({ ...position })),
	};
	releaseBuffer(glyphBuffer);
	return result;
}

test("format 14 remaps the base and merges then removes the selector", () => {
	const baseCodepoint = 0x793c;
	const selectorCodepoint = 0xfe00;
	const cmap = {
		version: 0,
		numTables: 2,
		encodingRecords: [],
		bestSubtable: {
			format: 12,
			groups: [],
			lookup: (codepoint: number) => (codepoint === baseCodepoint ? 10 : 0),
		},
		subtables: new Map([
			[
				"0-5",
				{
					format: 14,
					varSelectorRecords: [],
					lookup: () => undefined,
					lookupVariation: (codepoint: number, selector: number) =>
						codepoint === baseCodepoint && selector === selectorCodepoint
							? 42
							: undefined,
				},
			],
		]),
	} as CmapTable;
	const font = { cmap } as unknown as Font;
	const buffer = new GlyphBuffer();
	buffer.initFromInfos([
		{ glyphId: 10, cluster: 3, mask: 0xffffffff, codepoint: baseCodepoint },
		{
			glyphId: 0,
			cluster: 4,
			mask: 0xffffffff,
			codepoint: selectorCodepoint,
		},
	]);

	expect(applyVariationSelectors(font, buffer)).toBe(true);
	expect(buffer.infos[0]?.glyphId).toBe(42);
	expect(buffer.infos[1]?.cluster).toBe(3);

	buffer.compact();
	expect(buffer.infos).toEqual([
		{ glyphId: 42, cluster: 3, mask: 0xffffffff, codepoint: baseCodepoint },
	]);
});

test("GSUB can give an unmatched variation selector a visible glyph", async () => {
	const font = await Font.fromFile(
		"tests/fixtures/variation-selector-substitution.ttf",
	);
	const output = new GlyphBuffer();
	// U+FE0F selects glyph 5 through cmap for A and through GSUB after B.
	for (const level of [
		ClusterLevel.MonotoneGraphemes,
		ClusterLevel.MonotoneCharacters,
		ClusterLevel.Characters,
	]) {
		for (const flags of [
			BufferFlags.Default,
			BufferFlags.PreserveDefaultIgnorables,
			BufferFlags.RemoveDefaultIgnorables,
		]) {
			const input = new UnicodeBuffer().addStr("B\ufe0fA", 17);
			input.setClusterLevel(level).setFlags(flags);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([3, 5, 2]);
			expect(output.clusters()).toEqual([
				17,
				level === ClusterLevel.MonotoneGraphemes ? 17 : 18,
				19,
			]);
			expect(output.positions.map((position) => position.xAdvance)).toEqual([
				400, 400, 400,
			]);
			expect(output.infos).toEqual(shape(font, input).infos);
			const disabled = { features: [feature("ccmp", false)] };
			shapeInto(font, input, output, disabled);
			expect(output.glyphIds()).toEqual([3, 2]);
			input.clear().addStr("A\ufe0fB", 17);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([5, 3]);
			expect(output.clusters()).toEqual([17, 19]);
			input.setDirection(Direction.BTT);
			shapeInto(font, input, output);
			expect(output.glyphIds()).toEqual([3, 5]);
		}
	}
});

describe("variation selectors and positioning", () => {
	let font: Font;

	beforeAll(async () => {
		font = await Font.fromFile(INTER_PATH);
	});

	test("leading selectors have no base and take no space in fresh or reused runs", () => {
		const reused = new GlyphBuffer();
		const space = font.glyphId(0x20);
		for (const text of ["\ufe0f", "\u{e0100}A", "\ufe0f\ufe00A\ufe0f", "A"]) {
			const input = new UnicodeBuffer().addStr(text, 7);
			const fresh = shape(font, input);
			shapeInto(font, input, reused);
			expect(reused.infos).toEqual(fresh.infos);
			expect(reused.positions).toEqual(fresh.positions);
			const base = input.codepoints.indexOf(0x41);
			const leading = base < 0 ? input.length : base;
			expect(fresh.length).toBe(leading + Number(base >= 0));
			for (let i = 0; i < leading; i++) {
				expect(fresh.infos[i]!.glyphId).toBe(space);
				expect(fresh.infos[i]!.cluster).toBe(7);
				expect(fresh.positions[i]!.xAdvance).toBe(0);
			}
			if (base >= 0) {
				expect(fresh.infos[base]!.cluster).toBe(7 + base);
				expect(fresh.positions[base]!.xAdvance).toBe(
					font.advanceWidth(font.glyphId(0x41)),
				);
			}
		}
	});

	test("leading selectors respect character clusters and ignorable flags", () => {
		const input = new UnicodeBuffer()
			.addStr("\ufe00\ufe0fA")
			.setClusterLevel(ClusterLevel.Characters);
		expect(shape(font, input).clusters()).toEqual([0, 1, 2]);
		input.setFlags(BufferFlags.RemoveDefaultIgnorables);
		expect(shape(font, input).clusters()).toEqual([2]);
		input.setFlags(BufferFlags.PreserveDefaultIgnorables);
		expect(shape(font, input).glyphIds()).toEqual(
			input.codepoints.map((cp) => font.glyphId(cp)),
		);
	});

	test("BTT keeps unpaired leading selectors apart from a following variation sequence", () => {
		const input = new UnicodeBuffer()
			.addStr("\ufe0f\u{e0100}A\ufe0f", 7)
			.setDirection(Direction.BTT)
			.setClusterLevel(ClusterLevel.Characters);
		const output = new GlyphBuffer();
		shapeInto(font, input, output);
		expect(output.clusters()).toEqual([9, 7, 8]);
		expect(output.glyphIds()).toEqual([
			font.glyphId(0x41),
			font.glyphId(0x20),
			font.glyphId(0x20),
		]);
		expect(output.positions.map((p) => p.yAdvance)).toEqual([-2478, 0, 0]);
		expect(output.infos).toEqual(shape(font, input).infos);
		input.setFlags(BufferFlags.RemoveDefaultIgnorables);
		shapeInto(font, input, output);
		expect(output.clusters()).toEqual([9]);
		input.setFlags(BufferFlags.PreserveDefaultIgnorables);
		shapeInto(font, input, output);
		expect(output.glyphIds()).toEqual([
			font.glyphId(0x41),
			font.glyphId(0xfe0f),
			font.glyphId(0xe0100),
		]);
	});

	test("reused runs honor custom glyph mappings after a cached run", async () => {
		const other = await Font.fromFile(INTER_PATH);
		const input = new UnicodeBuffer().addStr("AB".repeat(12));
		const out = new GlyphBuffer();
		shapeInto(other, input, out);
		const mapped = other.glyphId(0x43);
		other.glyphId = () => mapped;
		shapeInto(other, input, out);
		expect(out.glyphIds()).toEqual(Array(input.length).fill(mapped));
	});

	test("a selector does not interrupt adjacent pair positioning", () => {
		const pair = shapePositionedText(font, "AV");
		const pairWithSelector = shapePositionedText(font, "A\uFE0FV");

		expect(pairWithSelector.infos.map((info) => info.glyphId)).toEqual(
			pair.infos.map((info) => info.glyphId),
		);
		expect(pairWithSelector.positions).toEqual(pair.positions);
	});
});

const describeEmoji = existsSync(APPLE_COLOR_EMOJI_PATH)
	? describe
	: describe.skip;

describeEmoji("VS16 emoji-presentation sequences (Apple Color Emoji)", () => {
	let font: Font;

	beforeAll(() => {
		font = loadCollectionFace(APPLE_COLOR_EMOJI_PATH);
	});

	test("U+2764 U+FE0F shapes to the bare heart glyph only", () => {
		const bare = shapeText(font, "❤");
		const vs16 = shapeText(font, "❤️");
		expect(bare.length).toBe(1);
		expect(vs16.length).toBe(1);
		expect(vs16[0]?.glyphId).toBe(bare[0]?.glyphId ?? -1);
	});

	test("the dropped selector merges into the base cluster", () => {
		const infos = shapeText(font, "x⚠️");
		expect(infos.length).toBe(2);
		expect(infos[1]?.glyphId).toBe(font.glyphId(0x26a0));
		expect(infos[1]?.cluster).toBe(1);
	});

	test("plain emoji text is unaffected", () => {
		const infos = shapeText(font, "✅\u{1F525}");
		expect(infos.length).toBe(2);
		expect(infos[0]?.glyphId).toBe(font.glyphId(0x2705));
	});
});

const describeIvs = existsSync(HIRAGINO_GB_PATH) ? describe : describe.skip;

describeIvs("cmap format 14 variation glyphs (Hiragino Sans GB)", () => {
	let font: Font;

	beforeAll(() => {
		font = loadCollectionFace(HIRAGINO_GB_PATH);
	});

	test("U+793C U+FE00 selects the non-default variation glyph", () => {
		const defaultGlyph = font.glyphId(0x793c);
		const infos = shapeText(font, "礼︀");
		expect(infos.length).toBe(1);
		expect(infos[0]?.glyphId).not.toBe(0);
		expect(infos[0]?.glyphId).not.toBe(defaultGlyph);
	});

	test("a base without a variation mapping keeps its default glyph", () => {
		const defaultGlyph = font.glyphId(0x4e00);
		const infos = shapeText(font, "一︀");
		expect(infos.length).toBe(1);
		expect(infos[0]?.glyphId).toBe(defaultGlyph);
	});
});

const describeArial = existsSync(ARIAL_PATH) ? describe : describe.skip;

describeArial("selectors without format 14 coverage (Arial)", () => {
	let font: Font;

	beforeAll(async () => {
		font = await Font.fromFile(ARIAL_PATH);
	});

	test("U+FE0F after a base is dropped instead of shaping as .notdef", () => {
		const infos = shapeText(font, "a️");
		expect(infos.length).toBe(1);
		expect(infos[0]?.glyphId).toBe(font.glyphId(0x61));
	});

	test("text without selectors is unaffected", () => {
		const infos = shapeText(font, "ab");
		expect(infos.length).toBe(2);
	});
});
