import { expect, test } from "bun:test";
import { ClusterLevel, Font, shape, UnicodeBuffer } from "../../src/index.ts";
import { getJoiningType } from "../../src/shaper/complex/arabic.ts";

// Glyph sequences from hb-shape with the same script and direction.
for (const [family, text, script, direction, ids] of [
	["Syriac", "ܒܒܒ", "syrc", "rtl", [16, 17, 18]],
	["NKo", "ߓߓߓ", "nko ", "rtl", [94, 95, 96]],
	["Mongolian", "ᠠᠠᠠ", "mong", "ltr", [8, 10, 12]],
] as const) {
	const font = await Font.fromFile(
		`tests/fixtures/NotoSans${family}-Regular.ttf`,
	);
	for (const name of [
		script,
		undefined,
		...(script === "nko " ? ["nkoo", "nko"] : []),
	]) {
		test(`${family} selects positional forms with ${name ?? "inferred script"}`, () => {
			const input = new UnicodeBuffer().addStr(text);
			expect(
				shape(font, input, { script: name, direction }).glyphIds(),
			).toEqual([...ids]);
		});
	}
}

test("joining classes include extended letters and transparent marks", () => {
	expect(
		[0x0710, 0x0711, 0x0712, 0x0610, 0x0620, 0x0750, 0x0840, 0x07ca, 0x1820]
			.map(getJoiningType)
			.join(""),
	).toBe("RTDTDDRDD");
});

const syriac = await Font.fromFile("tests/fixtures/NotoSansSyriac-Regular.ttf");
for (const [text, ids] of [
	["ܒܐܒ", [15, 262, 18]],
	["ܕܐ", [10, 27]],
	["ܘܐ", [11, 33]],
	["ܒܐ", [260, 18]],
	["\u0712\u0730\u0712", [16, 141, 18]],
] as const) {
	test(`Syriac contextual forms in ${text}`, () => {
		const input = new UnicodeBuffer().addStr(text);
		const result = shape(syriac, input, { direction: "rtl" });
		expect(result.glyphIds()).toEqual([...ids]);
		if (text === "\u0712\u0730\u0712")
			expect(result.infos.map((g) => g.cluster)).toEqual([2, 0, 0]);
	});
}

test("a long neutral prefix does not hide the run's script", () => {
	const input = new UnicodeBuffer().addStr(" ".repeat(10) + "ܒܒܒ");
	expect(
		shape(syriac, input, { direction: "rtl" }).glyphIds().slice(0, 3),
	).toEqual([16, 17, 18]);
});

for (const [level, indices] of [
	[ClusterLevel.MonotoneGraphemes, [3, 0, 0, 0]],
	[ClusterLevel.MonotoneCharacters, [3, 1, 1, 0]],
	[ClusterLevel.Characters, [3, 1, 2, 0]],
] as const) {
	test(`Syriac orders marks above and below without breaking joining at level ${level}`, () => {
		const input = new UnicodeBuffer()
			.addStr("\u0712\u0730\u0731\u0712")
			.setClusterLevel(level);
		const output = shape(syriac, input, { direction: "rtl" });
		expect(output.glyphIds()).toEqual([16, 141, 142, 18]);
		expect(output.clusters()).toEqual([...indices]);
		expect(input.clusters).toEqual([0, 1, 2, 3]);
	});
}

test("supplementary joining characters keep their Unicode joining types", () => {
	const points = [
		0x10ac0, 0x10acd, 0x10b8b, 0x10b8c, 0x10bad, 0x10d00, 0x10d22,
		0x10ec2, 0x10ec3, 0x10f30, 0x10f74, 0x10fb0, 0x1e900, 0x1e94b,
	];
	expect(points.map(getJoiningType).join("")).toBe("DLDRDLRRDDRDDT");
});

const coptic = await Font.fromFile("tests/fixtures/NotoSansCoptic-Regular.ttf");
for (const cp of [0x10ac0, 0x10b80, 0x10d01, 0x10f30, 0x10f70, 0x10fb0, 0x1e900]) {
	test(`U+${cp.toString(16)} requests final and initial forms in visual order`, () => {
		// Form selection depends on the text, even before a fallback font
		// supplies the missing glyphs.
		const input = new UnicodeBuffer().addCodepoints([cp, cp]);
		const run = shape(coptic, input, { direction: "rtl" });
		expect(run.infos.map((g) => g.mask & 15)).toEqual([2, 8]);
	});
}

for (const [family, codepoints, expected] of [
	["PsalterPahlavi", [0x10b8b, 0x10b8c], [96, 52]],
	["Adlam", [0x1e906, 0x1e935, 0x1e924, 0x1e922, 0x1e92a], [309, 143, 255, 336, 93]],
	["HanifiRohingya", [0x10d01, 0x10d02], [22, 17]],
	["Manichaean", [0x10ac0, 0x10ac0], [63, 65]],
	["Manichaean", [0x10add, 0x10acf], [19, 33]],
] as const) {
	const path = `/System/Library/Fonts/Supplemental/NotoSans${family}-Regular.ttf`;
	test.skipIf(!(await Bun.file(path).exists()))(
		`${family} forms for ${String.fromCodePoint(...codepoints)}`,
		async () => {
			const font = await Font.fromFile(path);
			const input = new UnicodeBuffer().addCodepoints([...codepoints]);
			expect(shape(font, input, { direction: "rtl" }).glyphIds()).toEqual([...expected]);
		},
	);
}

test("NKo orders below and above signs before shaping at each cluster level", async () => {
	const font = await Font.fromFile("tests/fixtures/NotoSansNKo-Regular.ttf");
	const input = new UnicodeBuffer().addCodepoints([0x7ca, 0x7ec, 0x7f2]);
	for (const [level, clusters] of [
		[ClusterLevel.MonotoneGraphemes, [0, 0, 0]],
		[ClusterLevel.MonotoneCharacters, [1, 1, 0]],
		[ClusterLevel.Characters, [1, 2, 0]],
	] as const) {
		const result = shape(font, input.setClusterLevel(level), { direction: "rtl" });
		expect(result.glyphIds()).toEqual([52, 58, 18]);
		expect(result.clusters()).toEqual([...clusters]);
	}
	expect(input.codepoints).toEqual([0x7ca, 0x7ec, 0x7f2]);
});
