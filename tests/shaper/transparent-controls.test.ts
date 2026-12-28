import { expect, test } from "bun:test";
import {
	BufferFlags,
	ClusterLevel,
	Direction,
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";
import { feature } from "../../src/shaper/features.ts";

const inter = await Font.fromFile("docs/public/fonts/Inter-Variable.ttf");
const recursive = await Font.fromFile(
	"docs/public/fonts/Recursive-Variable.ttf",
);

test("default ignorables do not become missing glyphs in a font without a space", async () => {
	const font = await Font.fromFile("tests/fixtures/khmer-sinhala.ttf");
	expect(font.glyphId(0x20)).toBe(0);
	const input = new UnicodeBuffer().addStr("ញ\u200bញ\u2060x\u00adញ", 31);
	const out = new GlyphBuffer();
	for (const direction of [Direction.LTR, Direction.RTL, Direction.TTB, Direction.BTT]) {
		const backwards = direction === Direction.RTL || direction === Direction.BTT;
		const ids = backwards ? [1, 0, 1, 1] : [1, 1, 0, 1];
		const clusters = backwards ? [36, 34, 32, 31] : [31, 33, 35, 37];
		input.setDirection(direction);
		for (const flag of [
			BufferFlags.PreserveDefaultIgnorables,
			BufferFlags.Default,
			BufferFlags.RemoveDefaultIgnorables,
		]) {
			input.setFlags(flag);
			shapeInto(font, input, out, { script: "latn" });
			if (flag === BufferFlags.PreserveDefaultIgnorables) {
				expect(out.length).toBe(7);
				expect(out.glyphIds().filter((id) => id === 0)).toHaveLength(4);
			} else {
				expect(out.glyphIds()).toEqual(ids);
				expect(out.clusters()).toEqual(clusters);
				expect(out.positions).toEqual(shape(font, input, { script: "latn" }).positions);
			}
		}
	}
});

test("bottom-to-top composition merges a skipped soft hyphen", () => {
	const input = new UnicodeBuffer()
		.addStr("\u0301\u00adA", 4)
		.setDirection(Direction.BTT);
	const out = new GlyphBuffer();
	for (const level of [
		ClusterLevel.MonotoneGraphemes,
		ClusterLevel.MonotoneCharacters,
		ClusterLevel.Characters,
	]) {
		input.setClusterLevel(level);
		shapeInto(inter, input, out);
		expect(out.glyphIds()).toEqual([6, 1777]);
		expect(out.clusters()).toEqual(
			level === ClusterLevel.Characters ? [6, 5] : [4, 4],
		);
		expect(shape(inter, input).infos).toEqual(out.infos);
	}
});

for (const [direction, first, middle, precise] of [
	[Direction.LTR, [4, 7], [4, 7, 7], [4, 7, 8]],
	[Direction.TTB, [4, 7], [4, 7, 7], [4, 7, 8]],
	[Direction.RTL, [7, 4], [5, 5, 4], [8, 7, 4]],
	[Direction.BTT, [4, 4], [5, 5, 4], [7, 8, 4]],
] as const) {
	test(`removing controls in ${Direction[direction]} preserves whole clusters`, () => {
		const out = new GlyphBuffer();
		for (const [text, level, expected] of [
			["\u00ad\u00adq\u0301", ClusterLevel.MonotoneGraphemes, [4, 4]],
			["\u00ad\u00adq\u0301", ClusterLevel.MonotoneCharacters, first],
			["q\u00ad\u00adq\u0301", ClusterLevel.MonotoneGraphemes, middle],
			["q\u00ad\u00adq\u0301", ClusterLevel.Characters, precise],
			["q\u00ad", ClusterLevel.MonotoneGraphemes, [4]],
			["\u00ad\u00ad", ClusterLevel.MonotoneGraphemes, []],
		] as const) {
			const input = new UnicodeBuffer()
				.addStr(text, 4)
				.setDirection(direction)
				.setClusterLevel(level)
				.setFlags(BufferFlags.RemoveDefaultIgnorables);
			shapeInto(inter, input, out);
			expect(out.clusters()).toEqual([...expected]);
			expect(shape(inter, input).infos).toEqual(out.infos);
		}
	});
}

test("removing only part of a cluster leaves the next cluster unchanged", () => {
	const input = new UnicodeBuffer()
		.addStr("q\u200dq", 4)
		.setFlags(BufferFlags.RemoveDefaultIgnorables)
		.setDirection(Direction.RTL);
	expect(shape(inter, input).clusters()).toEqual([6, 4]);
});

for (const cp of [0xad, 0x34f, 0x61c, 0x200b, 0x200e, 0x200f, 0x2060, 0xfeff]) {
	const name = "U+" + cp.toString(16);
	test(`Inter composes through ${name} and retains the skipped control`, () => {
		const input = new UnicodeBuffer().addCodepoints([65, cp, 0x301]);
		const composed = shape(inter, input);
		expect(composed.glyphIds()).toEqual([6, 1777]);
		expect(composed.clusters()).toEqual([0, 0]);
		input.setFlags(BufferFlags.RemoveDefaultIgnorables);
		const reused = new GlyphBuffer();
		shapeInto(inter, input, reused);
		expect(reused.glyphIds()).toEqual([6]);
		expect(input.codepoints).toEqual([65, cp, 0x301]);
	});
	test(`Recursive sees the capital before ${name} in contextual substitution`, () => {
		const input = new UnicodeBuffer().addCodepoints([65, cp, 0x301]);
		const result = shape(recursive, input);
		expect(result.glyphIds()).toEqual([7, 1, 855]);
		expect(result.positions[2]!.xOffset).toBe(-320);
	});
}

test("Latin composition distinguishes a joiner from a non-joiner", () => {
	for (const [cp, ids] of [
		[0x200d, [6, 1777]],
		[0x200c, [2, 1777, 1770]],
	] as const) {
		const input = new UnicodeBuffer().addCodepoints([65, cp, 0x301]);
		expect(shape(inter, input).glyphIds()).toEqual([...ids]);
		expect(
			shape(inter, input, { features: [feature("ccmp", false)] }).glyphIds(),
		).toEqual([2, 1777, 1770]);
	}
});

const noto = "reference/rustybuzz/benches/fonts/NotoSans-Regular.ttf";
test.skipIf(!(await Bun.file(noto).exists()))(
	"a soft hyphen leaves fi ligation active and retains its own character index",
	async () => {
		const font = await Font.fromFile(noto);
		const input = new UnicodeBuffer().addStr("f\u00adi");
		const result = shape(font, input);
		expect(result.glyphIds()).toEqual([1654, 3]);
		expect(result.clusters()).toEqual([0, 0]);
		input.setClusterLevel(ClusterLevel.Characters);
		expect(shape(font, input).clusters()).toEqual([0, 1]);
		input.setFlags(BufferFlags.RemoveDefaultIgnorables);
		expect(shape(font, input).glyphIds()).toEqual([1654]);
	},
);

test("a substituted Mongolian selector stays visible when a later lookup restores its original ID", async () => {
	const font = await Font.fromFile(
		"tests/fixtures/NotoSansMongolian-Regular.ttf",
	);
	// The second variation selector requests the third medial form of A.
	// The font changes glyph 1469 to 1470 and then back to 1469.
	const input = new UnicodeBuffer().addStr("\u1820\u1820\u180c\u1820");
	const disabled = [
		"calt",
		"rclt",
		"rlig",
		"locl",
		"ccmp",
		"init",
		"medi",
		"fina",
		"isol",
		"liga",
	].map((tag) => feature(tag, false));
	const output = new GlyphBuffer();
	expect(font.glyphId(0x180c)).toBe(1469);
	expect(shape(font, input).glyphIds()).toEqual([8, 10, 1469, 12]);
	for (const flags of [
		BufferFlags.Default,
		BufferFlags.RemoveDefaultIgnorables,
	]) {
		input.setFlags(flags);
		shapeInto(font, input, output);
		expect(output.glyphIds()).toEqual([8, 10, 1469, 12]);
		expect(output.positions[2]!.xAdvance).toBe(770);
		expect(output.clusters()).toEqual([0, 1, 1, 3]);
		shapeInto(font, input, output, { features: disabled });
		expect(output.glyphIds()).toEqual(
			flags === BufferFlags.Default ? [688, 688, 1597, 688] : [688, 688, 688],
		);
	}
});

const amiri = "reference/rustybuzz/benches/fonts/Amiri-Regular.ttf";
test.skipIf(!(await Bun.file(amiri).exists()))(
	"Amiri keeps its cursive connection across invisible formatting controls",
	async () => {
		const font = await Font.fromFile(amiri);
		const output = new GlyphBuffer();
		const text = new UnicodeBuffer();
		for (const cp of [
			0xad, 0x34f, 0x61c, 0x200b, 0x200e, 0x200f, 0x2060, 0xfeff,
		]) {
			text.clear().setFlags(BufferFlags.Default);
			text.addStr(`م${String.fromCodePoint(cp)}جلس`);
			shapeInto(font, text, output, { direction: "rtl" });
			expect(output.positions.at(-1)?.yOffset).toBe(-40);
			expect(output.positions.at(-2)?.xAdvance).toBe(0);
			text.setFlags(BufferFlags.RemoveDefaultIgnorables);
			shapeInto(font, text, output, { direction: "rtl" });
			expect(output.positions.at(-1)?.yOffset).toBe(-40);
			expect(output.length).toBe(4);
		}
	},
);

for (const direction of ["ltr", "rtl"] as const) {
	test(`GPOS attachments account for a preserved control's width in ${direction}`, () => {
		const out = new GlyphBuffer();
		const input = new UnicodeBuffer().addStr("q\u00ad\u0301\u0301");
		for (const flag of [
			BufferFlags.PreserveDefaultIgnorables,
			BufferFlags.Default,
			BufferFlags.RemoveDefaultIgnorables,
			BufferFlags.PreserveDefaultIgnorables,
		]) {
			input.setFlags(flag);
			shapeInto(inter, input, out, { direction });
			let x = 0,
				base = 0;
			const marks: number[] = [];
			for (const { info, position } of out) {
				const origin = x + position.xOffset;
				if (info.codepoint === 0x71) base = origin;
				if (info.codepoint === 0x301) marks.push(origin);
				x += position.xAdvance;
			}
			expect(marks.map((mark) => mark - base)).toEqual([376, 376]);
			expect(out.positions).toEqual(
				shape(inter, input, { direction }).positions,
			);
		}
	});
}

test.skipIf(!(await Bun.file(noto).exists()))(
	"Noto Sans keeps the acute over q across a 322-unit soft hyphen",
	async () => {
		const font = await Font.fromFile(noto);
		const input = new UnicodeBuffer()
			.addStr("q\u00ad\u0301")
			.setFlags(BufferFlags.PreserveDefaultIgnorables);
		expect(shape(font, input).serialize()).toBe(
			"[84=0+615|111=1+322|2665=1@-357,0+0]",
		);
	},
);
