import { expect, test } from "bun:test";
import { Font } from "../../src/font/font.ts";
import { median, renderMsdf } from "../../src/raster/msdf.ts";
import { renderSdf } from "../../src/raster/sdf.ts";
import { getGlyphPath, type GlyphPath } from "../../src/render/path.ts";

for (const curve of [
	{ type: "Q", x1: 48, y1: 96, x: 96, y: 0 },
	{ type: "C", x1: 32, y1: 64, x2: 64, y2: 64, x: 96, y: 0 },
] as const) {
	test(`MSDF follows a ${curve.type} arch between its control points`, () => {
		// Both commands describe the same parabola y = x(96-x)/48.
		const path: GlyphPath = {
			commands: [{ type: "M", x: 0, y: 0 }, curve, { type: "Z" }],
			bounds: null,
		};
		const { buffer, pitch } = renderMsdf(path, {
			width: 96,
			height: 52,
			scale: 1,
			spread: 4,
		});
		let wrongSide = 0;
		for (let y = 0; y < 52; y++) {
			for (let x = 0; x < 96; x++) {
				const i = y * pitch + x * 3;
				const value = median(buffer[i], buffer[i + 1], buffer[i + 2]);
				const px = x + 0.5;
				const inside = y + 0.5 < (px * (96 - px)) / 48;
				if (value !== 128 && value > 128 !== inside) wrongSide++;
			}
		}
		expect(wrongSide).toBe(0);
	});
}

test("an Adobe O has the same filled side in single and multi-channel distance fields", async () => {
	const font = await Font.fromFile("tests/fixtures/AdobeVFPrototype.otf");
	const path = getGlyphPath(font, font.glyphId(79))!;
	const options = {
		width: 80,
		height: 80,
		spread: 4,
		scale: 64 / font.unitsPerEm,
		offsetX: 5,
		offsetY: 56,
		flipY: true,
	};
	const i = 30 * options.width + 46;
	const value = renderSdf(path, options).buffer[i];
	const rgb = renderMsdf(path, options).buffer;
	const decoded = median(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
	expect(value).toBeGreaterThan(128);
	expect(decoded).toBeGreaterThan(128);
	expect(Math.abs(value - decoded)).toBeLessThanOrEqual(1);
});
