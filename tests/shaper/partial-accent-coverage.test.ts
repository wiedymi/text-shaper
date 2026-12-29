import { fileURLToPath } from "node:url";
import { expect, test } from "bun:test";
import {
	ClusterLevel,
	Font,
	GlyphBuffer,
	shape,
	shapeInto,
	tag,
	UnicodeBuffer,
} from "../../src/index.ts";

const fixture = fileURLToPath(
	new URL("../fixtures/partial-accent-coverage.ttf", import.meta.url),
);
const origin = 2 ** 32 + 19;
const alternates = { features: [{ tag: tag("ss01"), enabled: true }] };

for (const [level, markCluster] of [
	[ClusterLevel.MonotoneGraphemes, 0],
	[ClusterLevel.MonotoneCharacters, 2],
	[ClusterLevel.Characters, 2],
] as const) {
	test(`an indivisible accent does not block neighboring composition at level ${level}`, async () => {
		const font = await Font.fromFile(fixture);
		const input = new UnicodeBuffer()
			.setClusterLevel(level)
			.addStr("e\u0301\u0344X", origin);
		const shaped = shape(font, input, alternates);
		expect(shaped.glyphIds()).toEqual([9, 5, 10]);
		expect(shaped.clusters()).toEqual([
			origin,
			origin + markCluster,
			origin + 3,
		]);
		expect(shaped.positions.map(({ xAdvance }) => xAdvance)).toEqual([
			380, 0, 400,
		]);
		expect(shaped.positions[1]).toEqual({
			xAdvance: 0,
			yAdvance: 0,
			xOffset: -230,
			yOffset: 300,
		});

		const reused = new GlyphBuffer();
		shapeInto(font, input, reused, alternates);
		expect(reused.infos).toEqual(shaped.infos);
		expect(reused.positions).toEqual(shaped.positions);
		expect(input.clusters).toEqual([
			origin,
			origin + 1,
			origin + 2,
			origin + 3,
		]);

		const disabled = shape(font, input);
		expect(disabled.glyphIds()).toEqual([4, 5, 10]);
		expect(disabled.positions[1]!.yOffset).toBe(220);
	});
}

test("a missing accented starter can decompose beside an indivisible mark", async () => {
	const font = await Font.fromFile(fixture);
	const glyphId = font.glyphId.bind(font);
	font.glyphId = (cp) => (cp === 0xe9 ? 0 : glyphId(cp));
	const input = new UnicodeBuffer()
		.setClusterLevel(ClusterLevel.Characters)
		.addStr("é\u0344X", origin);
	const shaped = shape(font, input, alternates);
	expect(shaped.glyphIds()).toEqual([8, 3, 5, 10]);
	expect(shaped.clusters()).toEqual([origin, origin, origin + 1, origin + 2]);
	expect(shaped.positions.map(({ yOffset }) => yOffset)).toEqual([
		0, 220, 260, 0,
	]);
});

test("an indivisible mark of the same class still blocks a following composition", async () => {
	const font = await Font.fromFile(fixture);
	const input = new UnicodeBuffer()
		.setClusterLevel(ClusterLevel.Characters)
		.addStr("e\u0344\u0301X", origin);
	const shaped = shape(font, input, alternates);
	expect(shaped.glyphIds()).toEqual([8, 5, 3, 10]);
	expect(shaped.clusters()).toEqual([
		origin,
		origin + 1,
		origin + 2,
		origin + 3,
	]);
});

test("an unsorted mark at the normalization limit keeps its source index", async () => {
	const font = await Font.fromFile(fixture);
	for (const [acuteCount, glyphIndex, cluster] of [
		[31, 1, origin],
		[32, 32, origin + 33],
	] as const) {
		const text = "e" + "\u0301".repeat(acuteCount) + "\u0323X";
		const input = new UnicodeBuffer()
			.setClusterLevel(ClusterLevel.MonotoneCharacters)
			.addStr(text, origin);
		const shaped = shape(font, input, alternates);
		expect(shaped.infos[glyphIndex]!.glyphId).toBe(6);
		expect(shaped.infos[glyphIndex]!.cluster).toBe(cluster);
		expect(shaped.infos.at(-1)!.cluster).toBe(origin + text.length - 1);
	}
});
