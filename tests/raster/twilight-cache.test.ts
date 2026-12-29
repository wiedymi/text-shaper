import { expect, test } from "bun:test";
import { Font } from "../../src/font/font.ts";
import { rasterizeGlyph } from "../../src/raster/rasterize.ts";

const fixture = await Bun.file(
	new URL("../fixtures/twilight-cache.ttf", import.meta.url),
).arrayBuffer();

function setup() {
	const font = Font.load(fixture);
	return (char: string, size = 16) =>
		rasterizeGlyph(font, font.glyphId(char.codePointAt(0)!)!, size, {
			hinting: true,
			hintTarget: "normal",
		})!;
}

// PREP sets twilight point zero to 1px. A reads it as the right edge of a
// rectangle through a function defined in FPGM. B and D set it to 3px and 5px.
// E wraps A and F wraps B in composites. G shifts twilight by another 2px.
function expectWidth(
	draw: ReturnType<typeof setup>,
	char: string,
	width: number,
	size = 16,
) {
	const { bitmap, bearingX, bearingY } = draw(char, size);
	expect([bitmap.width, bitmap.rows, bearingX, bearingY]).toEqual([
		width,
		size / 2,
		0,
		size / 2,
	]);
	expect(bitmap.buffer.every((value) => value === 255)).toBe(true);
}

test("a cached raster must still read the twilight zone", () => {
	const draw = setup();
	const first = draw("A");
	expect(first.bitmap.width).toBe(1);
	expectWidth(draw, "B", 8);
	expectWidth(draw, "A", 3);
	expectWidth(draw, "D", 8);
	expectWidth(draw, "A", 5);
	expectWidth(draw, "B", 8);
	expectWidth(draw, "A", 3);
	expect(first.bitmap.buffer).toEqual(new Uint8Array(8).fill(255));
});

test("a repeated writer must still update the twilight zone", () => {
	const draw = setup();
	expectWidth(draw, "B", 8);
	expectWidth(draw, "D", 8);
	expectWidth(draw, "B", 8);
	expectWidth(draw, "A", 3);
});

test("composites cannot cache a twilight-dependent component", () => {
	const draw = setup();
	expectWidth(draw, "E", 1);
	expectWidth(draw, "F", 8);
	expectWidth(draw, "E", 3);
	expectWidth(draw, "D", 8);
	expectWidth(draw, "E", 5);
	expectWidth(draw, "F", 8);
	expectWidth(draw, "E", 3);
});

test("SHZ can change twilight without changing a zone pointer", () => {
	const draw = setup();
	expect(draw("G").bitmap.width).toBe(8);
	expect(draw("G").bitmap.width).toBe(8);
	expectWidth(draw, "A", 5);
});

test("a cached draw at another size still changes PREP state", () => {
	const draw = setup();
	expectWidth(draw, "C", 10, 20);
	expectWidth(draw, "B", 8);
	expectWidth(draw, "C", 10, 20);
	expectWidth(draw, "A", 1);
});
