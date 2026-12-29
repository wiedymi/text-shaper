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

const nominal = {
	glyphId: (codepoint: number) => codepoint,
	advanceWidth: () => 100,
} as unknown as Font;
const circle = 0x25cc;
const digit = 0xa9d0;
const letter = 0xa98f;
const origin = 0x100000005;

test("a Javanese left vowel starts a new syllable after a later sign", () => {
	const output = new GlyphBuffer();
	for (const level of [0, 1, 2] as const) {
		for (const base of [digit, letter]) {
			for (const vowel of [0xa9ba, 0xa9bb]) {
				for (const mark of [
					0xa980, 0xa981, 0xa982, 0xa983, 0xa9b4, 0xa9b5, 0xa9b6, 0xa9b7,
					0xa9b8, 0xa9b9, 0xa9bc,
				]) {
					const points = [base, mark, vowel, letter];
					const input = new UnicodeBuffer()
						.addCodepoints(points, origin)
						.setClusterLevel(level);
					shapeInto(nominal, input, output);

					const markCluster =
						level === ClusterLevel.MonotoneGraphemes ? origin : origin + 1;
					const vowelCluster =
						level === ClusterLevel.MonotoneGraphemes ? origin : origin + 2;
					expect(output.glyphIds()).toEqual([
						base,
						mark,
						vowel,
						circle,
						letter,
					]);
					expect(output.clusters()).toEqual([
						origin,
						markCluster,
						vowelCluster,
						vowelCluster,
						origin + 3,
					]);
					const fresh = shape(nominal, input);
					expect(output.infos).toEqual(fresh.infos);
					expect(output.positions).toEqual(fresh.positions);
					expect(input.codepoints).toEqual(points);
					expect(input.clusters).toEqual([
						origin,
						origin + 1,
						origin + 2,
						origin + 3,
					]);

					input.setFlags(BufferFlags.DoNotInsertDottedCircle);
					shapeInto(nominal, input, output);
					expect(output.glyphIds()).toEqual(points);
					expect(output.clusters()).toEqual([
						origin,
						markCluster,
						vowelCluster,
						origin + 3,
					]);

					const ordered = new UnicodeBuffer()
						.addCodepoints([base, vowel, mark, letter], origin)
						.setClusterLevel(level);
					shapeInto(nominal, ordered, output);
					expect(output.glyphIds()).toEqual([vowel, base, mark, letter]);
					expect(output.clusters()).toEqual([
						level === ClusterLevel.Characters ? origin + 1 : origin,
						origin,
						level === ClusterLevel.MonotoneGraphemes ? origin : origin + 2,
						origin + 3,
					]);
				}
			}
		}
	}
});

const facePath =
	"/System/Library/Fonts/Supplemental/NotoSansJavanese-Regular.otf";
test.skipIf(!(await Bun.file(facePath).exists()))(
	"Noto Sans Javanese keeps the left vowel and its dotted circle after the digit",
	async () => {
		const font = await Font.fromFile(facePath);
		for (const level of [0, 1, 2] as const) {
			const input = new UnicodeBuffer()
				.addCodepoints([digit, 0xa980, 0xa9ba, letter], 17)
				.setClusterLevel(level);
			const graphemes = level === ClusterLevel.MonotoneGraphemes;
			expect(shape(font, input).serialize()).toBe(
				`[127=17+605|9=${graphemes ? 17 : 18}+0|92=${graphemes ? 17 : 19}+677|8=${graphemes ? 17 : 19}+594|24=20+1221]`,
			);
		}
	},
);
