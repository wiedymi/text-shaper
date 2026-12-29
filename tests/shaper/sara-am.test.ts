import { expect, test } from "bun:test";
import {
	ClusterLevel,
	Direction,
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	UnicodeBuffer,
} from "../../src/index.ts";

// Keep the pre-GSUB order visible, independent of which system fonts exist.
const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
for (const [script, base, above, tone, am] of [
	["thai", 0xe19, 0xe34, 0xe49, 0xe33],
	["lao ", 0xe99, 0xeb4, 0xec9, 0xeb3],
] as const) {
	const sign = am + 0x1a;
	const aa = am - 1;
	test(`${script.trim()} moves the split sign across above-base marks`, () => {
		const input = new UnicodeBuffer()
			.addCodepoints([base, above, tone, am], 7)
			.setClusterLevel(ClusterLevel.Characters);
		const output = shape(font, input);
		expect(output.infos.map((g) => g.codepoint)).toEqual([
			base,
			sign,
			above,
			tone,
			aa,
		]);
		expect(output.clusters()).toEqual([7, 10, 8, 9, 10]);
		expect(input.codepoints).toEqual([base, above, tone, am]);
	});

	test(`${script.trim()} split vowels preserve monotone clusters in reused runs`, () => {
		const input = new UnicodeBuffer()
			.addCodepoints([base, tone, am, base, am], 4)
			.setScript(script)
			.setClusterLevel(ClusterLevel.MonotoneCharacters);
		const output = new GlyphBuffer();
		shapeInto(font, input, output);
		expect(output.clusters()).toEqual([4, 5, 5, 5, 7, 8, 8]);
		input.setClusterLevel(ClusterLevel.MonotoneGraphemes);
		shapeInto(font, input, output);
		expect(output.clusters()).toEqual([4, 4, 4, 4, 7, 7, 7]);
	});

	test(`${script.trim()} keeps explicitly encoded signs and spacing vowels distinct`, () => {
		const input = new UnicodeBuffer().addCodepoints([
			base,
			tone,
			sign,
			aa,
			base,
			am,
		]);
		const output = shape(font, input);
		expect(output.infos.map((g) => g.codepoint)).toEqual([
			base,
			tone,
			sign,
			aa,
			base,
			sign,
			aa,
		]);
		expect(output.clusters()).toEqual([0, 0, 0, 3, 4, 4, 4]);
	});

	test(`${script.trim()} BTT keeps the original SARA AM together and reorders its sign before reversal`, () => {
		const output = new GlyphBuffer();
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			const input = new UnicodeBuffer()
				.addCodepoints([base, tone, am, base], 4)
				.setDirection(Direction.BTT)
				.setClusterLevel(level);
			shapeInto(font, input, output);
			expect(output.infos.map((g) => g.codepoint)).toEqual([
				base,
				base,
				sign,
				tone,
				aa,
			]);
			expect(output.clusters()).toEqual(
				level === ClusterLevel.Characters ? [7, 4, 6, 5, 6] : [7, 4, 4, 4, 4],
			);
			expect(output.infos).toEqual(shape(font, input).infos);
			expect(input.clusters).toEqual([4, 5, 6, 7]);
		}
		const typed = new UnicodeBuffer()
			.addCodepoints([base, tone, sign, aa])
			.setDirection(Direction.BTT);
		expect(shape(font, typed).infos.map((g) => g.codepoint)).toEqual([
			aa,
			base,
			tone,
			sign,
		]);
	});
}

test("a short Lao tag uses the padded tag's shaping rules", () => {
	const origin = 2 ** 32 + 7;
	const points = [0xe99, 0xec9, 0xeb3, 0xe99];
	const input = new UnicodeBuffer().addCodepoints(points, origin);
	const output = new GlyphBuffer();
	for (const direction of [Direction.LTR, Direction.RTL, Direction.TTB, Direction.BTT]) {
		for (const level of [
			ClusterLevel.MonotoneGraphemes,
			ClusterLevel.MonotoneCharacters,
			ClusterLevel.Characters,
		]) {
			input.setDirection(direction).setClusterLevel(level);
			const expected = shape(font, input, { script: "lao " });
			expect(expected.length).toBe(5);
			for (const script of ["Zyyy", "Laoo", "lao"]) {
				const direct = shape(font, input, { script });
				expect(direct.script).toBe(script);
				expect(direct.infos).toEqual(expected.infos);
				expect(direct.positions).toEqual(expected.positions);

				shapeInto(font, input.setScript(script), output);
				expect(output.script).toBe(script);
				expect(output.infos).toEqual(expected.infos);
				expect(output.positions).toEqual(expected.positions);
			}
		}
	}
	expect(input.codepoints).toEqual(points);
	expect(input.clusters).toEqual(points.map((_, i) => origin + i));
});
