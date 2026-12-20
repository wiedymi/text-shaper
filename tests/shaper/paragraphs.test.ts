import { expect, test } from "bun:test";
import { SCRIPTS, FONTS_DIR, TEXTS_DIR } from "../../bench/workloads.ts";
import { Font, UnicodeBuffer, shape, splitGraphemes } from "../../src/index.ts";

test("Indic conjuncts join across virama and ZWJ, but not ZWNJ", () => {
	expect(splitGraphemes("नमस्ते दुनिया")).toEqual([
		"न",
		"म",
		"स्ते",
		" ",
		"दु",
		"नि",
		"या",
	]);
	expect(splitGraphemes("क्\u200dष")).toEqual(["क्\u200dष"]);
	expect(splitGraphemes("क्\u200cष")).toHaveLength(2);
	expect(splitGraphemes("किक")).toHaveLength(2);
});

for (const { name, script, direction, texts, font, textDir } of SCRIPTS) {
	const fontFile = Bun.file(`${FONTS_DIR}/${font}`);
	for (const file of texts.filter((name) => name.startsWith("paragraph_"))) {
		test.skipIf(!fontFile.size)(
			`${name} ${file} matches HarfBuzz glyphs, clusters and positions`,
			async () => {
				const hb = await import("harfbuzzjs").then((m) => m.default);
				const bytes = await fontFile.arrayBuffer();

				const text = (
					await Bun.file(`${TEXTS_DIR}/${textDir}/${file}`).text()
				).trim();
				expect(text.length).toBeGreaterThan(0);
				const blob = hb.createBlob(bytes);
				const face = hb.createFace(blob, 0);
				const reference = hb.createFont(face);
				const input = hb.createBuffer();
				try {
					input.addText(text);
					input.setScript(script);
					input.setDirection(direction);
					hb.shape(reference, input);
					const expected = input.json();
					const result = shape(
						Font.load(bytes),
						new UnicodeBuffer().addStr(text),
						{ script, direction },
					);
					expect(result.length).toBe(expected.length);
					for (const [i, { g, cl, ax, ay, dx, dy }] of expected.entries()) {
						const { glyphId, cluster } = result.infos[i];
						const { xAdvance, yAdvance, xOffset, yOffset } =
							result.positions[i];
						expect(
							[glyphId, cluster, xAdvance, yAdvance, xOffset, yOffset],
							`glyph ${i}`,
						).toEqual([g, cl, ax, ay, dx, dy]);
					}
				} finally {
					input.destroy();
					reference.destroy();
					face.destroy();
					blob.destroy();
				}
			},
		);
	}
}

const deva = Bun.file(`${FONTS_DIR}/NotoSansDevanagari-Regular.ttf`);
test.skipIf(!deva.size)(
	"a final virama stays visible unless ZWJ requests a half form",
	async () => {
		const font = Font.load(await deva.arrayBuffer());
		const glyphs = (text: string) =>
			shape(font, new UnicodeBuffer().addStr(text), {
				script: "deva",
			}).infos.map(({ glyphId, cluster }) => [glyphId, cluster]);
		// hb-shape with the benchmark font. ZWNJ explicitly blocks the half form.
		expect(glyphs("त्")).toEqual([
			[40, 0],
			[81, 0],
		]);
		expect(glyphs("र्")).toEqual([
			[52, 0],
			[81, 0],
		]);
		expect(glyphs("क्\u200cष")).toEqual([
			[25, 0],
			[81, 0],
			[3, 2],
			[59, 3],
		]);
		expect(glyphs("क्\u200dष")).toEqual([
			[183, 0],
			[3, 0],
			[59, 3],
		]);
		expect(glyphs("र्\u200dक")).toEqual([
			[209, 0],
			[3, 0],
			[25, 3],
		]);
	},
);
