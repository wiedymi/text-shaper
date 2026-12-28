import { expect, test } from "bun:test";
import { GlyphBuffer } from "../../src/buffer/glyph-buffer.ts";
import { UnicodeBuffer } from "../../src/buffer/unicode-buffer.ts";
import { Reader } from "../../src/font/binary/reader.ts";
import { Font } from "../../src/font/font.ts";
import { GsubLookupType } from "../../src/font/tables/gsub.ts";
import { parseMorx } from "../../src/font/tables/morx.ts";
import {
	breakIntoLines,
	calculateLineWidth,
	justify,
	JustifyMode,
	justifyParagraph,
} from "../../src/layout/justify.ts";
import { Coverage } from "../../src/layout/structures/coverage.ts";
import { SetDigest } from "../../src/layout/structures/set-digest.ts";
import { shape, shapeInto } from "../../src/shaper/shaper.ts";
import { BufferFlags, ClusterLevel, Direction, tag } from "../../src/types.ts";
import {
	analyzeLineBreaks,
	canBreakAt,
} from "../../src/unicode/line-break.ts";

const font = { jstf: null, glyphId: (cp: number) => cp } as Font;

function line(text: string, advances = Array(text.length).fill(100)) {
	const result = new GlyphBuffer();
	result.initFromInfos(
		Array.from(text, (c, cluster) => ({
			codepoint: c.charCodeAt(0),
			glyphId: c.charCodeAt(0),
			cluster,
			mask: 0,
		})),
	);
	advances.forEach((width, i) => result.setAdvance(i, width));
	return result;
}

test("shrinking a line reduces spaces to the configured minimum", () => {
	const buffer = line("a b");
	const result = justify(font, buffer, {
		targetWidth: 270,
		enableLetterSpacing: false,
	});
	expect(buffer.positions[1].xAdvance).toBeCloseTo(80);
	expect(result.finalWidth).toBeCloseTo(280);
	expect(result.delta).toBeCloseTo(10);
	expect(result.success).toBe(false);
});

test("delta is negative for lines that are still too narrow", () => {
	expect(justify(font, line("a"), { targetWidth: 150 }).delta).toBe(-50);
});

test("a one-unit difference can be corrected by letter spacing", () => {
	const buffer = line("ab");
	expect(justify(font, buffer, { targetWidth: 201 }).success).toBe(true);
	expect(calculateLineWidth(buffer)).toBe(201);
});

test("explicit shrink and extend modes never adjust in the opposite direction", () => {
	for (const [mode, targetWidth] of [
		[JustifyMode.Shrink, 350],
		[JustifyMode.Extend, 250],
	] as const) {
		const result = justify(font, line("a b"), { mode, targetWidth });
		expect(result.success).toBe(false);
		expect(result.finalWidth).toBe(300);
	}
});

test("priority zero includes the first JSTF priority", () => {
	const withJstf = {
		...font,
		jstf: {
			scripts: [
				{
					scriptTag: tag("DFLT"),
					defaultLangSys: {
						priorities: [{ extensionEnableGsub: { lookupIndices: [1] } }],
					},
					extenderGlyphs: [],
				},
			],
		},
	} as unknown as Font;
	const result = justify(withJstf, line("a"), {
		targetWidth: 150,
		maxPriority: 0,
	});
	expect(result.adjustments).toEqual([
		{ type: "lookup", glyphIndices: [], value: 0 },
	]);
});

test("greedy breaks only use spaces that fit and avoid phantom final breaks", () => {
	const { lines, breakPoints } = breakIntoLines(line("ab "), 200, 32);
	expect(lines.map(calculateLineWidth)).toEqual([200, 100]);
	expect(breakPoints).toEqual([2]);
});

test("a word that fills the line keeps its overflowing separator without a blank line", () => {
	for (const direction of [Direction.LTR, Direction.RTL]) {
		const rtl = direction === Direction.RTL;
		const run = line("abc def  ghi");
		run.direction = direction;
		if (rtl) run.reverse();
		const wrapped = breakIntoLines(run, 300, 32);
		expect(wrapped.breakPoints).toEqual(rtl ? [8, 3] : [4, 9]);
		expect(wrapped.lines.map(calculateLineWidth)).toEqual([300, 300, 300]);
		expect(wrapped.lines.map((part) => part.clusters())).toEqual(
			rtl
				? [[3, 2, 1, 0], [8, 7, 6, 5, 4], [11, 10, 9]]
				: [[0, 1, 2, 3], [4, 5, 6, 7, 8], [9, 10, 11]],
		);
		expect(run.positions.every((pos) => pos.xAdvance === 100)).toBe(true);
		expect(breakIntoLines(run, 300).lines.map(calculateLineWidth)).toEqual([
			300, 300, 300, 300,
		]);
	}
});

test("overflowing separators respect grouped text and hidden controls", () => {
	for (const direction of [Direction.LTR, Direction.RTL]) {
		const grouped = line("A  BC");
		grouped.infos[1].cluster = 0;
		const trailing = line("abc \u200e", [100, 100, 100, 100, 0]);
		for (const run of [grouped, trailing]) {
			run.direction = direction;
			if (direction === Direction.RTL) run.reverse();
		}
		expect(breakIntoLines(grouped, 200, 32).lines.map(calculateLineWidth)).toEqual([
			200, 200,
		]);
		expect(breakIntoLines(trailing, 300, 32).lines.map(calculateLineWidth)).toEqual([
			300, 100,
		]);
	}
});

test("hidden controls inside overflowing separators do not cause blank lines", () => {
	for (const direction of [Direction.LTR, Direction.RTL]) {
		for (const [sep, width] of [
			[" \u200b", 200],
			[" \u200e ", 200],
			[" \u200e ", 300],
			[" \u200b  ", 200],
		] as const) {
			const text = `ab${sep}cd`;
			const run = line(text, [...text].map((c) =>
				c === "\u200b" || c === "\u200e" ? 0 : 100,
			));
			run.direction = direction;
			if (direction === Direction.RTL) run.reverse();
			const wrapped = breakIntoLines(run, width, 32);
			expect(wrapped.breakPoints).toEqual([
				direction === Direction.RTL ? 2 : 2 + sep.length,
			]);
			expect(wrapped.lines.map(calculateLineWidth)).toEqual([width, 200]);
			expect(calculateLineWidth(run)).toBe(400 + 100 * (sep.length - 1));
		}
	}
});

test("an overflowing space must not hide a mark or override a prohibited break", () => {
	const marked = line("ab \u0301c", [100, 100, 100, 0, 100]);
	marked.infos[3].cluster = 2;
	expect(breakIntoLines(marked, 200, 32).breakPoints).toEqual([2]);
	const joined = line("ab \u2060c", [100, 100, 100, 0, 100]);
	expect(breakIntoLines(joined, 200, 32).breakPoints).toEqual([2]);
});

test("hidden controls do not create word boundaries when drawn with a space glyph", async () => {
	const inter = await Font.loadAsync(
		await Bun.file(
			new URL("../fixtures/Inter-Regular.woff2", import.meta.url),
		).arrayBuffer(),
	);
	const run = (text: string) => shape(inter, new UnicodeBuffer().addStr(text));
	const width = calculateLineWidth(run("Buy 5k"));
	const space = inter.glyphId(32);
	const breaks = (control: string) =>
		breakIntoLines(run(`Buy 5${control}kg now`), width, space).breakPoints;
	for (const control of ["\u2060", "\ufeff", "\u200e", "\u200c"]) {
		expect(breaks(control)).toEqual([4, 9]);
	}
	for (const control of ["\u200b", "\u00ad"]) {
		expect(breaks(control)).toEqual([6, 9]);
	}
});

test("a nonbreaking space can use the same glyph as a regular space", () => {
	for (const space of ["\u00a0", "\u2007", "\u202f"]) {
		const run = line(`Buy 5${space}kg now`);
		run.infos[5].glyphId = 32;
		expect(breakIntoLines(run, 700, 32).breakPoints).toEqual([4, 9]);
	}
});

test("line wrapping recognizes spaces whose glyphs were substituted", () => {
	for (const direction of [Direction.LTR, Direction.RTL]) {
		const run = line("A B C", [400, 200, 400, 200, 400]);
		run.infos[1]!.glyphId = run.infos[3]!.glyphId = 42;
		run.direction = direction;
		if (direction === Direction.RTL) run.reverse();
		const { lines, breakPoints } = breakIntoLines(run, 1000, 32);
		expect(breakPoints).toEqual([direction === Direction.RTL ? 3 : 2]);
		expect(lines.map(calculateLineWidth)).toEqual([600, 1000]);
	}
});

test("missing glyphs do not become preferred line breaks in a font without a space glyph", async () => {
	const subset = await Font.fromFile("tests/fixtures/khmer-sinhala.ttf");
	const space = subset.glyphId(0x20);
	expect(space).toBe(0);
	for (const direction of ["ltr", "rtl"] as const) {
		const run = shape(subset, new UnicodeBuffer().addStr("ញ ញxញញ", 17), {
			direction,
			script: "latn",
		});
		const { lines, breakPoints } = breakIntoLines(run, 2400, space);
		expect(breakPoints).toEqual([direction === "rtl" ? 4 : 2]);
		expect(lines.map(calculateLineWidth)).toEqual([1200, 2400]);
		expect(lines.map((item) => item.clusters())).toEqual(
			direction === "rtl"
				? [[18, 17], [22, 21, 20, 19]]
				: [[17, 18], [19, 20, 21, 22]],
		);
	}
});

test("line wrapping recognizes a preserved zero-width space with its own glyph", async () => {
	const inter = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const input = new UnicodeBuffer()
		.addStr("Buy 5\u200bkg now", 17)
		.setFlags(BufferFlags.PreserveDefaultIgnorables);
	for (const direction of ["ltr", "rtl"] as const) {
		const run = shape(inter, input, { direction });
		const marker = run.infos.findIndex((info) => info.cluster === 22);
		expect(run.infos[marker]!.glyphId).not.toBe(inter.glyphId(0x20));
		expect(run.positions[marker]!.xAdvance).toBe(0);
		const width = run.infos.reduce(
			(sum, info, i) =>
				sum + (info.cluster <= 22 ? run.positions[i]!.xAdvance : 0),
			0,
		);
		const { lines, breakPoints } = breakIntoLines(
			run,
			width,
			inter.glyphId(0x20),
		);
		expect(breakPoints[0]).toBe(direction === "rtl" ? run.length - 6 : 6);
		expect(calculateLineWidth(lines[0]!)).toBe(width);
	}
});

for (const [name, text, preferred] of [
	["space before a word joiner", "A \u2060BA", 4],
	["space before a zero-width no-break space", "A \ufeffBA", 4],
	["soft hyphen before a word joiner", "A\u00ad\u2060BA", 4],
	["zero-width space before a word joiner", "A\u200b\u2060BA", 2],
	["zero-width space and spaces before a word joiner", "A\u200b  \u2060BA", 4],
	["ordinary space before a nonbreaking space", "A \u00a0BA", 2],
] as const) {
	test(`line wrapping handles ${name}`, async () => {
		const face = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
		const lastWidth = face.advanceWidth(face.glyphId(65));
		const output = new GlyphBuffer();
		for (const direction of [Direction.LTR, Direction.RTL]) {
			const rtl = direction === Direction.RTL;
			for (const flags of [
				BufferFlags.Default,
				BufferFlags.PreserveDefaultIgnorables,
			]) {
				shapeInto(
					face,
					new UnicodeBuffer().addStr(text, 17).setDirection(direction).setFlags(flags),
					output,
				);
				const reading = rtl ? output.infos.toReversed() : output.infos;
				const positions = rtl ? output.positions.toReversed() : output.positions;
				expect(reading.map((info) => info.codepoint)).toEqual(
					Array.from(text, (char) => char.codePointAt(0)!),
				);
				const width = calculateLineWidth(output) - lastWidth;
				const firstWidth = positions
					.slice(0, preferred)
					.reduce((sum, position) => sum + position.xAdvance, 0);
				const wrapped = breakIntoLines(output, width, face.glyphId(32));
				expect(wrapped.breakPoints).toEqual([rtl ? output.length - preferred : preferred]);
				expect(wrapped.lines.map(calculateLineWidth)).toEqual([
					firstWidth,
					width + lastWidth - firstWidth,
				]);
			}
		}
	});
}

for (const [name, text, width] of [
	["ordinary space run", "A B  A", 3905],
	["zero-width space before a space", "A B\u200b A", 3329],
	["soft hyphen before a space", "A B\u00ad A", 3329],
] as const) {
	test(`line wrapping uses an earlier preferred break before an overflowing ${name}`, async () => {
		const face = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
		const output = new GlyphBuffer();
		for (const direction of [Direction.LTR, Direction.RTL]) {
			const rtl = direction === Direction.RTL;
			for (const level of [
				ClusterLevel.MonotoneGraphemes,
				ClusterLevel.MonotoneCharacters,
				ClusterLevel.Characters,
			]) {
				const input = new UnicodeBuffer()
					.addStr(text, 17)
					.setDirection(direction)
					.setClusterLevel(level);
				shapeInto(face, input, output);
				const wrapped = breakIntoLines(output, width, face.glyphId(0x20));
				expect(wrapped.breakPoints).toEqual([rtl ? 4 : 2]);
				expect(wrapped.lines.map(calculateLineWidth)).toEqual([1989, width]);
				expect(wrapped.lines.map((item) => item.clusters())).toEqual(
					rtl ? [[18, 17], [22, 21, 20, 19]] : [[17, 18], [19, 20, 21, 22]],
				);

				const fallback = breakIntoLines(output, width);
				expect(fallback.breakPoints).toEqual([rtl ? 2 : 4]);
				expect(fallback.lines.map(calculateLineWidth)).toEqual([width, 1989]);
			}
		}
	});
}

for (const [name, text, preferred] of [
	["before a closing bracket", "A B )IA", 2],
	["before a closing brace", "A B }IA", 2],
	["before an exclamation", "A B !IA", 2],
	["before a slash", "A B /IA", 2],
	["after an opening bracket", "A ( BIA", 2],
	["before a comma", "A B ,IA", 2],
	["before a decimal fraction", "A B .5IA", 4],
	["after a zero-width space and an ordinary space", "A B\u200b )IA", 5],
	["after a space grouped with a combining mark", "A B \u0301IA", 2],
	["after a zero-width space grouped with a combining mark", "A B\u200b\u0301IA", 2],
] as const) {
	test(`line wrapping checks the source boundary ${name}`, async () => {
		const face = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
		const space = face.glyphId(32);
		const output = new GlyphBuffer();
		const origin = 4294967341;
		const unicode = analyzeLineBreaks(text);
		for (const direction of [Direction.LTR, Direction.RTL]) {
			const rtl = direction === Direction.RTL;
			for (const level of [
				ClusterLevel.MonotoneGraphemes,
				ClusterLevel.MonotoneCharacters,
				ClusterLevel.Characters,
			]) {
				const input = new UnicodeBuffer()
					.addStr(text, origin)
					.setDirection(direction)
					.setClusterLevel(level);
				const zeroWidthSpaceWithMark = text.includes("\u200b\u0301");
				for (const mark of zeroWidthSpaceWithMark ? [true, false] : [true]) {
					shapeInto(face, input, output, {
						features: mark ? [] : [{ tag: tag("mark"), enabled: false }],
					});
					const reading = rtl ? output.infos.toReversed() : output.infos;
					const positions = rtl
						? output.positions.toReversed()
						: output.positions;
					expect(reading.map((info) => info.codepoint)).toEqual(
						input.codepoints,
					);
					const attachedAcrossSpace = zeroWidthSpaceWithMark && mark;
					const first =
						preferred === 2 &&
						text.includes("\u0301") &&
						level !== ClusterLevel.MonotoneGraphemes &&
						!attachedAcrossSpace
							? 4
							: preferred;
					expect(canBreakAt(unicode, first)).toBe(true);
					const width = positions
						.slice(0, -1)
						.reduce((sum, p) => sum + p.xAdvance, 0);
					const prefix = positions
						.slice(0, first)
						.reduce((sum, p) => sum + p.xAdvance, 0);
					const total = calculateLineWidth(output);
					const wrapped = breakIntoLines(output, width, space);
					expect(wrapped.breakPoints).toEqual([
						rtl ? output.length - first : first,
					]);
					expect(wrapped.lines.map(calculateLineWidth)).toEqual([
						prefix,
						total - prefix,
					]);
					if (attachedAcrossSpace && level !== ClusterLevel.MonotoneGraphemes) {
						expect(positions[4]!.yOffset).toBe(372);
						const kept = wrapped.lines[1]!.infos.map((info) => info.codepoint);
						expect(kept).toContain(0x42);
						expect(kept).toContain(0x301);
					}
					const widthOnly = breakIntoLines(output, width);
					const limit = output.length - 1;
					expect(widthOnly.breakPoints).toEqual([rtl ? 1 : limit]);
					expect(widthOnly.lines.map(calculateLineWidth)).toEqual([
						width,
						total - width,
					]);
				}
			}
		}
	});
}

test("line wrapping avoids preferring a break before an AAT insertion and zero-width space", async () => {
	const face = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const space = face.glyphId(0x20);
	const inserted = face.glyphId(0x49);
	const data = new DataView(new ArrayBuffer(102));
	// One insertion subtable in logical order. The zero-width space is in class 4.
	[
		0x20000, 1, 1, 94, 0, 1, 78, 0x30000005, 1,
		5, 20, 28, 48, 64,
	].forEach((value, i) => data.setUint32(i * 4, value));
	[
		8, face.glyphId(0x200b), 1, 4,
		0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
		0, 0, 0xffff, 0xffff,
		0, 0x2820, 0, 0xffff, inserted,
	].forEach((value, i) => data.setUint16(56 + i * 2, value));
	Object.defineProperties(face, {
		gsub: { value: null },
		gpos: { value: null },
		morx: { value: parseMorx(new Reader(data)) },
	});
	const output = new GlyphBuffer();
	for (const direction of [Direction.LTR, Direction.RTL]) {
		const rtl = direction === Direction.RTL;
		const input = new UnicodeBuffer()
			.addStr("A B \u200bA", 17)
			.setDirection(direction)
			.setFlags(BufferFlags.PreserveDefaultIgnorables);
		shapeInto(face, input, output);
		const reading = rtl ? output.infos.toReversed() : output.infos;
		expect(reading[4]).toMatchObject({ cluster: 21, codepoint: 0, glyphId: inserted });
		expect(reading[5]).toMatchObject({ cluster: 21, codepoint: 0x200b });
		const wrapped = breakIntoLines(output, 3905, space);
		expect(wrapped.breakPoints).toEqual([rtl ? 5 : 2]);
		expect(wrapped.lines.map(calculateLineWidth)).toEqual([1989, 3879]);
	}
});

test("line wrapping checks punctuation past an AAT insertion", async () => {
	const face = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const open = face.glyphId(0x28);
	const inserted = face.glyphId(0x49);
	expect(face.glyphId(0x29)).toBe(open + 1);
	const data = new DataView(new ArrayBuffer(104));
	// Both parentheses are class 4 so RTL mirroring still selects the action.
	[
		0x20000, 1, 1, 96, 0, 1, 80, 0x30000005, 1,
		5, 20, 30, 50, 66,
	].forEach((value, i) => data.setUint32(i * 4, value));
	[
		8, open, 2, 4, 4,
		0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
		0, 0, 0xffff, 0xffff,
		0, 0x2820, 0, 0xffff, inserted,
	].forEach((value, i) => data.setUint16(56 + i * 2, value));
	Object.defineProperties(face, {
		gsub: { value: null },
		gpos: { value: null },
		morx: { value: parseMorx(new Reader(data)) },
	});

	const output = new GlyphBuffer();
	for (const direction of [Direction.LTR, Direction.RTL]) {
		const rtl = direction === Direction.RTL;
		shapeInto(
			face,
			new UnicodeBuffer().addStr("A B )IA", 17).setDirection(direction),
			output,
		);
		const reading = rtl ? output.infos.toReversed() : output.infos;
		expect(reading[4]).toMatchObject({
			cluster: 21,
			codepoint: 0,
			glyphId: inserted,
		});
		expect(reading[5]).toMatchObject({ cluster: 21, codepoint: 0x29 });
		const nominalSpace = face.glyphId(32);
		const copy = breakIntoLines(output, calculateLineWidth(output), nominalSpace).lines[0]!;
		for (const shaped of [output, copy]) {
			const wrapped = breakIntoLines(shaped, 5752, nominalSpace);
			expect(wrapped.breakPoints).toEqual([rtl ? 6 : 2]);
			expect(wrapped.lines.map(calculateLineWidth)).toEqual([1989, 5176]);
		}
	}
});

test("line wrapping avoids a preferred break after a joiner grouped with a preceding space", async () => {
	const face = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const output = new GlyphBuffer();
	for (const direction of [Direction.LTR, Direction.RTL]) {
		const rtl = direction === Direction.RTL;
		for (const [level, preferred] of [
			[ClusterLevel.MonotoneGraphemes, 4],
			[ClusterLevel.MonotoneCharacters, 2],
			[ClusterLevel.Characters, 2],
		] as const) {
			const input = new UnicodeBuffer()
				.addStr("A \u200dBA", 17)
				.setClusterLevel(level)
				.setDirection(direction);
			shapeInto(face, input, output);
			const reading = rtl ? output.infos.toReversed() : output.infos;
			expect(reading[2]).toMatchObject({
				codepoint: 0x200d,
				cluster: level === ClusterLevel.MonotoneGraphemes ? 18 : 19,
			});
			const wrapped = breakIntoLines(output, 3329, face.glyphId(32));
			expect(wrapped.breakPoints).toEqual([rtl ? 5 - preferred : preferred]);
			expect(wrapped.lines.map(calculateLineWidth)).toEqual(
				preferred === 4 ? [3329, 1413] : [1989, 2753],
			);
		}
	}
});

for (const [name, codepoint, insertion, prefersBreak] of [
	["a space after a zero-advance AAT insertion", 0x20, 0x0301, true],
	["a zero-width space after a zero-advance AAT insertion", 0x200b, 0x0301, true],
	["a zero-width space after a spacing AAT insertion", 0x200b, 0x49, true],
	["an em space after a spacing AAT insertion", 0x2003, 0x49, true],
	["an AAT insertion of a space before a nonbreaking space", 0xa0, 0x20, false],
	["a space followed by an AAT insertion before a word joiner", 0x2060, 0x49, false],
] as const) {
	test(`line wrapping handles ${name}`, async () => {
		const face = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
		const inserted = face.glyphId(insertion);
		const space = face.glyphId(0x20);
		const run = new GlyphBuffer();
		const data = new DataView(new ArrayBuffer(102));
		// One insertion subtable in logical order. The source glyph is in class 4.
		[
			0x20000, 1, 1, 94, 0, 1, 78, 0x30000005, 1,
			5, 20, 28, 48, 64,
		].forEach((value, i) => data.setUint32(i * 4, value));
		[
			8, face.glyphId(codepoint), 1, 4, // class lookup
			0, 0, 0, 0, 1, 0, 0, 0, 0, 1, // two state rows
			0, 0, 0xffff, 0xffff, // no insertion
			0, 0x2820, 0, 0xffff, inserted, // insert one glyph before the source glyph
		].forEach((value, i) => data.setUint16(56 + i * 2, value));
		Object.defineProperties(face, {
			gsub: { value: null, configurable: true },
			gpos: { value: null, configurable: true },
			morx: { value: parseMorx(new Reader(data)), configurable: true },
		});
		for (const direction of [Direction.LTR, Direction.RTL]) {
			const rtl = direction === Direction.RTL;
			const beforeJoiner = codepoint === 0x2060;
			const prefix = beforeJoiner ? "A " : "A";
			const input = new UnicodeBuffer()
				.addStr(`${prefix}${String.fromCodePoint(codepoint)}BA`, 17)
				.setDirection(direction)
				.setFlags(BufferFlags.PreserveDefaultIgnorables);
			shapeInto(face, input, run);
			const reading = rtl ? run.infos.toReversed() : run.infos;
			expect(reading.map((info) => info.codepoint)).toEqual([
				...Array.from(prefix, (char) => char.charCodeAt(0)), 0, codepoint, 66, 65,
			]);
			expect(reading[prefix.length]!.glyphId).toBe(inserted);
			expect(reading.map((info) => info.cluster)).toEqual(
				beforeJoiner ? [17, 18, 19, 19, 20, 21] : [17, 18, 18, 19, 20],
			);
			const widths = (rtl ? run.positions.toReversed() : run.positions).map(
				(position) => position.xAdvance,
			);
			expect(widths[prefix.length]).toBe(face.advanceWidth(inserted));
			const throughSource = widths.slice(0, -2).reduce((sum, width) => sum + width, 0);
			const maxWidth = throughSource + widths.at(-2)!;
			const wrapped = breakIntoLines(run, maxWidth, space);
			const split = run.length - (prefersBreak ? 2 : 1);
			expect(wrapped.breakPoints).toEqual([rtl ? run.length - split : split]);
			expect(wrapped.lines.map(calculateLineWidth)).toEqual([
				prefersBreak ? throughSource : maxWidth,
				(prefersBreak ? widths.at(-2)! : 0) + widths.at(-1)!,
			]);
		}
	});
}

for (const [name, codepoint] of [
	["word joiner", 0x2060],
	["zero-width no-break space", 0xfeff],
	["zero-width joiner", 0x200d],
] as const) {
	test(`a ${name} cannot become a preferred break through a space substitution`, async () => {
		const face = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
		const space = face.glyphId(0x20);
		const data = new DataView(new ArrayBuffer(44));
		// A noncontextual morx subtable maps the joiner to the space glyph.
		[0x20000, 1, 1, 36, 0, 1, 20, 4, 1].forEach((value, i) =>
			data.setUint32(i * 4, value),
		);
		[8, face.glyphId(codepoint), 1, space].forEach((value, i) =>
			data.setUint16(36 + i * 2, value),
		);
		Object.defineProperties(face, {
			gsub: { value: null },
			gpos: { value: null },
			morx: { value: parseMorx(new Reader(data)) },
		});
		const output = new GlyphBuffer();
		for (const direction of [Direction.LTR, Direction.RTL]) {
			const rtl = direction === Direction.RTL;
			for (const flags of [
				BufferFlags.Default,
				BufferFlags.PreserveDefaultIgnorables,
				BufferFlags.RemoveDefaultIgnorables,
			]) {
				const input = new UnicodeBuffer()
					.addStr(`A${String.fromCodePoint(codepoint)}BA`, 17)
					.setDirection(direction)
					.setClusterLevel(ClusterLevel.MonotoneCharacters)
					.setFlags(flags);
				shapeInto(face, input, output);
				const index = rtl ? 2 : 1;
				expect(output.infos[index]).toMatchObject({
					glyphId: space,
					codepoint,
					cluster: 18,
				});
				expect(output.positions[index]!.xAdvance).toBe(face.advanceWidth(space));
				const lastWidth = face.advanceWidth(face.glyphId(65));
				const width = calculateLineWidth(output) - lastWidth;
				const wrapped = breakIntoLines(output, width, space);
				expect(wrapped.breakPoints).toEqual([rtl ? 1 : 3]);
				expect(wrapped.lines.map(calculateLineWidth)).toEqual([width, lastWidth]);
			}
		}
	});
}

test("a word that overflows again after a break is split before the last glyph", () => {
	const { lines, breakPoints } = breakIntoLines(
		line("a bc", [20, 10, 70, 50]),
		100,
		32,
	);
	expect(lines.map(calculateLineWidth)).toEqual([30, 70, 50]);
	expect(breakPoints).toEqual([2, 3]);
});

test("line breaks keep an oversized shaped cluster intact", () => {
	const buffer = line("abc", [100, 0, 100]);
	buffer.infos[1].cluster = 0;
	buffer.clusterLevel = ClusterLevel.Characters;
	const { lines, breakPoints } = breakIntoLines(buffer, 70);
	expect(breakPoints).toEqual([2]);
});

test("line breaks keep both parts of a reordered Newa vowel on the same line", async () => {
	const newa = await Font.fromFile("tests/fixtures/NotoSansNewa-Regular.ttf");
	const input = new UnicodeBuffer()
		.addCodepoints([0x11410, 0x11440, 0x11410], 17)
		.setClusterLevel(ClusterLevel.Characters);
	for (const direction of ["ltr", "rtl"] as const) {
		const run = shape(newa, input, { direction, script: "newa" });
		const { lines, breakPoints } = breakIntoLines(run, 576);
		expect(breakPoints).toEqual([direction === "rtl" ? 1 : 3]);
		expect(lines.map(calculateLineWidth)).toEqual([1024, 576]);
		expect(lines.map((item) => item.clusters())).toEqual([[18, 17, 18], [19]]);
	}
});

test("an oversized character never leaves hidden controls on their own line", () => {
	const buffer = line("\u2060a\u2060b\u2060", [0, 100, 0, 100, 0]);
	for (const i of [0, 2, 4]) buffer.infos[i].glyphId = 32;
	for (const space of [32, undefined]) {
		const { lines } = breakIntoLines(buffer, 70, space);
		expect(lines.map(calculateLineWidth)).toEqual([100, 100]);
		expect(lines.flatMap((l) => l.glyphIds())).toEqual(buffer.glyphIds());
	}
});

test("lines preserve the source cluster policy", () => {
	const buffer = line("abc");
	buffer.clusterLevel = ClusterLevel.Characters;
	expect(breakIntoLines(buffer, 200).lines[0].clusterLevel).toBe(
		ClusterLevel.Characters,
	);
});

test("RTL wrapping fits clusters from the start of the text", () => {
	const run = line("abcd", [50, 0, 60, 20]);
	run.infos[1].cluster = 0;
	run.reverse();
	run.direction = Direction.RTL;
	const { lines, breakPoints } = breakIntoLines(run, 110);
	expect(lines.map((l) => l.glyphIds())).toEqual([[99, 98, 97], [100]]);
	expect(breakPoints).toEqual([1]);
	expect(run.glyphIds()).toEqual([100, 99, 98, 97]);
});

test("Arabic lines keep visual order and only the last word skips justification", async () => {
	const naskh = Font.load(
		await Bun.file(
			new URL("../fixtures/NotoNaskhArabic[wght].ttf", import.meta.url),
		).arrayBuffer(),
	);
	const arabic = (text: string) =>
		shape(naskh, new UnicodeBuffer().addStr(text), {
			script: "arab",
			direction: "rtl",
		});
	const word = arabic("باب");
	const group = arabic("باب ");
	const run = arabic("باب باب باب");
	const width = calculateLineWidth(group);
	const { lines, breakPoints } = breakIntoLines(run, width, naskh.glyphId(32));
	expect(lines.map((l) => l.infos.map((g) => g.cluster))).toEqual([
		[3, 2, 2, 1, 0, 0],
		[7, 6, 6, 5, 4, 4],
		[10, 10, 9, 8, 8],
	]);
	expect(breakPoints).toEqual([word.length + group.length, word.length]);
	justifyParagraph(naskh, lines, { targetWidth: width + 10 });
	expect(lines.map(calculateLineWidth)).toEqual([
		width + 10,
		width + 10,
		calculateLineWidth(word),
	]);
});

test("letter spacing keeps a shaped cluster intact", () => {
	const buffer = line("abc", [100, 0, 100]);
	buffer.infos[1].cluster = 0;
	justify(font, buffer, { targetWidth: 220 });
	expect(buffer.positions.map((p) => p.xAdvance)).toEqual([100, 20, 100]);
});

test("letter spacing does not separate the two parts of a reordered cluster", async () => {
	const newa = await Font.fromFile("tests/fixtures/NotoSansNewa-Regular.ttf");
	const input = new UnicodeBuffer()
		.addCodepoints([0x11410, 0x11440, 0x11410], 17)
		.setClusterLevel(ClusterLevel.Characters);
	for (const direction of ["ltr", "rtl"] as const) {
		const run = shape(newa, input, { direction, script: "newa" });
		const result = justify(newa, run, { targetWidth: 1630 });
		expect(result.adjustments).toEqual([
			{
				type: "spacing",
				glyphIndices: [direction === "rtl" ? 0 : 2],
				value: 30,
			},
		]);
	}
});

test("a hidden glyph at the start of a reordered group does not hide its gap", () => {
	for (const direction of [Direction.LTR, Direction.RTL]) {
		const run = line("A\u2060bcd", [100, 0, 100, 100, 100]);
		run.infos[3]!.cluster = 1;
		run.infos[4]!.cluster = 3;
		run.clusterLevel = ClusterLevel.Characters;
		run.direction = direction;
		if (direction === Direction.RTL) run.reverse();
		const result = justify(font, run, { targetWidth: 420 });
		expect(result.adjustments).toEqual([
			{
				type: "spacing",
				glyphIndices: [0, direction === Direction.RTL ? 2 : 3],
				value: 10,
			},
		]);
	}
});

test("letter spacing counts only gaps between visible clusters", () => {
	for (const text of ["A\u2060B", "\u2060A", "A\u2060", "A\u2060BC"]) {
		const run = line(text);
		const hidden = text.indexOf("\u2060");
		run.infos[hidden].glyphId = 32;
		run.positions[hidden].xAdvance = 0;
		const width = calculateLineWidth(run);
		const result = justify(font, run, {
			targetWidth: width + 60,
			maxLetterSpacing: 30,
		});
		expect(result.finalWidth - width).toBe((text.length - 2) * 30);
		expect(run.positions[hidden].xAdvance).toBe(0);
	}
});

test("letter spacing keeps a substituted zero-advance control visible after wrapping", () => {
	const control = 0x2060;
	const ink = 42;
	const coverage = Coverage.format1(Uint16Array.of(control));
	const digest = new SetDigest();
	digest.addCoverage(coverage);
	const visibleControl = {
		...font,
		advanceWidth: (id: number) => (id === ink ? 0 : 100),
		gsub: {
			scriptList: {
				scripts: [{
					scriptTag: tag("latn"),
					script: {
						defaultLangSys: { requiredFeatureIndex: 0xffff, featureIndices: [0] },
						langSysRecords: [],
					},
				}],
			},
			featureList: {
				features: [{ featureTag: tag("ccmp"), feature: { lookupListIndices: [0] } }],
			},
			lookups: [{
				type: GsubLookupType.Single,
				flag: 0,
				digest,
				subtables: [{ format: 1, coverage, deltaGlyphId: ink - control }],
			}],
		},
	} as unknown as Font;
	for (const direction of ["ltr", "rtl"] as const) {
		const run = shape(visibleControl, new UnicodeBuffer().addStr("A\u2060B"), {
			direction,
			script: "latn",
		});
		expect(run.glyphIds()[1]).toBe(ink);
		expect(run.positions[1]!.xAdvance).toBe(0);
		const line = breakIntoLines(run, 200).lines[0]!;
		for (const buffer of [run, line]) {
			const result = justify(visibleControl, buffer, {
				targetWidth: 230,
				maxLetterSpacing: 15,
			});
			expect(result.adjustments).toEqual([
				{ type: "spacing", glyphIndices: [0, 1], value: 15 },
			]);
			expect(result.finalWidth).toBe(230);
		}
	}
});

test("AAT substitutions keep zero-advance ink visible to letter spacing", async () => {
	const face = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const ink = face.glyphId(0x0301);
	const data = new DataView(new ArrayBuffer(44));
	// One noncontextual subtable with a format 8 lookup and one entry.
	[0x20000, 1, 1, 36, 0, 1, 20, 4, 1].forEach((value, i) =>
		data.setUint32(i * 4, value),
	);
	[8, face.glyphId(0x200b), 1, ink].forEach((value, i) =>
		data.setUint16(36 + i * 2, value),
	);
	Object.defineProperties(face, {
		gsub: { value: null },
		gpos: { value: null },
		morx: { value: parseMorx(new Reader(data)) },
	});
	expect(face.advanceWidth(ink)).toBe(0);
	expect(face.getGlyphBounds(ink)).not.toBeNull();
	const output = new GlyphBuffer();
	for (const direction of [Direction.LTR, Direction.RTL]) {
		for (const flags of [
			BufferFlags.Default,
			BufferFlags.PreserveDefaultIgnorables,
			BufferFlags.RemoveDefaultIgnorables,
		]) {
			const input = new UnicodeBuffer()
				.addStr("A\u200bB", 31)
				.setFlags(flags)
				.setDirection(direction);
			shapeInto(face, input, output);
			expect(output.infos).toEqual(shape(face, input).infos);
			expect(output.glyphIds()[1]).toBe(face.glyphId(0x0301));
			expect(output.positions[1]!.xAdvance).toBe(0);
			const width = calculateLineWidth(output);
			const copied = breakIntoLines(output, width).lines[0]!;
			for (const line of [output, copied]) {
				const result = justify(face, line, {
					targetWidth: width + 30,
					maxLetterSpacing: 15,
				});
				expect(result.finalWidth).toBe(width + 30);
				expect(result.adjustments).toEqual([
					{ type: "spacing", glyphIndices: [0, 1], value: 15 },
				]);
			}
		}
	}
});

test("wrapping keeps ink at zero advance visible after a hidden glyph in its group", () => {
	for (const direction of [Direction.LTR, Direction.RTL]) {
		const run = line("\u2060\u0301A", [0, 0, 100]);
		run.infos[1]!.cluster = 0;
		run.direction = direction;
		if (direction === Direction.RTL) run.reverse();
		const wrapped = breakIntoLines(run, 50, 32);
		expect(wrapped.breakPoints).toEqual([direction === Direction.LTR ? 2 : 1]);
		expect(wrapped.lines.map(calculateLineWidth)).toEqual([0, 100]);
		expect(wrapped.lines.map((line) => line.clusters())).toEqual([[0, 0], [2]]);
	}
});

test("random small lines preserve all glyphs, widths and break points", () => {
	let seed = 0x312b;
	const random = (limit: number) => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed % limit;
	};
	for (let i = 0; i < 100; i++) {
		const text = Array.from({ length: random(20) }, () =>
			random(3) ? "A" : " ",
		).join("");
		const buffer = line(
			text,
			Array.from(text, () => 1 + random(10)),
		);
		const { lines, breakPoints } = breakIntoLines(buffer, 10, 32);
		expect(lines.flatMap((l) => l.glyphIds())).toEqual(buffer.glyphIds());
		expect(lines.every((l) => l.length && calculateLineWidth(l) <= 10)).toBe(
			true,
		);
		expect(breakPoints).toHaveLength(Math.max(0, lines.length - 1));
	}
});

test("word spacing limits apply to each space when original advances differ", () => {
	for (const [targetWidth, widths] of [
		[250, [8, 152]],
		[450, [15, 285]],
	] as const) {
		const buffer = line("a b c", [50, 10, 50, 190, 50]);
		const result = justify(font, buffer, {
			targetWidth,
			enableLetterSpacing: false,
		});
		expect([
			buffer.positions[1].xAdvance,
			buffer.positions[3].xAdvance,
		]).toEqual([...widths]);
		expect(result.finalWidth).toBe(150 + widths[0] + widths[1]);
	}
});

test("word spacing adjusts a substituted space glyph", () => {
	for (const targetWidth of [970, 1060]) {
		const run = line("A B", [400, 200, 400]);
		run.infos[1]!.glyphId = 42;
		const result = justify(font, run, {
			targetWidth,
			enableLetterSpacing: false,
		});
		expect(result.success).toBe(true);
		expect(result.finalWidth).toBe(targetWidth);
		expect(run.glyphIds()).toEqual([65, 42, 66]);
		expect(run.positions.map(({ xAdvance }) => xAdvance)).toEqual([
			400,
			targetWidth - 800,
			400,
		]);
		expect(result.adjustments).toEqual([
			{ type: "spacing", glyphIndices: [1], value: targetWidth - 1000 },
		]);
	}
});

test("word spacing adjusts a source space when a subset font has no space glyph", async () => {
	const subset = await Font.fromFile("tests/fixtures/khmer-sinhala.ttf");
	expect(subset.glyphId(0x20)).toBe(0);
	for (const change of [-60, 120]) {
		const run = shape(subset, new UnicodeBuffer().addStr("ញ x"), {
			script: "latn",
		});
		const result = justify(subset, run, {
			targetWidth: 1800 + change,
			enableLetterSpacing: false,
		});
		expect(result.success).toBe(true);
		expect(run.glyphIds()).toEqual([1, 0, 0]);
		expect(run.positions.map((item) => item.xAdvance)).toEqual([
			600,
			600 + change,
			600,
		]);
		expect(result.adjustments).toEqual([
			{ type: "spacing", glyphIndices: [1], value: change },
		]);
	}
});

for (const change of [-55.25, 110.5]) {
	test(`word spacing keeps attached marks at their space anchors after a width change of ${change}`, async () => {
		const naskh = await Font.fromFile(
			"tests/fixtures/NotoNaskhArabic[wght].ttf",
		);
		const input = new UnicodeBuffer().addStr("ب َّب ُب", 2 ** 32 + 89);
		const reused = new GlyphBuffer();
		for (const direction of ["ltr", "rtl"] as const) {
			shapeInto(naskh, input, reused, { direction });
			const width = calculateLineWidth(reused);
			expect(width).toBe(2758);
			const wrapped = breakIntoLines(reused, width + 1).lines[0]!;
			for (const buffer of [wrapped, reused]) {
				const markOffsets = () => {
					let pen = 0;
					const spaces = new Map<number, number>();
					const marks: Array<{
						cluster: number;
						x: number;
						y: number;
						cp: number;
					}> = [];
					for (const { info, position } of buffer) {
						const origin = pen + position.xOffset;
						if (info.codepoint === 0x20) spaces.set(info.cluster, origin);
						if ([0x64e, 0x64f, 0x651].includes(info.codepoint)) {
							marks.push({
								cluster: info.cluster,
								x: origin,
								y: position.yOffset,
								cp: info.codepoint,
							});
						}
						pen += position.xAdvance;
					}
					return marks
						.sort((a, b) => a.cp - b.cp)
						.map(({ cluster, x, y }) => [x - spaces.get(cluster)!, y]);
				};
				const spaces = buffer.infos.flatMap((info, i) =>
					info.codepoint === 0x20 ? [i] : [],
				);
				const baseOrigins = () => {
					let pen = 0;
					const origins: number[] = [];
					for (const { info, position } of buffer) {
						if (info.codepoint === 0x628 && position.xAdvance > 0)
							origins.push(pen + position.xOffset);
						pen += position.xAdvance;
					}
					return origins;
				};
				const anchors = [
					[9, -364],
					[-2, -496],
					[11, -486],
				];
				expect(baseOrigins()).toEqual([0, 993, 1986]);
				expect(markOffsets()).toEqual(anchors);
				const result = justify(naskh, buffer, {
					targetWidth: width + change,
					enableLetterSpacing: false,
				});
				expect(result.success).toBe(true);
				expect(result.finalWidth).toBe(width + change);
				expect(result.adjustments).toEqual([
					{ type: "spacing", glyphIndices: spaces, value: change / 2 },
				]);
				expect(spaces.map((i) => buffer.positions[i]!.xAdvance)).toEqual([
					221 + change / 2,
					221 + change / 2,
				]);
				expect(baseOrigins()).toEqual([0, 993 + change / 2, 1986 + change]);
				expect(markOffsets()).toEqual(anchors);
			}
		}
	});
}

for (const [name, control, level, disableStack] of [
	["separate graphemes", "\u2060", ClusterLevel.MonotoneGraphemes, false],
	["separate character clusters", "", ClusterLevel.MonotoneCharacters, false],
	["two direct attachments", "\u2060", ClusterLevel.Characters, true],
] as const) {
	test(`word spacing preserves Arabic mark anchors across ${name}`, async () => {
		const naskh = await Font.fromFile(
			"tests/fixtures/NotoNaskhArabic[wght].ttf",
		);
		const input = new UnicodeBuffer()
			.addStr(`ب ${control}\u0651\u064eب`, 2 ** 32 + 90)
			.setClusterLevel(level);
		const reused = new GlyphBuffer();

		for (const direction of ["ltr", "rtl"] as const) {
			const options = {
				direction,
				features: disableStack ? [{ tag: tag("mkmk"), enabled: false }] : [],
			};
			shapeInto(naskh, input, reused, options);
			const original = shape(naskh, input, options);
			const originalRows = original.serialize();
			const ids = original.glyphIds();
			const clusters = original.clusters();
			const space = original.infos.findIndex(
				({ codepoint }) => codepoint === 0x20,
			);
			const mark = original.infos.findIndex(
				({ codepoint }) => codepoint === 0x651,
			);
			expect(clusters[space]).not.toBe(clusters[mark]);
			const width = calculateLineWidth(original);
			const copied = breakIntoLines(reused, width + 1).lines[0]!;
			const relative = (run: GlyphBuffer) => {
				let pen = 0;
				const origins = new Map<number, [number, number]>();
				for (const { info, position } of run) {
					origins.set(info.codepoint, [
						pen + position.xOffset,
						position.yOffset,
					]);
					pen += position.xAdvance;
				}
				const [x] = origins.get(0x20)!;
				return [0x651, 0x64e].map((cp) => {
					const [markX, y] = origins.get(cp)!;
					return [markX - x, y];
				});
			};
			const anchors = [[11, -486], disableStack ? [12, -496] : [9, -364]];
			for (const run of [reused, copied]) {
				expect(relative(run)).toEqual(anchors);
				for (const [previous, target] of [
					[0, 55.25],
					[55.25, 27.625],
				] as const) {
					const result = justify(naskh, run, {
						targetWidth: width + target,
						enableLetterSpacing: false,
					});
					expect(result.success).toBe(true);
					expect(result.finalWidth).toBe(width + target);
					expect(result.adjustments).toEqual([
						{
							type: "spacing",
							glyphIndices: [space],
							value: target - previous,
						},
					]);
					expect(relative(run)).toEqual(anchors);
				}
				expect(run.glyphIds()).toEqual(ids);
				expect(run.clusters()).toEqual(clusters);
			}
			expect(original.serialize()).toBe(originalRows);
			expect(copied.serialize()).toBe(reused.serialize());

			shapeInto(naskh, input, reused, {
				direction,
				features: [
					{ tag: tag("mark"), enabled: false },
					{ tag: tag("mkmk"), enabled: false },
				],
			});
			const initial = direction === "ltr" ? 221 : 0;
			expect(relative(reused)).toEqual([
				[initial, 0],
				[initial, 0],
			]);
			justify(naskh, reused, {
				targetWidth: width + 55.25,
				enableLetterSpacing: false,
			});
			const moved = direction === "ltr" ? 276.25 : 0;
			expect(relative(reused)).toEqual([
				[moved, 0],
				[moved, 0],
			]);
			expect(relative(copied)).toEqual(anchors);
		}
	});
}


function spaceMarkOrigins(run: GlyphBuffer): number[][] {
	let pen = 0;
	const origins = new Map<number, [number, number]>();
	for (const { info, position } of run) {
		origins.set(info.codepoint, [pen + position.xOffset, position.yOffset]);
		pen += position.xAdvance;
	}
	const [space] = origins.get(0x20)!;
	return [0x651, 0x64e].map((cp) => {
		const [x, y] = origins.get(cp)!;
		return [x - space, y];
	});
}

for (const [name, control, level, disableStack] of [
	["a word joiner", "\u2060", ClusterLevel.MonotoneGraphemes, false],
	["character clusters", "", ClusterLevel.MonotoneCharacters, false],
	["separate direct marks", "\u2060", ClusterLevel.Characters, true],
] as const) {
	test(`letter spacing preserves the space and its marks across ${name}`, async () => {
		const font = await Font.fromFile("tests/fixtures/NotoNaskhArabic[wght].ttf");
		const input = new UnicodeBuffer()
			.addStr(`ب ${control}\u0651\u064eب`, 2 ** 32 + 90)
			.setClusterLevel(level);
		const output = new GlyphBuffer();
		for (const direction of ["ltr", "rtl"] as const) {
			const features = disableStack ? [{ tag: tag("mkmk"), enabled: false }] : [];
			shapeInto(font, input, output, { direction, features });
			const anchors = [[11, -486], disableStack ? [12, -496] : [9, -364]];
			const width = 1765;
			const available = width + 170.5;
			const line = breakIntoLines(output, width).lines[0]!;
			for (const run of [output, line]) {
				const lastGroup = run.infos.at(-1)!.cluster;
				const gapAfterFirst = run.infos.findLastIndex(
					({ cluster }) => cluster === run.infos[0]!.cluster,
				);
				const gapBeforeLast = run.infos.findIndex(
					({ cluster }) => cluster === lastGroup,
				) - 1;
				const space = run.infos.findIndex(({ codepoint }) => codepoint === 0x20);
				expect(spaceMarkOrigins(run)).toEqual(anchors);
				expect(calculateLineWidth(run)).toBe(width);
				const result = justify(font, run, { targetWidth: available });
				expect(spaceMarkOrigins(run)).toEqual(anchors);
				expect(result.finalWidth).toBe(available);
				expect(result.adjustments).toEqual([
					{ type: "spacing", glyphIndices: [space], value: 110.5 },
					{ type: "spacing", glyphIndices: [gapAfterFirst, gapBeforeLast], value: 30 },
				]);
				const shrink = justify(font, run, {
					targetWidth: available - 24,
					minWordSpacingFactor: 1,
				});
				expect(spaceMarkOrigins(run)).toEqual(anchors);
				expect(shrink.finalWidth).toBe(available - 24);
				expect(shrink.adjustments).toEqual([
					{ type: "spacing", glyphIndices: [gapAfterFirst, gapBeforeLast], value: -12 },
				]);
			}
		}
	});

	test(`line wrapping preserves the space and its marks across ${name}`, async () => {
		const font = await Font.fromFile("tests/fixtures/NotoNaskhArabic[wght].ttf");
		const input = new UnicodeBuffer()
			.addStr(`ب ${control}\u0651\u064eب`, 2 ** 32 + 90)
			.setClusterLevel(level);
		const output = new GlyphBuffer();
		for (const direction of ["ltr", "rtl"] as const) {
			const features = disableStack ? [{ tag: tag("mkmk"), enabled: false }] : [];
			const rtl = direction === "rtl";
			shapeInto(font, input, output, { direction, features });
			const anchors = [[11, -486], disableStack ? [12, -496] : [9, -364]];
			for (const [maxWidth, widths, splitAfter] of [
				[220, [772, 221, 772], [2, output.length - 2]],
				[993, [993, 772], [output.length - 2]],
			] as const) {
				for (const spaceGlyph of [font.glyphId(0x20), undefined]) {
					const result = breakIntoLines(output, maxWidth, spaceGlyph);
					expect(result.breakPoints).toEqual(
						splitAfter.map((i) => rtl ? output.length - i : i),
					);
					expect(result.lines.map(calculateLineWidth)).toEqual([...widths]);
					const visualLines = rtl ? result.lines.toReversed() : result.lines;
					expect(visualLines.flatMap((line) => line.glyphIds())).toEqual(output.glyphIds());
					expect(visualLines.flatMap((line) => line.clusters())).toEqual(output.clusters());
					const markedLine = result.lines[maxWidth === 220 ? 1 : 0]!;
					expect(spaceMarkOrigins(markedLine)).toEqual(anchors);
					const width = calculateLineWidth(markedLine);
					if (maxWidth === 220) {
						const serialized = markedLine.serialize();
						const onlyGroup = justify(font, markedLine, {
							targetWidth: width + 60,
							maxWordSpacingFactor: 1,
						});
						expect(onlyGroup.adjustments).toEqual([]);
						expect(onlyGroup.success).toBe(false);
						expect(onlyGroup.finalWidth).toBe(width);
						expect(markedLine.serialize()).toBe(serialized);
					}
					justify(font, markedLine, {
						targetWidth: width + 55.25,
						enableLetterSpacing: false,
					});
					expect(calculateLineWidth(markedLine)).toBe(width + 55.25);
					expect(spaceMarkOrigins(markedLine)).toEqual(anchors);
					expect(calculateLineWidth(output)).toBe(1765);
				}
			}
		}
	});
}

test("an unadjusted final line reports its actual difference from the target", () => {
	for (const text of ["a", "abc"]) {
		const last = line(text);
		const result = justifyParagraph(font, [last], { targetWidth: 200 })[0]!;
		expect(result.delta).toBe(calculateLineWidth(last) - 200);
		expect(result.adjustments).toEqual([]);
	}
});

const extenderFont = {
	...font,
	advanceWidth: () => 50,
	jstf: { scripts: [{ scriptTag: tag("arab"), extenderGlyphs: [42] }] },
} as unknown as Font;

function extendArabic(buffer: GlyphBuffer) {
	return justify(extenderFont, buffer, {
		targetWidth: calculateLineWidth(buffer) + 10,
		script: tag("arab"),
		enableLetterSpacing: false,
	}).adjustments.filter((item) => item.type === "kashida");
}

test("joining letters in Arabic Extended-C allow kashida", () => {
	const run = line("بب");
	run.infos[1].codepoint = 0x10ec3;
	expect(extendArabic(run).map((a) => a.glyphIndices)).toEqual([[0]]);
});

for (const text of ["اب", "ب!", "١٢", "ب\u200cب", "ب\u064e"]) {
	test(`kashida avoids disconnected text ${text}`, () => {
		expect(extendArabic(line(text))).toEqual([]);
	});
}

test("kashida respects reversed RTL joins and does not split mark clusters", () => {
	const run = line("ب\u064eاب", [100, 0, 100, 100]);
	run.infos[1].cluster = 0;
	expect(extendArabic(run).map((a) => a.glyphIndices)).toEqual([[1]]);
	run.reverse();
	run.direction = Direction.RTL;
	expect(extendArabic(run).map((a) => a.glyphIndices)).toEqual([[1]]);
});

test("kashida extends a joined Arabic pair across a retained zero-width joiner", async () => {
	const naskh = await Font.fromFile("tests/fixtures/NotoNaskhArabic[wght].ttf");
	const script = tag("arab");
	Object.defineProperty(naskh, "jstf", {
		value: {
			scripts: [{ scriptTag: script, extenderGlyphs: [naskh.glyphId(0x640)] }],
		},
	});
	for (const direction of ["ltr", "rtl"] as const) {
		for (const clusterLevel of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			const arabic = (text: string) =>
				shape(
					naskh,
					new UnicodeBuffer().addStr(text, 29).setClusterLevel(clusterLevel),
					{ direction, script: "arab" },
				);
			const joined = arabic("بب");
			const withJoiner = arabic("ب\u200dب");
			const joinerIndex = withJoiner.infos.findIndex(
				(info) => info.codepoint === 0x200d,
			);
			const joinedIds = withJoiner.glyphIds();
			joinedIds.splice(joinerIndex, 1);
			expect(joinedIds).toEqual(joined.glyphIds());
			const width = calculateLineWidth(joined);
			expect(calculateLineWidth(withJoiner)).toBe(width);
			expect(
				justify(naskh, withJoiner, {
					targetWidth: width + 30,
					script,
					enableLetterSpacing: false,
				}).adjustments,
			).toEqual([{ type: "kashida", glyphIndices: [1], value: 30 }]);
			expect(withJoiner.positions[joinerIndex]!.xAdvance).toBe(0);
			expect(calculateLineWidth(withJoiner)).toBe(width + 30);

			for (const text of ["ب\u200cب", "ا\u200dب", "ب\u200d", "\u200dب"]) {
				const run = arabic(text);
				expect(
					justify(naskh, run, {
						targetWidth: calculateLineWidth(run) + 30,
						script,
						enableLetterSpacing: false,
					}).adjustments,
				).toEqual([]);
			}
		}
	}
});

test("Kashida avoids a joining gap crossed by an OpenType mark", async () => {
	// TEH is split into a zero-width mark followed by its body. The mark's
	// anchor relative to BEH is (170 - 70, 70 - 15).
	const face = await Font.fromFile("tests/fixtures/joining-anchor.ttf");
	const script = tag("arab");
	const output = new GlyphBuffer();
	const markOrigin = (buffer: GlyphBuffer) => {
		let pen = 0;
		let base = 0;
		let mark = 0;
		let height = 0;
		for (const { info, position } of buffer) {
			if (info.glyphId === 2) base = pen + position.xOffset;
			if (info.glyphId === 7) {
				mark = pen + position.xOffset;
				height = position.yOffset;
			}
			pen += position.xAdvance;
		}
		return [mark - base, height];
	};

	for (const direction of ["ltr", "rtl"] as const) {
		const rtl = direction === "rtl";
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			for (const [text, width, added] of [
				["بتا", 760, 60],
				["بت", 540, 60],
				["بت ا", 860, 70],
			] as const) {
				const origin = 2 ** 32 + 51;
				const input = new UnicodeBuffer()
					.addStr(text, origin)
					.setClusterLevel(level);
				shapeInto(face, input, output, { direction, script: "arab" });
				const fresh = shape(face, input, { direction, script: "arab" });
				expect(output.serialize()).toBe(fresh.serialize());
				const copy = breakIntoLines(output, width).lines[0]!;
				expect(copy.length).toBe(output.length);
				const snapshot = fresh.serialize();
				const reading = rtl ? fresh.infos.toReversed() : fresh.infos;
				expect(
					reading.slice(0, 3).map((info) => [info.glyphId, info.cluster]),
				).toEqual([
					[2, origin],
					[7, origin + 1],
					[6, origin + 1],
				]);
				for (const line of [output, copy]) {
					expect(calculateLineWidth(line)).toBe(width);
					expect(markOrigin(line)).toEqual([100, 55]);
					const result = justify(face, line, {
						script,
						targetWidth: width + added,
					});
					expect(markOrigin(line)).toEqual([100, 55]);
					expect(result.finalWidth).toBe(text === "بت" ? width : width + added);
					expect(result.success).toBe(text !== "بت");
					if (text === "بتا") {
						expect(result.adjustments).toEqual([
							{ type: "kashida", glyphIndices: [rtl ? 0 : 2], value: 60 },
						]);
					} else if (text === "بت") {
						expect(result.adjustments).toEqual([]);
					} else {
						expect(result.adjustments).toEqual([
							{ type: "spacing", glyphIndices: [rtl ? 1 : 3], value: 50 },
							{
								type: "spacing",
								glyphIndices: rtl ? [0, 1] : [2, 3],
								value: 10,
							},
						]);
					}
				}
				expect(fresh.serialize()).toBe(snapshot);
				const copySnapshot = copy.serialize();
				shapeInto(face, input, output, {
					direction,
					script: "arab",
					features: [{ tag: tag("mark"), enabled: false }],
				});
				const control = justify(face, output, {
					script,
					targetWidth: width + added,
					enableLetterSpacing: false,
				});
				expect(control.success).toBe(true);
				expect(
					control.adjustments.filter(({ type }) => type === "kashida"),
				).toHaveLength(text === "بتا" ? 2 : 1);
				expect(copy.serialize()).toBe(copySnapshot);
			}
		}
	}
});

test("a long Arabic run can return one adjustment per joining pair", () => {
	const count = 700_000;
	const run = line("ب".repeat(count + 1));
	const result = justify(extenderFont, run, {
		targetWidth: 100 * run.length + count,
		script: tag("arab"),
		enableLetterSpacing: false,
	});
	expect(result.success).toBe(true);
	expect(result.adjustments.length).toBe(count);
	expect(result.adjustments.at(-1)?.glyphIndices).toEqual([count - 1]);
});

for (const [name, text, preferred, sharedCluster] of [
	["ASCII words", "A B CIX", 4],
	["closing punctuation", "A B )CI", 2],
	["ASCII words with a shared source cluster", "A B CIX", 4, true],
	["closing punctuation with a shared source cluster", "A B )CI", 2, true],
	["a retained word joiner", "A B \u2060CI", 2],
] as const) {
	test(`line wrapping uses source order after AAT reorders a space in ${name}`, async () => {
		const face = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
		const space = face.glyphId(32);
		const data = new DataView(new ArrayBuffer(108));
		// Move B after a following space, in logical order in either direction.
		[
			0x20000, 1, 1, 100, 0, 1, 84, 0x10000000, 1, 6, 16, 36, 60,
		].forEach((value, i) => data.setUint32(i * 4, value));
		[
			6, 4, 2, 8, 1, 0, face.glyphId(66), 4, space, 5,
			0, 0, 0, 0, 1, 0,
			0, 0, 0, 0, 1, 2,
			0, 0, 1, 0x8000, 0, 0x2001,
		].forEach((value, i) => data.setUint16(52 + i * 2, value));
		Object.defineProperties(face, {
			gsub: { value: null },
			gpos: { value: null },
			morx: { value: parseMorx(new Reader(data)) },
		});
		const output = new GlyphBuffer();
		const unicode = analyzeLineBreaks(text);
		expect(canBreakAt(unicode, preferred)).toBe(true);
		for (const direction of [Direction.LTR, Direction.RTL]) {
			const rtl = direction === Direction.RTL;
			for (const level of [
				ClusterLevel.MonotoneGraphemes,
				ClusterLevel.MonotoneCharacters,
				ClusterLevel.Characters,
			]) {
				if (sharedCluster && level !== ClusterLevel.Characters) continue;
				const origin = 4294967341;
				const input = new UnicodeBuffer()
					.setDirection(direction)
					.setClusterLevel(level);
				if (sharedCluster) {
					input.addStr(text.slice(0, 3), origin).addStr(text.slice(3), origin + 2);
				} else {
					input.addStr(text, origin);
				}
				shapeInto(face, input, output);
				const reading = rtl ? output.infos.toReversed() : output.infos;
				const positions = rtl ? output.positions.toReversed() : output.positions;
				if (sharedCluster) {
					expect(reading.slice(2, 4).map((info) => info.cluster)).toEqual([
						origin + 2,
						origin + 2,
					]);
				}
				expect(reading.map((info) => String.fromCodePoint(info.codepoint)).join("")).toBe(
					`A  B${text.slice(4)}`,
				);
				const width = positions.slice(0, -1).reduce((sum, p) => sum + p.xAdvance, 0);
				const prefix = positions.slice(0, preferred).reduce((sum, p) => sum + p.xAdvance, 0);
				const total = calculateLineWidth(output);
				const copy = breakIntoLines(output, total, space).lines[0]!;
				const fresh = shape(face, input);
				for (const shaped of [output, fresh, copy]) {
					const wrapped = breakIntoLines(shaped, width, space);
					expect(wrapped.breakPoints).toEqual([rtl ? output.length - preferred : preferred]);
					expect(wrapped.lines.map(calculateLineWidth)).toEqual([prefix, total - prefix]);
				}
				const widthOnly = breakIntoLines(output, width);
				expect(widthOnly.breakPoints).toEqual([rtl ? 1 : output.length - 1]);

				// The same output buffer can immediately take an unreordered line.
				const plain = new UnicodeBuffer().addStr("A A CIX", 17)
					.setDirection(direction).setClusterLevel(level);
				shapeInto(face, plain, output);
				const plainWidth = calculateLineWidth(output) - face.advanceWidth(face.glyphId(88));
				const plainWrap = breakIntoLines(output, plainWidth, space);
				expect(plainWrap.breakPoints).toEqual([rtl ? 3 : 4]);
			}
		}
	});
}

test("line wrapping keeps a source NUL in a shared cluster", async () => {
	const face = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const text = "A B \0)IA";
	const preferred = 4;
	expect(canBreakAt(analyzeLineBreaks(text), preferred)).toBe(true);
	for (const direction of [Direction.LTR, Direction.RTL]) {
		const rtl = direction === Direction.RTL;
		const input = new UnicodeBuffer()
			.addStr("A B \0", 17)
			.addStr(")IA", 21)
			.setDirection(direction);
		const output = shape(face, input);
		const reading = rtl ? output.infos.toReversed() : output.infos;
		const positions = rtl ? output.positions.toReversed() : output.positions;
		expect(reading[4]).toMatchObject({ cluster: 21, codepoint: 0 });
		expect(reading[5]).toMatchObject({ cluster: 21, codepoint: 0x29 });
		const width = positions.slice(0, -1).reduce((sum, p) => sum + p.xAdvance, 0);
		const prefix = positions.slice(0, preferred).reduce((sum, p) => sum + p.xAdvance, 0);
		const space = face.glyphId(32);
		const wholeLine = breakIntoLines(output, calculateLineWidth(output), space).lines[0]!;
		for (const run of [output, wholeLine]) {
			const wrapped = breakIntoLines(run, width, space);
			expect(wrapped.breakPoints).toEqual([rtl ? output.length - preferred : preferred]);
			expect(calculateLineWidth(wrapped.lines[0]!)).toBe(prefix);
		}
	}
});

const fallbackMarkFont = await Font.loadAsync(
	await Bun.file(
		new URL("../fixtures/variation-normalization.ttf", import.meta.url),
	).arrayBuffer(),
);

test("a fallback accent stays on its base line", () => {
	const reused = new GlyphBuffer();
	for (const direction of ["ltr", "rtl"] as const) {
		const rtl = direction === "rtl";
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			const input = new UnicodeBuffer()
				.addStr("B\u0301A", 2 ** 32 + 91)
				.setClusterLevel(level);
			const options = { direction };
			const fresh = shape(fallbackMarkFont, input, options);
			shapeInto(fallbackMarkFont, input, reused, options);
			for (const run of [fresh, reused]) {
				for (const space of [undefined, fallbackMarkFont.glyphId(0x20)]) {
					const { lines, breakPoints } = breakIntoLines(run, 399, space);
					expect(breakPoints).toEqual([rtl ? 1 : 2]);
					expect(lines.map(calculateLineWidth)).toEqual([400, 300]);
					expect(lines[0]!.infos.map((info) => info.codepoint)).toEqual(
						rtl ? [0x301, 0x42] : [0x42, 0x301],
					);
				}
			}
			shapeInto(fallbackMarkFont, input, reused, {
				direction,
				features: [{ tag: tag("mark"), enabled: false }],
			});
			const detached = breakIntoLines(reused, 399);
			expect(detached.breakPoints).toEqual([
				level === ClusterLevel.MonotoneGraphemes ? (rtl ? 1 : 2) : rtl ? 2 : 1,
			]);
		}
	}
});

test("a preferred Unicode break cannot split a fallback attachment", () => {
	for (const [separator, width] of [
		[" ", 800],
		["\u200b", 700],
	] as const) {
		const text = `B${separator}\u0301AB`;
		expect(canBreakAt(analyzeLineBreaks(text), 2)).toBe(true);
		for (const direction of ["ltr", "rtl"] as const) {
			const input = new UnicodeBuffer()
				.addStr(text)
				.setClusterLevel(ClusterLevel.Characters);
			const run = shape(fallbackMarkFont, input, { direction });
			const space = fallbackMarkFont.glyphId(0x20);
			expect(
				breakIntoLines(run, width, space).lines.map(calculateLineWidth),
			).toEqual([width, 400]);
			const detached = shape(fallbackMarkFont, input, {
				direction,
				features: [{ tag: tag("mark"), enabled: false }],
			});
			expect(breakIntoLines(detached, width, space).breakPoints).toEqual(
				direction === "rtl" ? [3] : [2],
			);
		}
	}
});

test("justification preserves fallback accent origins on copied lines", () => {
	const reused = new GlyphBuffer();
	for (const direction of ["ltr", "rtl"] as const) {
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			for (const [text, base, letterSpacing, width] of [
				["B\u0301AA", 0x42, true, 700],
				["B \u0301AA", 0x20, false, 800],
			] as const) {
				const input = new UnicodeBuffer()
					.addStr(text, 2 ** 32 + 91)
					.setClusterLevel(level);
				const options = { direction };
				const fresh = shape(fallbackMarkFont, input, options);
				shapeInto(fallbackMarkFont, input, reused, options);
				const relativeOrigin = (buffer: GlyphBuffer) => {
					let pen = 0;
					let markX = 0;
					let markY = 0;
					let baseX = 0;
					let baseY = 0;
					for (const { info, position } of buffer) {
						if (info.codepoint === 0x301) {
							markX = pen + position.xOffset;
							markY = position.yOffset;
						}
						if (info.codepoint === base) {
							baseX = pen + position.xOffset;
							baseY = position.yOffset;
						}
						pen += position.xAdvance;
					}
					return [markX - baseX, markY - baseY];
				};
				for (const run of [fresh, reused]) {
					const copied = breakIntoLines(run, width).lines[0]!;
					const original = relativeOrigin(copied);
					expect(original[0]).toBeGreaterThan(0);
					expect(calculateLineWidth(copied)).toBe(width);
					expect(
						justify(fallbackMarkFont, copied, {
							targetWidth: width + 40,
							enableLetterSpacing: letterSpacing,
						}).success,
					).toBe(true);
					expect(relativeOrigin(copied)).toEqual(original);
					expect(
						justify(fallbackMarkFont, copied, {
							targetWidth: width + 20,
							enableLetterSpacing: letterSpacing,
						}).success,
					).toBe(true);
					expect(relativeOrigin(copied)).toEqual(original);
					expect(relativeOrigin(run)).toEqual(original);
				}
			}
		}
	}
});
