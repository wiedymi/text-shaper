import { expect, test } from "bun:test";
import {
	applyAvarMapping,
	Face,
	Font,
	shape,
	tag,
	Tags,
	UnicodeBuffer,
} from "../../src/index.ts";

const bytes = await Bun.file(
	new URL("./fixtures/avar-threshold.ttf", import.meta.url),
).arrayBuffer();

for (const eager of [false, true]) {
	test(`avar preserves the 16.16 half-step at a GSUB boundary (${eager ? "eager" : "lazy"})`, () => {
		const font = Font.load(bytes, {
			eagerTables: eager ? [Tags.fvar, Tags.avar, Tags.GSUB] : [],
		});
		const face = new Face(font);
		const input = new UnicodeBuffer().addStr("A");
		// At design tick 62479, the avar segment maps to 60217.4977…
		// in 16.16 units. Round to 60217 before converting to F2DOT14.
		// The inclusive rvrn threshold is 15054 in F2DOT14 units.
		const controls = [
			[62480, 15055, 1, 600],
			[62478, 15054, 2, 700],
			[64092, 15804, 1, 600],
			[0, 0, 2, 700],
		] as const;
		for (const [tick, coord, glyph, advance] of controls) {
			face.setVariations({ TEST: tick / 65536 });
			expect(face.normalizedCoords).toEqual([coord / 16384]);
			const result = shape(face, input);
			expect([result.infos[0]?.glyphId, result.positions[0]?.xAdvance]).toEqual([
				glyph,
				advance,
			]);
		}
		const value = 62479 / 65536;
		face.setVariations([{ tag: tag("TEST"), value }]);
		for (const instance of [face, new Face(font, { TEST: value })]) {
			const result = shape(instance, input);
			expect([
				instance.normalizedCoords[0],
				result.infos[0]?.glyphId,
				result.positions[0]?.xAdvance,
			]).toEqual([15054 / 16384, 2, 700]);
		}
	});
}

test("avar rounds exact 16.16 half steps on both sides of zero", () => {
	const face = new Face(Font.load(bytes));
	// The selected segments interpolate to +7173.5 and -23546.5 in
	// 16.16 units. Dividing the input span first can lose the exact tie.
	for (const [tick, coord] of [
		[21283, 1794],
		[-19905, -5886],
	] as const) {
		face.setVariations({ TEST: tick / 65536 });
		expect(face.normalizedCoords).toEqual([coord / 16384]);
	}
});

test("public avar mapping preserves a tiny coordinate in an identity segment", () => {
	const map = {
		axisValueMaps: [-1, 0, 1 / 16384, 1].map((coord) => ({
			fromCoordinate: coord,
			toCoordinate: coord,
		})),
	};
	expect(applyAvarMapping(map, Number.MIN_VALUE)).toBe(Number.MIN_VALUE);
});
