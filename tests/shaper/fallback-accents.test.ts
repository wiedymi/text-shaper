import { expect, test } from "bun:test";
import { GlyphClass } from "../../src/types.ts";
import { Font, GlyphBuffer, UnicodeBuffer, shape } from "../../src/index.ts";
import { applyFallbackMarkPositioning } from "../../src/shaper/fallback.ts";

test("fallback placement distinguishes above and below marks on consecutive bases", () => {
	const font = {
		gdef: null,
		unitsPerEm: 1000,
		advanceWidth: (id: number) => (id < 128 ? 500 : 0),
	} as unknown as Font;
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints(
		[97, 0x301, 0x323, 98, 0x327],
		[0, 0, 0, 3, 3],
		(cp) => cp,
	);
	buffer.positions[3].xOffset = 100;
	applyFallbackMarkPositioning(font, buffer.infos, buffer.positions);
	expect(buffer.positions.map((p) => [p.xOffset, p.yOffset])).toEqual([
		[0, 0],
		[-250, 700],
		[-250, -150],
		[100, 0],
		[-150, -150],
	]);
});

const path = "reference/rustybuzz/benches/fonts/RobotoMono-Regular.ttf";
test.skipIf(!(await Bun.file(path).exists()))(
	"full-cell monospaced accents share the base origin",
	async () => {
		const font = await Font.fromFile(path);
		const input = new UnicodeBuffer().addCodepoints([118, 0x303, 0x309, 0x323]);
		const out = shape(font, input, { script: "latn" });
		expect(
			out.positions.map((p) => [p.xAdvance, p.xOffset, p.yOffset]),
		).toEqual([
			[1229, 0, 0],
			[0, -1229, 0],
			[0, -1229, 0],
			[0, -1229, 0],
		]);
	},
);

test.skipIf(!(await Bun.file(path).exists()))(
	"preserve supported intermediate compositions in a limited font",
	async () => {
		const font = await Font.fromFile(path);
		const input = new UnicodeBuffer().addCodepoints([117, 0x303, 0x301]);
		const out = shape(font, input, { script: "latn" });
		expect(out.infos.map((g) => g.glyphId)).toEqual([334, 372]);
		expect(out.infos.map((g) => g.cluster)).toEqual([0, 0]);
	},
);

test("fallback retains Kana voicing and both ends of the combining half marks", () => {
	const font = {
		gdef: null,
		unitsPerEm: 1000,
		advanceWidth: () => 500,
	} as unknown as Font;
	for (const cp of [0x3099, 0x309a, 0x309b, 0xfe1f, 0xfe20, 0xfe2f, 0xfe30]) {
		const buffer = new GlyphBuffer();
		buffer.initFromCodepoints([0x304b, cp], [0, 1], (c) => c);
		buffer.positions[1]!.xAdvance = 500;
		applyFallbackMarkPositioning(font, buffer.infos, buffer.positions);
		const mark = cp <= 0x309a || (cp >= 0xfe20 && cp <= 0xfe2f);
		expect(buffer.positions[1]!.xAdvance).toBe(mark ? 0 : 500);
	}
});

test("fallback detection respects range boundaries and does not wrap high code points", () => {
	const font = {
		gdef: {
			glyphClassDef: {
				get: (id: number) => (id === 2 ? GlyphClass.Mark : GlyphClass.Base),
			},
		},
		unitsPerEm: 1000,
		advanceWidth: () => 500,
	} as unknown as Font;
	for (const cp of [
		0x2ff, 0x300, 0x31f, 0x320, 0x36f, 0x370, 0x10301, 0x100000301,
	]) {
		const buffer = new GlyphBuffer();
		buffer.initFromCodepoints([97, cp], [0, 1], (c) => (c === 97 ? 1 : 2));
		buffer.positions[1]!.xAdvance = 500;
		applyFallbackMarkPositioning(font, buffer.infos, buffer.positions);
		expect(buffer.positions[1]!.xAdvance).toBe(
			cp >= 0x300 && cp < 0x370 ? 0 : 500,
		);
	}
});
