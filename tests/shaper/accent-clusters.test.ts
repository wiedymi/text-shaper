import { expect, test } from "bun:test";
import {
	BufferFlags,
	ClusterLevel,
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";
import { feature } from "../../src/shaper/features.ts";

const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
for (const [script, composed] of [
	["latn", "é"],
	["grek", "Έ"],
	["cyrl", "Й"],
] as const) {
	for (const level of [
		ClusterLevel.MonotoneGraphemes,
		ClusterLevel.MonotoneCharacters,
		ClusterLevel.Characters,
	]) {
		test(`${script} composes accents at cluster level ${level} and retains source indices`, () => {
			const text = composed.normalize("NFD") + "!";
			const input = new UnicodeBuffer().addStr(text, 8).setClusterLevel(level);
			const expected = shape(font, new UnicodeBuffer().addStr(composed + "!"));
			const result = shape(font, input);
			expect(result.glyphIds()).toEqual(expected.glyphIds());
			expect(result.positions).toEqual(expected.positions);
			expect(result.clusters()).toEqual([8, 10]);
			const reused = new GlyphBuffer();
			shapeInto(font, input, reused, { script });
			expect(reused.infos).toEqual(result.infos);
			expect(reused.positions).toEqual(result.positions);
			expect(input.clusters).toEqual([8, 9, 10]);
		});
	}
}

for (const syllable of ["が", "ぱ", "ヴ", "ヷ", "ゞ", "ヾ"]) {
	test(`kana ${syllable} uses the spelling supported by the font`, () => {
		const decomposed = syllable.normalize("NFD");
		const base = decomposed.charCodeAt(0);
		const mark = decomposed.charCodeAt(1);
		const ids = new Map([
			[base, 1],
			[syllable.charCodeAt(0), 2],
			[33, 3],
		]);
		const face = {
			glyphId: (cp: number) => ids.get(cp) ?? 0,
			advanceWidth: () => 1000,
			unitsPerEm: 1000,
		} as unknown as Font;
		const input = new UnicodeBuffer().addStr(decomposed + "!", 8);
		const out = new GlyphBuffer();
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			input.setClusterLevel(level);
			shapeInto(face, input, out, { script: "kana" });
			expect(out.glyphIds()).toEqual([2, 3]);
			expect(out.clusters()).toEqual([8, 10]);
			expect(shape(face, input).infos).toEqual(out.infos);
			expect(input.codepoints).toEqual([base, mark, 33]);
		}
		ids.delete(syllable.charCodeAt(0));
		ids.set(mark, 4);
		shapeInto(face, new UnicodeBuffer().addStr(syllable + "!", 8), out);
		expect(out.glyphIds()).toEqual([1, 4, 3]);
		expect(out.clusters()).toEqual([8, 8, 9]);
	});
}

test("kana can decompose when only the base and separate voice mark exist", () => {
	const face = {
		glyphId: (cp: number) => (cp === 0x304c ? 0 : cp),
		advanceWidth: () => 1000,
		unitsPerEm: 1000,
	} as unknown as Font;
	const output = shape(face, new UnicodeBuffer().addStr("が!", 7));
	expect(output.glyphIds()).toEqual([0x304b, 0x3099, 33]);
	expect(output.clusters()).toEqual([7, 7, 8]);
});

const hiragino = "/System/Library/Fonts/Hiragino Sans GB.ttc";
test.skipIf(!(await Bun.file(hiragino).exists()))(
	"decomposed kana avoid missing voice marks in Hiragino Sans GB",
	async () => {
		const face = await Font.fromFile(hiragino);
		const input = new UnicodeBuffer().addStr("か\u3099ハ\u309a");
		expect(shape(face, input).glyphIds()).toEqual([
			face.glyphId(0x304c),
			face.glyphId(0x30d1),
		]);
	},
);

for (const [level, indices, through] of [
	[ClusterLevel.MonotoneCharacters, [5, 6, 6, 8], [5, 5, 8]],
	[ClusterLevel.Characters, [5, 7, 6, 8], [5, 6, 8]],
] as const) {
	test(`accent order tracks only crossed marks at cluster level ${level}`, () => {
		const input = new UnicodeBuffer()
			.addStr("q\u0301\u0323\u0301", 5)
			.setClusterLevel(level);
		const output = shape(font, input);
		expect(output.infos.map((g) => g.codepoint)).toEqual([
			113, 0x323, 0x301, 0x301,
		]);
		expect(output.clusters()).toEqual([...indices]);
	});
	test(`composition through a lower mark tracks its source at cluster level ${level}`, () => {
		const input = new UnicodeBuffer()
			.addStr("e\u0338\u0301!", 5)
			.setClusterLevel(level);
		const output = shape(font, input);
		expect(output.infos.map((g) => g.codepoint)).toEqual([0xe9, 0x338, 33]);
		expect(output.clusters()).toEqual([...through]);
	});
}

const withoutCcmp = { features: [feature("ccmp", false)] };

for (const control of [0x34f, 0xfe0f, 0xe0100]) {
	test(`unencoded U+${control.toString(16)} permits preceding composition`, () => {
		const ids = new Map([
			[0x65, 1],
			[0x301, 2],
			[0xe9, 3],
			[33, 4],
		]);
		const face = {
			glyphId: (cp: number) => ids.get(cp) ?? 0,
			cmap: { subtables: new Map() },
			advanceWidth: () => 500,
		} as unknown as Font;
		const input = new UnicodeBuffer()
			.addCodepoints([0x65, 0x301, control, 33], 7)
			.setFlags(BufferFlags.RemoveDefaultIgnorables);
		const out = new GlyphBuffer();
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			input.setClusterLevel(level);
			shapeInto(face, input, out);
			expect(out.glyphIds()).toEqual([3, 4]);
			expect(out.clusters()).toEqual([7, 10]);
			expect(shape(face, input).infos).toEqual(out.infos);
		}
		const blocked = new UnicodeBuffer()
			.addCodepoints([0x65, control, 0x301], 7)
			.setFlags(BufferFlags.RemoveDefaultIgnorables);
		expect(shape(face, blocked).glyphIds()).toEqual([1, 2]);
	});
}

test("an explicit variation glyph for a mark takes priority over composition", () => {
	const face = {
		glyphId: (cp: number) => (cp === 0xfe0f ? 0 : cp),
		cmap: {
			subtables: new Map([
				[
					"0-5",
					{
						format: 14,
						lookupVariation: (cp: number, selector: number) =>
							cp === 0x301 && selector === 0xfe0f ? 42 : undefined,
					},
				],
			]),
		},
		advanceWidth: () => 500,
	} as unknown as Font;
	const input = new UnicodeBuffer().addStr("e\u0301\ufe0f!");
	expect(shape(face, input).glyphIds()).toEqual([0x65, 42, 33]);
});

test("Recursive composes an accented letter before a selector or grapheme joiner", async () => {
	const face = await Font.fromFile("docs/public/fonts/Recursive-Variable.ttf");
	for (const text of ["e\u0301\ufe0f", "e\u0301\u034f"]) {
		const input = new UnicodeBuffer()
			.addStr(text)
			.setFlags(BufferFlags.RemoveDefaultIgnorables);
		expect(shape(face, input).glyphIds()).toEqual([face.glyphId(0xe9)]);
	}
});

test("a missing precomposed accent falls back to the supported spelling", async () => {
	const partial = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const glyph = partial.glyphId.bind(partial);
	partial.glyphId = (cp) => (cp === 0x1f4 ? 0 : glyph(cp));
	const input = new UnicodeBuffer().addStr("!Ǵ!", 7);
	const expected = shape(
		partial,
		new UnicodeBuffer().addStr("!G\u0301!"),
		withoutCcmp,
	);
	const result = shape(partial, input, withoutCcmp);
	expect(result.glyphIds()).toEqual(expected.glyphIds());
	expect(result.positions).toEqual(expected.positions);
	expect(result.clusters()).toEqual([7, 8, 8, 9]);
	expect(input.codepoints).toEqual([33, 0x1f4, 33]);
});

test("decomposition preserves the available part of a two-accent letter", async () => {
	const partial = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const glyph = partial.glyphId.bind(partial);
	partial.glyphId = (cp) => (cp === 0x1eaf ? 0 : glyph(cp));
	const input = new UnicodeBuffer().addStr("ắ\u0338", 5);
	const output = shape(partial, input, withoutCcmp);
	expect(output.infos.map((g) => g.codepoint)).toEqual([0x103, 0x338, 0x301]);
	expect(output.clusters()).toEqual([5, 5, 5]);
});

for (const [text, indices] of [
	["A\u0300\u0327", [0, 0]],
	["À\u0327", [0, 0]],
	["A\u0300\u0327\u0301", [0, 0, 3]],
	["A\u0300\u0301\u0327", [0, 0, 0]],
] as const) {
	test(`monotone indices preserve a mark crossing hidden by composition in ${text}`, () => {
		const input = new UnicodeBuffer()
			.addStr(text)
			.setClusterLevel(ClusterLevel.MonotoneCharacters);
		expect(shape(font, input).clusters()).toEqual([...indices]);
	});
}

for (const text of ["Α\u0323", "А\u0323", "\u0323"]) {
	test(`an unattached GDEF combining mark in ${text} does not advance`, async () => {
		const inter = await Font.fromFile("docs/public/fonts/Inter-Variable.ttf");
		const mark = inter.glyphId(0x323);
		expect(inter.advanceWidth(mark)).toBe(495);
		const result = shape(inter, new UnicodeBuffer().addStr(text));
		expect(result.positions.at(-1)?.xAdvance).toBe(0);
	});
}

test("missing letterlike symbols use their canonical letters", async () => {
	const partial = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const glyph = partial.glyphId.bind(partial);
	partial.glyphId = (cp) =>
		cp === 0x2126 || cp === 0x212a || cp === 0x212b ? 0 : glyph(cp);
	for (const symbol of ["Ω", "K", "Å"]) {
		const input = new UnicodeBuffer().addStr(symbol, 11);
		const output = shape(partial, input);
		expect(output.glyphIds()).toEqual([
			glyph(symbol.normalize("NFC").codePointAt(0)!),
		]);
		expect(output.clusters()).toEqual([11]);
	}
});

const variableInter = await Font.fromFile(
	"docs/public/fonts/Inter-Variable.ttf",
);
for (const [level, indices] of [
	[ClusterLevel.MonotoneGraphemes, [0, 0, 0]],
	[ClusterLevel.MonotoneCharacters, [0, 1, 1]],
	[ClusterLevel.Characters, [0, 2, 1]],
] as const) {
	test(`an indivisible starter keeps the following marks sortable at level ${level}`, () => {
		// Inter has Ő but lacks U+030B, its combining double acute.
		expect(variableInter.glyphId(0x30b)).toBe(0);
		const input = new UnicodeBuffer()
			.addStr("Ő\u0301\u0323")
			.setClusterLevel(level);
		const output = shape(variableInter, input);
		expect(output.glyphIds()).toEqual([331, 1775, 1770]);
		expect(output.clusters()).toEqual([...indices]);
		const sorted = new UnicodeBuffer()
			.addStr("Ő\u0323\u0301")
			.setClusterLevel(level);
		const reused = new GlyphBuffer();
		shapeInto(variableInter, sorted, reused);
		expect(reused.positions).toEqual(output.positions);
		expect(reused.clusters()).toEqual(
			level === ClusterLevel.MonotoneGraphemes ? [0, 0, 0] : [0, 1, 2],
		);
	});
}

for (const [script, letter] of [
	["hebr", "\ufb1d"],
	["hebr", "\ufb2c"],
	["hebr", "\ufb4e"],
	["arab", "\u0623"],
	["arab", "\u06d3"],
] as const) {
	test(`${script} uses every part of an unmapped ${letter} at its source index`, () => {
		const parts = [...letter.normalize("NFD")].map((c) => c.codePointAt(0)!);
		const cp = letter.charCodeAt(0);
		const ids = new Map(parts.map((c, i) => [c, i + 1]));
		ids.set(33, 9);
		const face = {
			glyphId: (c: number) => ids.get(c) ?? 0,
			advanceWidth: () => 500,
			unitsPerEm: 1000,
		} as unknown as Font;
		const options = { script, direction: "rtl" } as const;
		const input = new UnicodeBuffer().addStr(letter + "!", 7);
		const decomposed = new UnicodeBuffer().addStr(
			letter.normalize("NFD") + "!",
		);
		const expected = shape(face, decomposed, options);
		expect(expected.glyphIds()).not.toContain(0);
		const out = new GlyphBuffer();
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			shapeInto(face, input.setClusterLevel(level), out, options);
			expect(out.glyphIds()).toEqual(expected.glyphIds());
			expect(out.clusters()).toEqual([8, ...parts.map(() => 7)]);
			expect(shape(face, input, { direction: "rtl" }).infos).toEqual(out.infos);
		}
		expect(input.codepoints).toEqual([cp, 33]);
		ids.set(cp, 6);
		expect(shape(face, input, options).glyphIds()).toEqual([9, 6]);
		ids.delete(cp);
		ids.delete(parts[1]!);
		expect(shape(face, input, options).glyphIds()).toEqual([9, 0]);
	});
}

for (const [file, letter] of [
	["LucidaGrande.ttc", "\ufb1d"],
	["Supplemental/AlBayan.ttc", "\u06d3"],
] as const) {
	const path = "/System/Library/Fonts/" + file;
	test.skipIf(!(await Bun.file(path).exists()))(
		`${file} uses its base and mark for ${letter}`,
		async () => {
			const face = await Font.fromFile(path);
			const options = { direction: "rtl" } as const;
			const out = shape(face, new UnicodeBuffer().addStr(letter), options);
			const parts = shape(
				face,
				new UnicodeBuffer().addStr(letter.normalize("NFD")),
				options,
			);
			expect(out.glyphIds()).not.toContain(0);
			expect(out.glyphIds()).toEqual(parts.glyphIds());
			expect(out.positions).toEqual(parts.positions);
		},
	);
}

test("Hebrew uses supported presentation forms when mark attachment is unavailable", async () => {
	const ids = new Map([
		[0x20, 1],
		[0x5e9, 2],
		[0x5c1, 3],
		[0x5bc, 4],
		[0xfb2a, 5],
		[0xfb49, 6],
		[0xfb2c, 7],
		[0x5d0, 8],
		[0x5b8, 9],
		[0xfb2f, 10],
	]);
	const font = {
		glyphId: (cp: number) => ids.get(cp) ?? 0,
		advanceWidth: (id: number) =>
			[0, 200, 500, 0, 0, 540, 560, 580, 490, 0, 530][id]!,
		unitsPerEm: 1000,
	} as unknown as Font;
	const origin = 2 ** 32 + 7;
	const output = new GlyphBuffer();
	for (const level of [
		ClusterLevel.MonotoneGraphemes,
		ClusterLevel.MonotoneCharacters,
		ClusterLevel.Characters,
	]) {
		for (const features of [[], [feature("mark", false)]]) {
			const opts = { direction: "rtl", features } as const;
			for (const [text, glyph, width] of [
				["\u05e9\u05c1", 5, 540],
				["\ufb2a", 5, 540],
				["\u05e9\u05bc\u05c1", 7, 580],
				["\u05e9\u05c1\u05bc", 7, 580],
				["\ufb2c", 7, 580],
				["\u05d0\u05b8", 10, 530],
				["\ufb2f", 10, 530],
			] as const) {
				const input = new UnicodeBuffer()
					.addStr(text + " ", origin)
					.setClusterLevel(level);
				const fresh = shape(font, input, opts);
				expect(fresh.glyphIds()).toEqual([1, glyph]);
				expect(fresh.clusters()).toEqual([origin + text.length, origin]);
				expect(fresh.positions.map((position) => position.xAdvance)).toEqual([
					200,
					width,
				]);
				shapeInto(font, input, output, opts);
				expect(output.infos).toEqual(fresh.infos);
				expect(output.positions).toEqual(fresh.positions);
				expect(input.clusters).toEqual(
					Array.from(text + " ", (_, i) => origin + i),
				);
			}
		}
	}
	const crossed = new UnicodeBuffer().addStr("\u05e9\u05b8\u05c1", origin);
	crossed.setClusterLevel(ClusterLevel.MonotoneCharacters);
	const merged = shape(font, crossed, { direction: "rtl" });
	expect(merged.glyphIds()).toEqual([9, 5]);
	expect(merged.clusters()).toEqual([origin, origin]);
	crossed.setClusterLevel(ClusterLevel.Characters);
	expect(shape(font, crossed, { direction: "rtl" }).clusters()).toEqual([
		origin + 1,
		origin,
	]);

	ids.delete(0xfb49);
	for (const text of ["\u05e9\u05bc\u05c1", "\u05e9\u05c1\u05bc"]) {
		expect(
			shape(font, new UnicodeBuffer().addStr(text), {
				direction: "rtl",
			}).glyphIds(),
		).toEqual([7]);
	}
	ids.delete(0xfb2a);
	const unsupported = shape(font, new UnicodeBuffer().addStr("\u05e9\u05c1"), {
		direction: "rtl",
	});
	expect(unsupported.glyphIds()).toEqual([3, 2]);

	const attachedFont = await Font.fromFile(
		"reference/rustybuzz/benches/fonts/NotoSansHebrew-Regular.ttf",
	);
	const attachedInput = new UnicodeBuffer().addStr("\u05e9\u05b8\u05c1");
	const attached = shape(attachedFont, attachedInput, { direction: "rtl" });
	expect(attached.glyphIds()).toEqual([139, 96, 61]);
	expect(attached.positions.map((position) => position.xOffset)).toEqual([
		219, 544, 0,
	]);
	const disabled = shape(attachedFont, attachedInput, {
		direction: "rtl",
		features: [feature("mark", false)],
	});
	expect(disabled.glyphIds()).toEqual([139, 62]);
});

test("nonspacing marks take no horizontal advance with positioning disabled", () => {
	const output = new GlyphBuffer();
	const input = new UnicodeBuffer().addStr("q\u0323\u0301V", 19);
	const features = ["mark", "mkmk", "kern"].map((tag) => feature(tag, false));
	for (const [level, clusters] of [
		[ClusterLevel.MonotoneGraphemes, [19, 19, 19, 22]],
		[ClusterLevel.MonotoneCharacters, [19, 20, 21, 22]],
		[ClusterLevel.Characters, [19, 20, 21, 22]],
	] as const) {
		input.setClusterLevel(level);
		shapeInto(font, input, output, { features });
		expect(output.glyphIds()).toEqual([849, 1775, 1770, 456]);
		expect(output.clusters()).toEqual([...clusters]);
		expect(output.positions.map(({ xAdvance }) => xAdvance)).toEqual([
			1254, 0, 0, 1413,
		]);
		expect(output.positions.every(({ xOffset, yOffset }) => !xOffset && !yOffset))
			.toBe(true);
		expect(shape(font, input, { features }).positions).toEqual(output.positions);
	}
});
