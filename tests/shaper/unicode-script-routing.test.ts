import { expect, test } from "bun:test";
import {
	ClusterLevel,
	detectDirection,
	Direction,
	feature,
	Font,
	getScript,
	getScriptDirection,
	getScriptRuns,
	getScriptTag,
	GlyphBuffer,
	type Script,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";

const scripts = [
	["Gara", 0x10d50, "rtl"],
	["Gukh", 0x16100, "ltr"],
	["Krai", 0x16d43, "ltr"],
	["Onao", 0x1e5d0, "ltr"],
	["Sunu", 0x11bc0, "ltr"],
	["Todr", 0x105c0, "ltr"],
	["Tutg", 0x11380, "ltr"],
	["Sidt", 0x10940, "rtl"],
	["Tayo", 0x1e6c0, "ltr"],
	["Tols", 0x11db0, "ltr"],
	["Berf", 0x16ea0, "ltr"],
] as const;

const font = await Font.fromFile("tests/fixtures/unicode-script-routing.ttf");
const reused = new GlyphBuffer();
const origin = 2 ** 32 + 17;

for (const [i, [iso, first, direction]] of scripts.entries()) {
	const text = String.fromCodePoint(first, first + 1);
	const rtl = direction === "rtl";
	const bufferDirection = rtl ? Direction.RTL : Direction.LTR;
	const tag = iso.toLowerCase();

	test(`${iso} keeps its Unicode script in mixed text`, () => {
		expect(getScript(first)).toBe(iso as Script);
		expect(getScriptRuns(`α${text}ב`)[1]).toEqual({
			script: iso as Script,
			start: 1,
			end: 3,
			text,
		});
		expect(getScript(0xe000)).toBe("Zzzz" as Script);
	});

	test(`${iso} uses its registered OpenType tag`, () => {
		expect(getScriptTag(iso as Script)).toBe(tag);
	});

	test(`${iso} uses the direction of its letters`, () => {
		expect(detectDirection(text)).toBe(bufferDirection);
		expect(getScriptDirection(iso as Script)).toBe(direction);
	});

	test(`${iso} selects its font lookup during automatic script detection`, () => {
		const nominal = 3 * i + 1;
		const second = nominal + 1;
		const substituted = nominal + 2;
		const expected = rtl ? [second, substituted] : [substituted, second];
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			const input = new UnicodeBuffer()
				.addStr(text, origin)
				.setDirection(bufferDirection)
				.setClusterLevel(level);
			const explicit = shape(font, input, { script: tag });
			expect(explicit.glyphIds()).toEqual(expected);
			const inferred = shape(font, input);
			expect(inferred.glyphIds()).toEqual(expected);
			expect(inferred.clusters()).toEqual(
				rtl ? [origin + 1, origin] : [origin, origin + 1],
			);
			shapeInto(font, input, reused, { script: iso });
			expect(reused.infos).toEqual(inferred.infos);
			expect(reused.positions).toEqual(inferred.positions);
			expect(reused.positions.map((p) => p.xAdvance)).toEqual(
				expected.map((id) => 300 + id),
			);
			shapeInto(font, input, reused, { features: [feature("ccmp", false)] });
			expect(reused.glyphIds()).toEqual(rtl ? [second, nominal] : [nominal, second]);
			expect(input.codepoints).toEqual([first, first + 1]);
			expect(input.clusters).toEqual([origin, origin + 1]);
		}
	});
}
