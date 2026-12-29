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

const font = await Font.fromFile("tests/fixtures/khmer-sinhala.ttf");

test("a leading Khmer subscript gets its own base at the original cluster", () => {
	const input = new UnicodeBuffer().addCodepoints([0x17d2, 0x1789], 17);
	const output = new GlyphBuffer();
	shapeInto(font, input, output, { script: "khmr" });
	expect(output.infos.map((g) => [g.glyphId, g.cluster])).toEqual([
		[6, 17],
		[3, 17],
	]);
	expect(input.codepoints).toEqual([0x17d2, 0x1789]);
	expect(input.clusters).toEqual([17, 18]);
});

test("respect the dotted circle flag and an explicit base", () => {
	const buffer = new UnicodeBuffer()
		.addCodepoint(0x17d2)
		.setScript("khmr")
		.setFlags(
			BufferFlags.DoNotInsertDottedCircle | BufferFlags.BeginningOfText,
		);
	expect(shape(font, buffer).infos.map((g) => g.glyphId)).toEqual([2]);
	const explicit = new UnicodeBuffer()
		.addCodepoints([0x25cc, 0x17d2])
		.setScript("khmr");
	expect(shape(font, explicit).infos.map((g) => g.glyphId)).toEqual([6, 2]);
});

test("beginning-of-text marks respect preceding context and caller clusters", () => {
	const buffer = new UnicodeBuffer()
		.addCodepoint(0x301, 9)
		.setScript("latn")
		.setClusterLevel(ClusterLevel.Characters);
	expect(shape(font, buffer).infos).toHaveLength(1);
	buffer.setFlags(BufferFlags.BeginningOfText);
	expect(
		shape(font, buffer).infos.map((g) => [g.codepoint, g.cluster]),
	).toEqual([
		[0x25cc, 9],
		[0x301, 9],
	]);
	buffer.setPreContext("e");
	expect(shape(font, buffer).infos).toHaveLength(1);
});

for (const [script, name, text, ids] of [
	["mymr", "Myanmar", [0x102b, 0x103e, 0x103a, 0x103a], [386, 174, 384, 381]],
	[
		"deva",
		"Devanagari",
		[0x930, 0x94d, 0x930, 0x94d, 0x200d],
		[209, 52, 81, 3],
	],
	["deva", "Devanagari", [0x930, 0x94d, 0x915, 0x93c, 0x200d], [92, 181, 3]],
	[
		"deva",
		"Devanagari",
		[0x905, 0x93c, 0x94d, 0x200d, 0x930, 0x93f],
		[598, 137, 81, 3, 52],
	],
	[
		"deva",
		"Devanagari",
		[0x93f, 0x94d, 0x200d, 0x902, 0x903],
		[134, 81, 598, 3, 6, 7],
	],
	["deva", "Devanagari", [0x915, 0x94d, 0x930, 0x94d], [254, 81]],
	["deva", "Devanagari", [0x915, 0x93c, 0x94d, 0x200d], [221, 3]],
	["mymr", "Myanmar", [0x102b, 0x102d, 0x102f], [386, 367, 369, 386, 209]],
	["khmr", "Khmer", [0x179a, 0x200d, 0x17b7, 0x17b6], [292, 3, 106]],
	[
		"deva",
		"Devanagari",
		[0x94d, 0x93c, 0x200d, 0x915, 0x93f],
		[67, 134, 674, 3, 25],
	],
	["deva", "Devanagari", [0x915, 0x94d, 0x93c], [92, 81]],
	["deva", "Devanagari", [0x915, 0x902, 0x93c], [25, 6, 134, 64]],
	["deva", "Devanagari", [0x915, 0x902, 0x200c], [25, 3, 6]],
	["deva", "Devanagari", [0x915, 0x902, 0x902, 0x200c], [25, 3, 6, 6]],
	["mymr", "Myanmar", [0x1000, 0x102f, 0x1032], [4, 373, 209]],
	[
		"mymr",
		"Myanmar",
		[0x1000, 0x102f, 0x1030, 0x1036, 0x1032],
		[4, 377, 373, 209, 361],
	],
	["khmr", "Khmer", [0x25cc, 0x200d, 0x17ca], [384, 3, 384, 144]],
	["khmr", "Khmer", [0x1780, 0x17ca, 0x200d, 0x17ca], [49, 144, 3, 384, 144]],
	["deva", "Devanagari", [0x964, 0x93f], [104, 67, 134]],
	["deva", "Devanagari", [0x915, 0x200d, 0x93f], [601, 25, 3]],
	["deva", "Devanagari", [0x915, 0x94d, 0x200d, 0x93f], [183, 3, 67, 134]],
	["deva", "Devanagari", [0x200d, 0x93f], [67, 134, 3]],
	["deva", "Devanagari", [0x915, 0x902, 0x200d, 0x93f], [25, 6, 67, 134, 3]],
	["deva", "Devanagari", [0x915, 0x93f, 0x94d, 0x93f], [598, 601, 25, 81]],
	["deva", "Devanagari", [0x930, 0x94d, 0x25cc, 0x93f], [67, 134, 181]],
	["mymr", "Myanmar", [0x1000, 0x1032, 0x102e], [4, 373, 386, 370]],
	["mymr", "Myanmar", [0x1000, 0x103d, 0x103a, 0x103e], [4, 48, 381, 386, 384]],
	["mymr", "Myanmar", [0x1000, 0x102b, 0x103a, 0x1031], [4, 174, 372, 386]],
	[
		"mymr",
		"Myanmar",
		[0x1000, 0x103b, 0x103a, 0x103b],
		[4, 382, 381, 386, 382],
	],
	["khmr", "Khmer", [0x1780, 0x17c9, 0x17d2, 0x179a], [220, 49, 141]],
	["mymr", "Myanmar", [0x1000, 0x103a, 0x1037], [4, 378, 381]],
	["mymr", "Myanmar", [0x1000, 0x102f, 0x103a, 0x1037], [4, 395, 381]],
	[
		"mymr",
		"Myanmar",
		[0x1004, 0x1037, 0x103a, 0x1031],
		[8, 378, 381, 372, 386],
	],
	[
		"mymr",
		"Myanmar",
		[0x1000, 0x1039, 0x1000, 0x1031, 0x103a],
		[372, 4, 211, 386, 381],
	],
	["mymr", "Myanmar", [0x103c, 0x103a], [47, 386, 386, 381]],
	["mymr", "Myanmar", [0x1000, 0x1031, 0x1039, 0x1000], [372, 4, 386, 211]],
	["mymr", "Myanmar", [0x1000, 0x103c, 0x103c], [198, 4, 47, 386]],
	["mymr", "Myanmar", [0x1000, 0x200d, 0x1031], [4, 3, 372, 386]],
	["mymr", "Myanmar", [0x1040, 0x1031], [372, 50]],
	["mymr", "Myanmar", [0x1000, 0x1031, 0x1031], [372, 372, 4]],
	["khmr", "Khmer", [0x17d2, 0x179a, 0x17d2, 0x179a], [220, 220, 384]],
	["khmr", "Khmer", [0x200d, 0x17b7], [384, 3, 105]],
	["khmr", "Khmer", [0x1780, 0x200d, 0x17ca], [49, 144]],
	["khmr", "Khmer", [0x1780, 0x200c, 0x17ca, 0x17c1], [131, 49, 3, 144]],
	["khmr", "Khmer", [0x17c1, 0x17ca], [131, 384, 384, 144]],
	["khmr", "Khmer", [0x17c6, 0x17c1], [131, 384, 137]],
	["khmr", "Khmer", [0x1780, 0x17d2, 0x17c4], [49, 159, 131, 384, 104]],
	["khmr", "Khmer", [0x1780, 0x17c1, 0x17c6, 0x17c1], [131, 49, 137, 131, 384]],
	["khmr", "Khmer", [0x1780, 0x17c1, 0x17d2, 0x179a], [220, 131, 49]],
	["deva", "Devanagari", [0x93f], [67, 134]],
	["mymr", "Myanmar", [0x103d, 0x103e, 0x1031], [372, 386, 362]],
	["khmr", "Khmer", [0x17d2, 0x179a], [220, 384]],
	["deva", "Devanagari", [0x94d, 0x200d, 0x91f, 0x93f], [67, 134, 81, 3, 35]],
	["mymr", "Myanmar", [0x1004, 0x103a, 0x1039], [386, 189]],
	[
		"mymr",
		"Myanmar",
		[0x103a, 0x1039, 0x1018, 0x1031],
		[386, 381, 372, 386, 271],
	],
	["mymr", "Myanmar", [0x1000, 0x1039, 0x1018, 0x1031], [372, 4, 271]],
	["deva", "Devanagari", [0x915, 0x94d, 0x93f], [25, 81, 67, 134]],
	["deva", "Devanagari", [0x915, 0x902, 0x93e], [25, 6, 134, 66]],
	["mymr", "Myanmar", [0x1000, 0x1039, 0x1031], [4, 380, 372, 386]],
	["mymr", "Myanmar", [0x1000, 0x1031, 0x103c], [372, 4, 47, 386]],
	["khmr", "Khmer", [0x1780, 0x17c1, 0x17c1], [131, 49, 131, 384]],
	["khmr", "Khmer", [0x1780, 0x17d2, 0x17d2], [49, 159, 384, 159]],
] as const) {
	const path = `reference/rustybuzz/benches/fonts/NotoSans${name}-Regular.ttf`;
	test.skipIf(!(await Bun.file(path).exists()))(
		`${name} reorders syllable ${text.map((cp) => cp.toString(16)).join(" ")}`,
		async () => {
			const f = await Font.fromFile(path);
			const input = new UnicodeBuffer().addCodepoints([...text], 23);
			const out = shape(f, input, { script });
			expect(out.infos.map((g) => g.glyphId)).toEqual([...ids]);
			expect(out.infos.every((g) => g.cluster === 23)).toBe(true);
			const reused = new GlyphBuffer();
			shapeInto(f, input, reused, { script });
			expect(reused.infos).toEqual(out.infos);
			expect(reused.positions).toEqual(out.positions);
		},
	);
}

test("never insert a missing dotted-circle glyph", async () => {
	const f = await Font.fromFile("tests/fixtures/test_glyphs-glyf_colr_1.ttf");
	expect(f.glyphId(0x25cc)).toBe(0);
	for (const [script, mark] of [
		["deva", 0x93e],
		["mymr", 0x1031],
		["khmr", 0x17d2],
	] as const) {
		const input = new UnicodeBuffer()
			.addCodepoint(mark)
			.setFlags(BufferFlags.BeginningOfText);
		expect(shape(f, input, { script }).infos.map((g) => g.codepoint)).toEqual([
			mark,
		]);
	}
});

test("do not move Myanmar stack clusters in character mode", () => {
	const input = new UnicodeBuffer()
		.addCodepoints([0x1000, 0x1039, 0x1018, 0x1031], 12)
		.setClusterLevel(ClusterLevel.Characters);
	expect(
		shape(font, input, { script: "mymr" }).infos.map((g) => g.cluster),
	).toEqual([15, 12, 13, 14]);
});

test("a suppressed circle stays absent after an incomplete kinzi prefix", () => {
	const input = new UnicodeBuffer()
		.addCodepoints([0x1004, 0x103a, 0x1039])
		.setFlags(BufferFlags.DoNotInsertDottedCircle);
	expect(
		shape(font, input, { script: "mymr" }).infos.map((g) => g.codepoint),
	).toEqual(input.codepoints);
});

test("Myanmar pre-base movement keeps monotone character clusters ordered", () => {
	const input = new UnicodeBuffer()
		.addCodepoints([0x1000, 0x1031, 0x1001], 15)
		.setClusterLevel(ClusterLevel.MonotoneCharacters);
	expect(
		shape(font, input, { script: "mymr" }).infos.map((g) => g.cluster),
	).toEqual([15, 15, 17]);
});

test("a mark after a space needs its own base, a mark after a hyphen does not", () => {
	for (const [script, mark] of [
		["deva", 0x93e],
		["mymr", 0x102c],
		["khmr", 0x17c6],
	] as const) {
		const input = new UnicodeBuffer().addCodepoints(
			[0x20, mark, 0x2d, mark],
			7,
		);
		expect(
			shape(font, input, { script }).infos.map((g) => [g.codepoint, g.cluster]),
		).toEqual([
			[0x20, 7],
			[0x25cc, 7],
			[mark, 7],
			[0x2d, 9],
			[mark, 9],
		]);
	}
});

test("a leading accent does not truncate the rest of the run", () => {
	const input = new UnicodeBuffer()
		.addCodepoints([0x301, 0x41, 0x42])
		.setFlags(BufferFlags.BeginningOfText);
	expect(
		shape(font, input, { script: "latn" }).infos.map((g) => g.codepoint),
	).toEqual([0x25cc, 0x301, 0x41, 0x42]);
});

test("COENG cannot take an explicit dotted circle as its subscript", () => {
	const input = new UnicodeBuffer().addCodepoints([0x1780, 0x17d2, 0x25cc], 12);
	expect(
		shape(font, input, { script: "khmr" }).infos.map((g) => g.cluster),
	).toEqual([12, 12, 14]);
});

const myanmarPath =
	"reference/rustybuzz/benches/fonts/NotoSansMyanmar-Regular.ttf";
test.skipIf(!(await Bun.file(myanmarPath).exists()))(
	"a contextual adjustment cannot cross a skipped ligature component",
	async () => {
		const f = await Font.fromFile(myanmarPath);
		const input = new UnicodeBuffer().addCodepoints([
			0x1018, 0x103c, 0x103d, 0x102b, 0x102b,
		]);
		const out = shape(f, input, { script: "mymr" });
		expect(out.infos.map((g) => g.glyphId)).toEqual([195, 28, 367, 367]);
		expect(out.positions.map((p) => p.xAdvance)).toEqual([229, 1124, 267, 267]);
	},
);

const devaPath =
	"reference/rustybuzz/benches/fonts/NotoSansDevanagari-Regular.ttf";
test.skipIf(!(await Bun.file(devaPath).exists()))(
	"a joined final halant keeps the base and trailing non-joiner clusters separate",
	async () => {
		const f = await Font.fromFile(devaPath);
		for (const [text, clusters] of [
			[
				[0x930, 0x94d, 0x915, 0x94d, 0x200d],
				[0, 0, 2, 2, 2],
			],
			[
				[0x915, 0x94d, 0x200d, 0x902, 0x200c],
				[0, 0, 0, 0, 4],
			],
			[
				[0x915, 0x200c, 0x93f, 0x94d, 0x200d, 0x947],
				[0, 1, 1, 1, 1, 1],
			],
		] as const) {
			const input = new UnicodeBuffer().addCodepoints([...text]);
			expect(
				shape(f, input, { script: "deva" }).infos.map((g) => g.cluster),
			).toEqual([...clusters]);
		}
	},
);

test.skipIf(!(await Bun.file(myanmarPath).exists()))(
	"kinzi cannot stack the next syllable",
	async () => {
		const f = await Font.fromFile(myanmarPath);
		const input = new UnicodeBuffer().addCodepoints([
			0x1004, 0x103a, 0x1039, 0x1000, 0x1000,
		]);
		const out = shape(f, input, { script: "mymr" });
		expect(out.infos.map((g) => [g.glyphId, g.cluster])).toEqual([
			[4, 0],
			[189, 0],
			[4, 4],
		]);
	},
);

const khmerPath = "reference/rustybuzz/benches/fonts/NotoSansKhmer-Regular.ttf";
test.skipIf(!(await Bun.file(khmerPath).exists()))(
	"a joiner cannot act as the base for mark positioning",
	async () => {
		const f = await Font.fromFile(khmerPath);
		for (const joiner of [0x200c, 0x200d]) {
			const input = new UnicodeBuffer().addCodepoints([0x1785, joiner, 0x17c6]);
			const out = shape(f, input, { script: "khmr" });
			expect(out.positions[2]).toMatchObject({ xOffset: -32, yOffset: -29 });
		}
	},
);

test("ordering combining marks keeps source clusters in character mode", () => {
	const input = new UnicodeBuffer()
		.addCodepoints([0x1000, 0x103a, 0x1037], 17)
		.setClusterLevel(ClusterLevel.Characters);
	const out = shape(font, input, { script: "mymr" });
	expect(out.infos.map((g) => g.cluster)).toEqual([17, 19, 18]);
	expect(input.clusters).toEqual([17, 18, 19]);
	expect(input.codepoints).toEqual([0x1000, 0x103a, 0x1037]);
});

// A space glyph lets these assertions inspect the retained non-joiner.
const fontWithSpace = await Font.fromFile(
	"tests/fixtures/NotoSansNewa-Regular.ttf",
);

test("a non-joiner ends a modifier group but keeps the following mark's source index", () => {
	for (const [codepoints, clusters] of [
		[
			[0x915, 0x200c, 0x93c],
			[0, 1, 1, 1],
		],
		[
			[0x915, 0x902, 0x200c, 0x93e],
			[0, 0, 0, 2, 2],
		],
	] as const) {
		const input = new UnicodeBuffer().addCodepoints([...codepoints], 13);
		const out = shape(fontWithSpace, input, { script: "deva" });
		expect(out.infos.map((g) => g.cluster)).toEqual(
			clusters.map((i) => 13 + i),
		);
		expect(out.infos.at(-2)?.codepoint).toBe(0x25cc);
	}
});

test("monotone character mode merges only the signs that crossed", () => {
	for (const [script, codepoints, expected] of [
		["mymr", [0x1000, 0x102f, 0x1030, 0x1036, 0x1032], [0, 1, 1, 1, 1]],
		["deva", [0x915, 0x902, 0x902, 0x200c], [0, 1, 1, 1]],
	] as const) {
		const input = new UnicodeBuffer()
			.addCodepoints([...codepoints])
			.setClusterLevel(ClusterLevel.MonotoneCharacters);
		const out = shape(fontWithSpace, input, { script });
		expect(out.infos.map((g) => g.cluster)).toEqual([...expected]);
	}
});

test.skipIf(!(await Bun.file(khmerPath).exists()))(
	"joiners are transparent between stacked marks",
	async () => {
		const f = await Font.fromFile(khmerPath);
		for (const joiner of [0x200c, 0x200d]) {
			const input = new UnicodeBuffer().addCodepoints([
				0x1780,
				0x17ca,
				joiner,
				0x17b8,
			]);
			const out = shape(f, input, { script: "khmr" });
			expect(out.positions[3]).toMatchObject({ xOffset: -23, yOffset: 113 });
		}
	},
);

test.skipIf(!(await Bun.file(khmerPath).exists()))(
	"a mark skipped inside a ligature shares its monotone cluster",
	async () => {
		const f = await Font.fromFile(khmerPath);
		const input = new UnicodeBuffer().addCodepoints(
			[0x1794, 0x17c9, 0x17b6],
			17,
		);
		for (const level of [
			ClusterLevel.Characters,
			ClusterLevel.MonotoneCharacters,
		]) {
			input.setClusterLevel(level);
			const out = shape(f, input, { script: "khmr" });
			expect(out.infos.map((g) => g.glyphId)).toEqual([278, 141]);
			expect(out.infos.map((g) => g.cluster)).toEqual(
				level === ClusterLevel.Characters ? [17, 18] : [17, 17],
			);
		}
	},
);

for (const [script, name, text, ids, offsets] of [
	["deva", "Devanagari", [0x903, 0x902], [134, 7, 6], [0, 0, -314]],
	["deva", "Devanagari", [0x915, 0x93f, 0x93c], [598, 64, 25], [0, 0, 0]],
	[
		"deva",
		"Devanagari",
		[0x902, 0x902, 0x902],
		[134, 6, 6, 134, 6],
		[0, -42, -42, 0, -42],
	],
	[
		"deva",
		"Devanagari",
		[0x930, 0x94d, 0x93f],
		[67, 134, 52, 81],
		[0, 0, 0, -23],
	],
	[
		"deva",
		"Devanagari",
		[0x93f, 0x200d, 0x902],
		[67, 3, 134, 6],
		[0, 0, 0, -42],
	],
	["khmr", "Khmer", [0x200d, 0x17b7], [384, 3, 105], [0, 0, 0]],
	["khmr", "Khmer", [0x200c, 0x17b7], [384, 3, 105], [0, 0, -20]],
	["khmr", "Khmer", [0x179a, 0x200d, 0x17cc], [78, 3, 149], [0, 0, 150]],
	[
		"mymr",
		"Myanmar",
		[0x1037, 0x200d, 0x103c],
		[386, 378, 3, 594, 47, 386],
		[0, 30, 0, 0, 0, 0],
	],
] as const) {
	const path = `reference/rustybuzz/benches/fonts/NotoSans${name}-Regular.ttf`;
	test.skipIf(!(await Bun.file(path).exists()))(
		`${name} positions ${text.map((cp) => cp.toString(16)).join(" ")}`,
		async () => {
			const f = await Font.fromFile(path);
			const input = new UnicodeBuffer().addCodepoints([...text], 13);
			const out = shape(f, input, { script });
			expect(out.infos.map((g) => g.glyphId)).toEqual([...ids]);
			expect(out.positions.map((p) => p.xOffset)).toEqual([...offsets]);
			expect(input.codepoints).toEqual([...text]);
		},
	);
}

test.skipIf(!(await Bun.file(devaPath).exists()))(
	"Devanagari vocalic L signs stay with the base through contextual substitutions",
	async () => {
		const f = await Font.fromFile(devaPath);
		for (const [base, sign, glyphs] of [
			[0x915, 0x962, [25, 668]],
			[0x934, 0x963, [55, 671]],
			[0x958, 0x962, [25, 670]],
			[0x958, 0x963, [25, 673]],
		] as const) {
			const input = new UnicodeBuffer().addCodepoints([base, sign]);
			const out = shape(f, input, { script: "deva" });
			expect(out.infos.map((g) => g.glyphId)).toEqual([...glyphs]);
			expect(out.infos.map((g) => g.cluster)).toEqual([0, 0]);
		}
	},
);

test.skipIf(!(await Bun.file(devaPath).exists()))(
	"Devanagari pre-base vowels, symbols and accents respect syllable boundaries",
	async () => {
		const f = await Font.fromFile(devaPath);
		for (const [text, glyphs] of [
			[
				[0x915, 0x94e],
				[82, 25],
			],
			[
				[0x900, 0x962],
				[134, 4, 134, 102],
			],
			[
				[0x93d, 0x962],
				[65, 134, 102],
			],
			[
				[0x950, 0x962],
				[84, 134, 102],
			],
			[
				[0x951, 0x952],
				[134, 86, 85],
			],
			[
				[0x952, 0x93c],
				[134, 64, 86],
			],
			[
				[0x903, 0x951],
				[134, 85, 7],
			],
			[
				[0x915, 0x94d, 0x97d, 0x962],
				[183, 129, 102],
			],
		] as const) {
			const input = new UnicodeBuffer().addCodepoints([...text]);
			const out = shape(f, input, { script: "deva" });
			expect(out.infos.map((g) => g.glyphId)).toEqual([...glyphs]);
		}
	},
);

test.skipIf(!(await Bun.file(devaPath).exists()))(
	"character clusters retain the first ligature component after mark reordering",
	async () => {
		const f = await Font.fromFile(devaPath);
		const input = new UnicodeBuffer()
			.addCodepoints([0x94d, 0x93c])
			.setClusterLevel(ClusterLevel.Characters);
		const out = shape(f, input, { script: "deva" });
		expect(out.infos.map((g) => g.cluster)).toEqual([1, 1]);
	},
);

test.skipIf(!(await Bun.file(devaPath).exists()))(
	"repeated pre-base signs keep their own source indices in character mode",
	async () => {
		const f = await Font.fromFile(devaPath);
		for (const [codes, indices] of [
			[
				[0x915, 0x93f, 0x93f],
				[2, 1, 0],
			],
			[
				[0x93f, 0x93f],
				[1, 0, 0],
			],
		] as const) {
			const input = new UnicodeBuffer()
				.addCodepoints([...codes])
				.setClusterLevel(ClusterLevel.Characters);
			const out = shape(f, input, { script: "deva" });
			expect(out.infos.map((g) => g.cluster)).toEqual([...indices]);
		}
	},
);

test.skipIf(!(await Bun.file(khmerPath).exists()))(
	"Khmer substitutions stop at a non-joiner between the shifter and vowel",
	async () => {
		const f = await Font.fromFile(khmerPath);
		const input = new UnicodeBuffer().addCodepoints([
			0x179f, 0x17ca, 0x200c, 0x17b8,
		]);
		const out = shape(f, input, { script: "khmr" });
		expect(out.infos.map((g) => [g.glyphId, g.cluster])).toEqual([
			[83, 0],
			[144, 0],
			[3, 2],
			[109, 2],
		]);
	},
);

const thaiPath = "reference/rustybuzz/benches/fonts/NotoSansThai-Regular.ttf";
test.skipIf(!(await Bun.file(thaiPath).exists()))(
	"Thai composition can see the preceding vowel across a non-joiner",
	async () => {
		const f = await Font.fromFile(thaiPath);
		const input = new UnicodeBuffer().addCodepoints([
			0xe01, 0xe31, 0x200c, 0xe48,
		]);
		const out = shape(f, input, { script: "thai" });
		expect(out.glyphIds()).toEqual([29, 45, 103, 44]);
		expect(out.clusters()).toEqual([0, 0, 2, 2]);
		expect(out.positions[3]).toMatchObject({ xOffset: 28, yOffset: -57 });
	},
);

function checkBackwardMyanmarClusters(f: Font, glyphs: number[]): void {
	const reused = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		const input = new UnicodeBuffer()
			.addCodepoints([0x103c, 0x1019], 4)
			.setFlags(BufferFlags.DoNotInsertDottedCircle)
			.setDirection(Direction.BTT)
			.setClusterLevel(level);
		shapeInto(f, input, reused);
		expect(reused.infos.map((g) => g.codepoint)).toEqual([0x103c, 0x1019]);
		expect(reused.glyphIds()).toEqual(glyphs);
		expect(reused.clusters()).toEqual(
			level === ClusterLevel.Characters ? [4, 5] : [4, 4],
		);
		expect(shape(f, input).infos).toEqual(reused.infos);
		expect(input.clusters).toEqual([4, 5]);
	}
}

test("Myanmar keeps backward clusters monotone with missing glyphs", () => {
	checkBackwardMyanmarClusters(font, [
		font.glyphId(0x103c),
		font.glyphId(0x1019),
	]);
});

test.skipIf(!(await Bun.file(myanmarPath).exists()))(
	"Noto Sans Myanmar keeps backward clusters monotone without dotted circles",
	async () =>
		checkBackwardMyanmarClusters(await Font.fromFile(myanmarPath), [47, 29]),
);

test("Shan E is reordered as a left vowel without changing its source", () => {
	const nominal = {
		glyphId: (cp: number) => cp,
		advanceWidth: () => 100,
	} as unknown as Font;
	const result = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		const codepoints = [0x1075, 0x1084, 0x1085, 0x1076];
		const input = new UnicodeBuffer()
			.addCodepoints(codepoints, 4)
			.setClusterLevel(level);
		shapeInto(nominal, input, result);
		expect(result.glyphIds()).toEqual([0x1084, 0x1075, 0x1085, 0x1076]);
		expect(result.clusters()).toEqual([
			level === ClusterLevel.Characters ? 5 : 4,
			4,
			level === ClusterLevel.MonotoneGraphemes ? 4 : 6,
			7,
		]);
		expect(result.infos).toEqual(shape(nominal, input).infos);
		expect(input.clusters).toEqual([4, 5, 6, 7]);
		expect(input.codepoints).toEqual(codepoints);

		const following = new UnicodeBuffer()
			.addCodepoints([0x1084, 0x1075])
			.setClusterLevel(level);
		shapeInto(nominal, following, result);
		expect(result.glyphIds()).toEqual([0x1084, 0x25cc, 0x1075]);
		following.setFlags(BufferFlags.DoNotInsertDottedCircle);
		shapeInto(nominal, following, result);
		expect(result.glyphIds()).toEqual([0x1084, 0x1075]);

		const rightVowel = new UnicodeBuffer()
			.addCodepoints([0x1075, 0x1083, 0x1076])
			.setClusterLevel(level);
		shapeInto(nominal, rightVowel, result);
		expect(result.glyphIds()).toEqual([0x1075, 0x1083, 0x1076]);
	}
});

test.skipIf(!(await Bun.file(myanmarPath).exists()))(
	"Shan E reordering keeps the following vowel anchored to the base",
	async () => {
		const f = await Font.fromFile(myanmarPath);
		const result = new GlyphBuffer();
		for (const level of [0, 1, 2] as const) {
			const input = new UnicodeBuffer()
				.addCodepoints([0x1075, 0x1084, 0x1085, 0x1076])
				.setClusterLevel(level);
			shapeInto(f, input, result);
			expect(result.serialize()).toBe(
				`[118=${level === 2 ? 1 : 0}+592|103=0+667|119=${level === 0 ? 0 : 2}@-30,0+0|104=3+672]`,
			);
			expect(result.serialize()).toBe(shape(f, input).serialize());

			const invalid = new UnicodeBuffer()
				.addCodepoints([0x1075, 0x1084, 0x103c])
				.setClusterLevel(level);
			shapeInto(f, invalid, result);
			expect(result.serialize()).toBe(
				`[118=${level === 2 ? 1 : 0}+592|103=0+667|47=${level === 0 ? 0 : 2}+229|386=${level === 0 ? 0 : 2}+594]`,
			);
		}
	},
);
