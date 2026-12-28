import { fileURLToPath } from "node:url";
import { expect, test } from "bun:test";
import {
	BufferFlags,
	ClusterLevel,
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	tag,
	UnicodeBuffer,
} from "../../src/index.ts";

const open = (file: string) =>
	Font.fromFile(fileURLToPath(new URL(`../fixtures/${file}`, import.meta.url)));

test("reverse chaining matches across a zero-width non-joiner in Noto Sans Coptic", async () => {
	const font = await open("NotoSansCoptic-Regular.ttf");
	const text = new UnicodeBuffer().addStr("ⲁ\u0305ⲁ\u0305\u200cϢ\u0305");
	expect(shape(font, text, { script: "copt" }).glyphIds()).toEqual([
		34, 199, 34, 199, 3, 18, 198,
	]);
});

for (const [text, expected] of [
	["A\u200cAA", [2, 12, 4, 2]],
	["AA\u200cA", [2, 4, 12, 2]],
] as const) {
	test(`reverse chaining can skip a non-joiner at source index ${text.indexOf("\u200c")}`, async () => {
		const font = await open("reverse-chaining-joiners.ttf");
		const options = {
			features: ["ss01", "mark", "rlig"].map((name) => ({
				tag: tag(name),
				enabled: name === "ss01",
			})),
		};
		const origin = 2 ** 32 + 23;
		const input = new UnicodeBuffer()
			.setClusterLevel(ClusterLevel.Characters)
			.setFlags(BufferFlags.PreserveDefaultIgnorables)
			.addStr(text, origin);
		const shaped = shape(font, input, options);
		expect(shaped.glyphIds()).toEqual([...expected]);
		expect(shaped.infos.map((info) => info.cluster)).toEqual([
			origin,
			origin + 1,
			origin + 2,
			origin + 3,
		]);
		expect(shaped.positions.map((position) => position.xAdvance)).toEqual(
			expected.map((id) => (id === 12 ? 0 : 260 + id * 20)),
		);
		const reused = new GlyphBuffer();
		shapeInto(font, input, reused, options);
		expect(reused.serialize()).toBe(shaped.serialize());
	});
}

test("reverse chaining honors explicit coverage and manual joiner features", async () => {
	const font = await open("reverse-chaining-joiners.ttf");
	const glyphIds = (text: string, enabled: string[]) =>
		shape(
			font,
			new UnicodeBuffer()
				.setFlags(BufferFlags.PreserveDefaultIgnorables)
				.addStr(text),
			{
				features: ["ss05", "mark", "rlig"].map((name) => ({
					tag: tag(name),
					enabled: enabled.includes(name),
				})),
			},
		).glyphIds();
	expect(glyphIds("X\u200cAY", ["ss05"])).toEqual([6, 12, 4, 7]);
	expect(glyphIds("X\u200cY", ["ss05"])).toEqual([6, 5, 7]);
	expect(glyphIds("X\u200cAY", ["rlig"])).toEqual([6, 12, 4, 7]);
	expect(glyphIds("X\u200cAY", ["mark"])).toEqual([6, 12, 2, 7]);
	expect(glyphIds("X\u200cAY", ["mark", "rlig"])).toEqual([6, 12, 2, 7]);
	expect(glyphIds("X\u200dAY", ["mark", "rlig"])).toEqual([6, 11, 4, 7]);
});
