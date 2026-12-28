import { expect, test } from "bun:test";
import {
	BufferFlags,
	Font,
	GlyphBuffer,
	UnicodeBuffer,
	breakIntoLines,
	shape,
	shapeInto,
} from "../../src/index.ts";

for (const mapping of ["cached", "custom"]) {
	test(`edited glyphs cannot carry substitution history into a ${mapping} mapping`, async () => {
		const mongolian = await Font.fromFile(
			"tests/fixtures/NotoSansMongolian-Regular.ttf",
		);
		const latin = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
		if (mapping === "custom") latin.glyphId = latin.glyphId.bind(latin);
		const output = new GlyphBuffer();
		const first = new UnicodeBuffer().addStr("\u1820\u1820\u180c\u1820");
		shapeInto(mongolian, first, output);
		// A substituted selector is visible here. Edit its public code point.
		expect(output.infos[2]!.glyphId).toBe(1469);
		output.infos[2]!.codepoint = 0x2d;

		const next = new UnicodeBuffer()
			.addStr("AB\u00adC")
			.setFlags(BufferFlags.RemoveDefaultIgnorables);
		shapeInto(latin, next, output);
		expect(output.clusters()).toEqual([0, 1, 3]);
	});
}

test("appending text in chunks keeps the same wrapping as one string", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	for (const input of [
		new UnicodeBuffer().addStr("A").addStr("B"),
		new UnicodeBuffer().addStr("A").addCodepoints([66]),
	]) {
		const run = shape(font, input);
		expect(breakIntoLines(run, 1413).breakPoints).toEqual([1]);
		expect(run.clusters()).toEqual([0, 1]);
	}
});

test("all append methods continue the last cluster unless given a new origin", () => {
	const buffer = new UnicodeBuffer()
		.addStr("A😀", 7)
		.addCodepoint(66)
		.addStr("")
		.addCodepoints([67, 68])
		.addStr("F")
		.addStr("G", 0)
		.addCodepoints([72], 0)
		.addCodepoint(73, 0);
	expect(buffer.clusters).toEqual([7, 8, 9, 10, 11, 12, 0, 0, 0]);
	expect(buffer.clear().addStr("ok").clusters).toEqual([0, 1]);
});

test("appending a buffer to itself consumes only the initial code points", () => {
	const input = new UnicodeBuffer().addStr("A😀");
	// Bound the probe even if iteration accidentally follows the growing array.
	const source = new Proxy(input.codepoints, {
		get(target, key, receiver) {
			if (target.length > 4) throw new Error("read past the original input");
			return Reflect.get(target, key, receiver);
		},
	});
	input.addCodepoints(source, 2);
	expect(input.codepoints).toEqual([65, 0x1f600, 65, 0x1f600]);
	expect(input.clusters).toEqual([0, 1, 2, 3]);
});

test("reinitializing pooled glyphs discards their previous ligature membership", () => {
	const buffer = new GlyphBuffer();
	buffer.initFromCodepoints([1], [0], (cp) => cp);
	buffer.ligatureComponents = new Map([[buffer.infos[0]!, 2]]);
	buffer.initFromCodepoints([2], [1], (cp) => cp);
	expect(buffer.ligatureComponents?.get(buffer.infos[0]!)).toBeUndefined();
});

test("direct font and glyph initializers discard stale component maps", () => {
	const buffer = new GlyphBuffer();
	const font = { glyphId: (cp: number) => cp } as Parameters<
		GlyphBuffer["initFromCodepointsWithFont"]
	>[2];
	buffer.initFromCodepointsWithFont([1], [0], font);
	buffer.ligatureComponents = new Map([[buffer.infos[0]!, 2]]);
	buffer.initFromInfos(buffer.infos.slice());
	expect(buffer.ligatureComponents?.get(buffer.infos[0]!)).toBeUndefined();
	buffer.ligatureComponents = new Map([[buffer.infos[0]!, 2]]);
	buffer.initFromCodepointsWithFont([2], [1], font);
	expect(buffer.ligatureComponents?.get(buffer.infos[0]!)).toBeUndefined();
});

test("range reversal tracks deleted glyphs before positions are allocated", () => {
	const buffer = new GlyphBuffer();
	buffer.infos = new UnicodeBuffer().addStr("abcd").toGlyphInfos();
	buffer.markDeleted(0);
	buffer.reverseRange(0, buffer.length);
	buffer.compact();
	expect(buffer.clusters()).toEqual([3, 2, 1]);
	expect(buffer.positions).toEqual([]);
});
