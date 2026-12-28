import { expect, test } from "bun:test";
import {
	FillRule,
	type GlyphPath,
	PixelMode,
	rasterizePath,
} from "../../src/index.ts";

function repeatedStrip(width: number): GlyphPath {
	const strip: GlyphPath["commands"] = [
		{ type: "M", x: 0, y: 0 },
		{ type: "L", x: width, y: 0 },
		{ type: "L", x: width, y: 1 },
		{ type: "L", x: 0, y: 1 },
		{ type: "Z" },
	];
	return { commands: [...strip, ...strip], bounds: null };
}

test("repeat draws apply coverage to the new target and respect fill rule and edits", () => {
	const shape = repeatedStrip(0.5);
	const options = { width: 2, height: 1, scale: 1, flipY: false };
	const first = rasterizePath(shape, options);
	expect(first.buffer).toEqual(Uint8Array.of(128, 0));
	first.buffer.fill(17);
	const rgba = rasterizePath(shape, { ...options, pixelMode: PixelMode.RGBA });
	expect(rgba.buffer[3]).toBe(128);
	expect(first.buffer).toEqual(Uint8Array.of(17, 17));
	const parity = { ...options, fillRule: FillRule.EvenOdd };
	expect(rasterizePath(shape, parity).buffer).toEqual(Uint8Array.of(0, 0));
	expect(rasterizePath(shape, options).buffer).toEqual(Uint8Array.of(128, 0));

	// Both contours share the same point objects. Move each point once.
	for (const point of shape.commands.slice(0, 5)) {
		if (point.type !== "Z") point.x++;
	}
	expect(rasterizePath(shape, options).buffer).toEqual(Uint8Array.of(0, 128));
});

test("a repeated strip crosses the coverage tile and cache limits", () => {
	const width = 4100;
	const shape = repeatedStrip(width - 0.5);
	const options = { width, height: 1, scale: 1, offsetY: 0.625, flipY: false };
	const expected = new Uint8Array(width).fill(96);
	expected[width - 1] = 48;
	for (let i = 0; i < 2; i++) {
		expect(rasterizePath(shape, options).buffer).toEqual(expected);
	}
});

test("a wide row with one overlapping pair still applies the fill rule", () => {
	const commands: GlyphPath["commands"] = [];
	for (let x = 0; x < 40; x += 2) {
		commands.push(
			{ type: "M", x, y: 0 },
			{ type: "L", x: x + 0.5, y: 0 },
			{ type: "L", x: x + 0.5, y: 1 },
			{ type: "L", x, y: 1 },
			{ type: "Z" },
		);
	}
	const path = { commands, bounds: null };
	const options = { width: 40, height: 1, scale: 1, flipY: false };
	const expected = Uint8Array.from({ length: 40 }, (_, i) => (i % 2 ? 0 : 128));
	expect(rasterizePath(path, options).buffer).toEqual(expected);
	commands.push(...commands.slice(-5));
	expect(rasterizePath(path, options).buffer).toEqual(expected);
	expected[38] = 0;
	expect(
		rasterizePath(path, { ...options, fillRule: FillRule.EvenOdd }).buffer,
	).toEqual(expected);
});

test("overflow in a clipped segment cannot discard visible coverage", () => {
	const shape = repeatedStrip(0.5);
	shape.commands.push(
		{ type: "M", x: 1e308, y: 64 },
		{ type: "L", x: -1e308, y: 64 },
		{ type: "Z" },
	);
	const options = { width: 2, height: 1, scale: 1, flipY: false };
	expect(rasterizePath(shape, options).buffer).toEqual(Uint8Array.of(128, 0));
});
