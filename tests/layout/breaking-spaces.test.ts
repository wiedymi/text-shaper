import { expect, test } from "bun:test";
import {
	analyzeLineBreaks,
	breakIntoLines,
	BufferFlags,
	calculateLineWidth,
	canBreakAt,
	ClusterLevel,
	Direction,
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";

const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
const origin = 2 ** 32 + 17;

function checkWrap(
	text: string,
	preferred: number,
	nominal = font.glyphId(0x20),
	sourceBreak = 2,
) {
	const analysis = analyzeLineBreaks(text);
	expect(canBreakAt(analysis, sourceBreak)).toBe(preferred === sourceBreak);
	const input = new UnicodeBuffer().addStr(text, origin);
	const reused = new GlyphBuffer();
	for (const direction of [Direction.LTR, Direction.RTL]) {
		input.setDirection(direction);
		const rtl = direction === Direction.RTL;
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			input.setClusterLevel(level);
			for (const flag of [
				BufferFlags.Default,
				BufferFlags.PreserveDefaultIgnorables,
			]) {
				input.setFlags(flag);
				const fresh = shape(font, input);
				shapeInto(font, input, reused);
				expect(reused.serialize()).toBe(fresh.serialize());
				const positions = rtl
					? reused.positions.toReversed()
					: reused.positions;
				const widths = positions.map((position) => position.xAdvance);
				const available = widths
					.slice(0, -1)
					.reduce((sum, width) => sum + width, 0);
				const total = reused.length;
				for (const spaceGlyph of [nominal, 0]) {
					const wrapped = breakIntoLines(reused, available, spaceGlyph);
					expect(wrapped.breakPoints).toEqual([
						rtl ? total - preferred : preferred,
					]);
					expect(wrapped.lines.map(calculateLineWidth)).toEqual([
						widths.slice(0, preferred).reduce((sum, width) => sum + width, 0),
						widths.slice(preferred).reduce((sum, width) => sum + width, 0),
					]);
					const fromCopies = wrapped.lines.flatMap((item) =>
						rtl ? item.clusters().reverse() : item.clusters(),
					);
					expect(fromCopies).toEqual(
						rtl ? reused.clusters().reverse() : reused.clusters(),
					);
				}
				const widthOnly = breakIntoLines(reused, available);
				expect(widthOnly.breakPoints).toEqual([rtl ? 1 : total - 1]);
				expect(fresh.serialize()).toBe(reused.serialize());
			}
		}
	}
}

test("line wrapping prefers breaking spaces with distinct glyphs", () => {
	for (const space of [
		"\t",
		"\u1680",
		"\u2000",
		"\u2001",
		"\u2002",
		"\u2003",
		"\u2004",
		"\u2005",
		"\u2006",
		"\u2008",
		"\u2009",
		"\u200a",
		"\u205f",
		"\u3000",
	]) {
		expect(font.glyphId(space.codePointAt(0)!)).not.toBe(font.glyphId(0x20));
		checkWrap(`A${space}BA`, 2);
	}
});

test("line wrapping honors nonbreaking space and word joiner controls", () => {
	for (const space of ["\u00a0", "\u2007", "\u202f"])
		checkWrap(`A${space}BA`, 3);
	checkWrap("A\u2003\u2060BA", 4);
});

test("a breaking space keeps its Unicode class when it shares the supplied glyph", () => {
	checkWrap("(\u2003BA", 2, font.glyphId(0x2003));
});

for (const [name, space] of [
	["an em space", "\u2003"],
	["a tab", "\t"],
]) {
	test(`line wrapping prefers the break after marks that follow ${name}`, () => {
		for (const marks of ["\u0301", "\u0327\u0301", "\u200c"]) {
			const text = `A${space}${marks}BA`;
			expect(canBreakAt(analyzeLineBreaks(text), 2)).toBe(false);
			const split = 2 + marks.length;
			checkWrap(text, split, font.glyphId(0x20), split);
		}
	});
}
