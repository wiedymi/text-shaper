import { expect, test } from "bun:test";
import { GlyphBuffer } from "../../src/buffer/glyph-buffer.ts";
import { UnicodeBuffer } from "../../src/buffer/unicode-buffer.ts";
import { Font } from "../../src/font/font.ts";
import { shape, shapeInto } from "../../src/shaper/shaper.ts";
import { BufferFlags } from "../../src/types.ts";

test("fresh and reused buffers handle selectors, zero-width characters and missing ideographic spaces", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const space = font.glyphId(0x20);
	expect(font.glyphId(0x3000)).toBe(0);
	const reused = new GlyphBuffer();
	for (const flags of [
		BufferFlags.Default,
		BufferFlags.RemoveDefaultIgnorables,
		BufferFlags.PreserveDefaultIgnorables,
	]) {
		const input = new UnicodeBuffer()
			.addStr("A\u{e0100}\u200b\u3000B")
			.setFlags(flags);
		const result = shape(font, input);
		shapeInto(font, input, reused);
		expect(reused.infos).toEqual(result.infos);
		expect(reused.positions).toEqual(result.positions);
		const remove = flags === BufferFlags.RemoveDefaultIgnorables;
		expect(result.infos.map((info) => info.cluster)).toEqual(
			remove ? [0, 3, 4] : [0, 2, 3, 4],
		);
		const wide = remove ? 1 : 2;
		expect(result.infos[wide]!.glyphId).toBe(space);
		expect(result.positions[wide]!.xAdvance).toBe(font.unitsPerEm);
		if (flags === BufferFlags.Default) {
			expect(result.infos[1]!.glyphId).toBe(space);
			expect(result.positions[1]!.xAdvance).toBe(0);
		} else if (!remove) {
			expect(result.infos[1]!.glyphId).toBe(font.glyphId(0x200b));
		}
	}
});
