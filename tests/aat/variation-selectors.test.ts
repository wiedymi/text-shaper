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

const font = await Font.fromFile("tests/fixtures/aat-variation-selectors.ttf");
const origin = 2 ** 32 + 9;
const directions = [Direction.LTR, Direction.RTL, Direction.TTB, Direction.BTT];
const levels = [
	ClusterLevel.MonotoneGraphemes,
	ClusterLevel.MonotoneCharacters,
	ClusterLevel.Characters,
];
const flags = [
	BufferFlags.PreserveDefaultIgnorables,
	BufferFlags.Default,
	BufferFlags.RemoveDefaultIgnorables,
];

for (const [selector, replacement, width] of [
	["\ufe0f", 5, 125],
	["\u{e0100}", 8, 145],
] as const) {
	test(`AAT retains the visible replacement of ${selector.codePointAt(0)!.toString(16)} before positioning`, () => {
		const output = new GlyphBuffer();
		const input = new UnicodeBuffer().addStr(
			`A${selector}B${selector}`,
			origin,
		);
		for (const direction of directions)
			for (const level of levels)
				for (const flag of flags) {
					input.setDirection(direction).setClusterLevel(level).setFlags(flag);
					const vertical =
						direction === Direction.TTB || direction === Direction.BTT;
					const source =
						level === ClusterLevel.MonotoneGraphemes ||
						(direction === Direction.BTT &&
							level === ClusterLevel.MonotoneCharacters)
							? origin
							: origin + 1;
					const a = { id: 2, source: origin, width: 330 };
					const variant = { id: 6, source: origin + 2, width: 510 };
					const visible = { id: replacement, source, width };
					const expected =
						direction === Direction.BTT
							? [variant, a, visible]
							: direction === Direction.RTL
								? [variant, visible, a]
								: [a, visible, variant];
					const fresh = shape(font, input);
					shapeInto(font, input, output);
					expect(output.glyphIds()).toEqual(expected.map(({ id }) => id));
					expect(output.clusters()).toEqual(
						expected.map(({ source }) => source),
					);
					expect(output.positions).toEqual(
						expected.map(({ width }) => ({
							xAdvance: vertical ? 0 : width,
							yAdvance: vertical ? -1000 : 0,
							xOffset: vertical ? -Math.trunc(width / 2) : 0,
							yOffset: vertical ? -750 : 0,
						})),
					);
					expect(output.infos).toEqual(fresh.infos);
					expect(output.positions).toEqual(fresh.positions);
				}
		expect(input.clusters).toEqual([
			origin,
			origin + 1,
			origin + 2,
			origin + 3,
		]);
	});
}

test("AAT still drops nominal non-leading selectors and retains the visible word joiner", () => {
	for (const flag of flags) {
		const input = new UnicodeBuffer()
			.addStr("A\ufe0eB\u2060B", origin)
			.setClusterLevel(ClusterLevel.Characters)
			.setFlags(flag);
		const result = shape(font, input);
		expect(result.glyphIds()).toEqual([2, 3, 5, 3]);
		expect(result.clusters()).toEqual([
			origin,
			origin + 2,
			origin + 3,
			origin + 4,
		]);
		expect(result.positions.map(({ xAdvance }) => xAdvance)).toEqual([
			330, 470, 125, 470,
		]);
	}
});

const rearranging = await Font.fromFile(
	"tests/fixtures/aat-selector-rearrangement.ttf",
);

for (const leading of [true, false]) {
	test(`AAT selector cleanup follows source membership for the ${leading ? "leading" : "trailing"} selector`, () => {
		const output = new GlyphBuffer();
		for (const [direction, first, second] of [
			[Direction.LTR, "A", "B"],
			[Direction.RTL, "א", "ב"],
			[Direction.TTB, "一", "丁"],
			[Direction.BTT, "一", "丁"],
		] as const) {
			const bottomUp = direction === Direction.BTT;
			const vertical = bottomUp || direction === Direction.TTB;
			const text = leading
				? `\ufe0e\ufe0f${first}${second}\u{e0100}`
				: `\ufe0e${first}\ufe0f${second}\u{e0100}`;
			const input = new UnicodeBuffer()
				.addStr(text, origin)
				.setDirection(direction);
			for (const level of levels)
				for (const flag of flags) {
					input.setClusterLevel(level).setFlags(flag);
					const separate = level === ClusterLevel.Characters;
					const preserve = flag === BufferFlags.PreserveDefaultIgnorables;
					const remove = flag === BufferFlags.RemoveDefaultIgnorables;
					// morx swaps the first selector with A. In BTT, A already
					// precedes the leading grapheme, so the rule has no match.
					const baseCluster =
						separate || (bottomUp && !remove)
							? origin + (leading ? 2 : 1)
							: origin;
					const a = { id: 2, cluster: baseCluster, width: 330 };
					const b = { id: 6, cluster: origin + 3, width: 510 };
					const firstSelector = {
						id: preserve ? 7 : 1,
						cluster: origin,
						width: 0,
					};
					const secondSelector = {
						id: preserve ? 4 : 1,
						cluster: origin + Number(separate),
						width: 0,
					};
					const selectors = remove
						? []
						: leading && bottomUp
							? [firstSelector, secondSelector]
							: leading
								? [secondSelector, firstSelector]
								: [firstSelector];
					let expected = bottomUp ? [b, a, ...selectors] : [a, ...selectors, b];
					if (direction === Direction.RTL) expected = expected.toReversed();
					const fresh = shape(rearranging, input);
					shapeInto(rearranging, input, output);
					expect(output.glyphIds()).toEqual(expected.map(({ id }) => id));
					expect(output.clusters()).toEqual(
						expected.map(({ cluster }) => cluster),
					);
					expect(output.positions).toEqual(
						expected.map(({ width }) => ({
							xAdvance: vertical ? 0 : width,
							yAdvance: vertical && (width || preserve) ? -1000 : 0,
							xOffset:
								vertical && (width || preserve) ? -Math.trunc(width / 2) : 0,
							yOffset: vertical ? (width ? -750 : preserve ? -500 : 0) : 0,
						})),
					);
					expect(fresh.infos).toEqual(output.infos);
					expect(fresh.positions).toEqual(output.positions);
				}
			expect(input.clusters).toEqual([
				origin,
				origin + 1,
				origin + 2,
				origin + 3,
				origin + 4,
			]);
		}
	});
}
