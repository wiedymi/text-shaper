import { expect, test } from "bun:test";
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
