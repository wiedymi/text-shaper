import { expect, test } from "bun:test";
import { Font, GlyphBuffer, shape, UnicodeBuffer } from "../../src/index.ts";

test("serialization includes the cluster and advance of every glyph", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoNaskhArabic[wght].ttf");
	const run = shape(font, new UnicodeBuffer().addStr("ب"), {
		direction: "rtl",
	});
	// hb-shape --no-glyph-names on the same font.
	expect(run.serialize()).toBe("[321=0@308,-31+0|14=0+772]");
});

test("serialization keeps vertical and combined advances", () => {
	const run = new GlyphBuffer();
	run.initFromCodepoints([14, 17, 19], [2, 1, 0], (id) => id);
	run.setAdvance(0, 0, -1703);
	run.setAdvance(1, 100, 4);
	run.setAdvance(2, -10);
	expect(run.serialize()).toBe("[14=2+0,-1703|17=1+100,4|19=0+-10]");
});
