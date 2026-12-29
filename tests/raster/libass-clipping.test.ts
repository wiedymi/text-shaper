import { expect, test } from "bun:test";
import { rasterizePath } from "../../src/raster/rasterize.ts";
import type { GlyphPath } from "../../src/render/path.ts";

function draw(path: GlyphPath, padding = 0) {
	const size = 16 + 2 * padding;
	return rasterizePath(path, {
		width: size,
		height: size,
		scale: 1,
		offsetX: padding,
		offsetY: padding,
		flipY: false,
		rasterizer: "libass",
	}).buffer;
}

for (const reversed of [false, true]) {
	test(`libass clips an origin corner once, reversed = ${reversed}`, () => {
		const corners = [
			[0, 0],
			[8, 0],
			[8, 8],
			[0, 8],
		];
		if (reversed) corners.reverse();
		const path: GlyphPath = {
			bounds: null,
			commands: corners.map(([x, y], i) => ({ type: i ? "L" : "M", x, y })),
		};
		const clipped = draw(path);
		const padded = draw(path, 16);
		expect(clipped[4 * 16 + 4]).toBe(255);
		expect(clipped[12 * 16 + 12]).toBe(0);
		for (let y = 0; y < 16; y++) {
			const start = (y + 16) * 48 + 16;
			expect(clipped.slice(y * 16, (y + 1) * 16)).toEqual(
				padded.slice(start, start + 16),
			);
		}
	});
}

test("libass preserves the area inside a single closed cubic", () => {
	const loop: GlyphPath = {
		commands: [
			{ type: "M", x: 2, y: 2 },
			{ type: "C", x1: 2, y1: 18, x2: 18, y2: 2, x: 2, y: 2 },
			{ type: "Z" },
		],
		bounds: null,
	};
	// Split the curve at t = 0.5 with de Casteljau's algorithm.
	const halves: GlyphPath = {
		commands: [
			{ type: "M", x: 2, y: 2 },
			{ type: "C", x1: 2, y1: 10, x2: 6, y2: 10, x: 8, y: 8 },
			{ type: "C", x1: 10, y1: 6, x2: 10, y2: 2, x: 2, y: 2 },
			{ type: "Z" },
		],
		bounds: null,
	};
	const reference = draw(halves);
	expect(reference[5 * 16 + 5]).toBe(255);
	expect(draw(loop)).toEqual(reference);
});
