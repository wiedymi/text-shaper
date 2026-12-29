import { expect, test } from "bun:test";
import {
	FillRule,
	Font,
	type GlyphPath,
	getPathBounds,
	PathBuilder,
	rasterizePath,
	setFillWasmEnabled,
} from "../../src/index.ts";
import { correctFillCoverage } from "../../src/raster/fill-coverage.ts";
import {
	ensureFillWasmReady,
	fillWasmStatus,
	tryFillCoverageWasm,
} from "../../src/raster/fill-wasm/index.ts";
import { extractEdges } from "../../src/raster/sdf.ts";

async function interLine(file: string, text: string) {
	const font = await Font.loadAsync(await Bun.file(file).arrayBuffer());
	const parts: PathBuilder[] = [];
	let x = 0;
	for (const char of text) {
		const id = font.glyphId(char.codePointAt(0)!);
		const part = PathBuilder.fromGlyph(font, id);
		if (part) parts.push(part.translate(x, 0));
		x += font.advanceWidth(id);
	}
	return { parts, scale: 24 / font.unitsPerEm };
}
const phrase = "The quick brown fox jumps over the lazy dog. ";

test("wide quadratic runs match scalar rasterization on fresh paths", async () => {
	const { parts, scale } = await interLine(
		"tests/fixtures/Inter-Regular.woff2",
		phrase,
	);
	const previous = fillWasmStatus();
	ensureFillWasmReady();
	try {
		setFillWasmEnabled(true);
		const line = PathBuilder.combine(...parts).toPath();
		const outline = extractEdges(line, scale, 1, 20, true);
		if (fillWasmStatus().enabled) {
			expect(tryFillCoverageWasm(outline)).toBe(true);
			const first = extractEdges(parts[0]!.toPath(), scale, 1, 20, true);
			expect(tryFillCoverageWasm([...first, ...outline])).toBe(false);
		}
		for (const fillRule of [FillRule.NonZero, FillRule.EvenOdd]) {
			for (const flipY of [true, false]) {
				const options = {
					scale,
					fillRule,
					flipY,
					offsetX: 0.375,
					offsetY: flipY ? 20 : 5,
					width: 560,
					height: 26,
				};
				// A distinct command array prevents a cached frame from hiding differences.
				setFillWasmEnabled(false);
				const scalar = rasterizePath(
					{ ...line, commands: line.commands.slice() },
					options,
				);
				setFillWasmEnabled(true);
				const fast = rasterizePath(
					{ ...line, commands: line.commands.slice() },
					options,
				);
				expect(fast.buffer).toEqual(scalar.buffer);
			}
		}
	} finally {
		setFillWasmEnabled(!previous.forceDisabled);
	}
});

test("overlapping Inter outlines produce every scalar correction on the first draw", async () => {
	const { parts, scale } = await interLine(
		"docs/public/fonts/Inter-Variable.ttf",
		phrase.repeat(2),
	);
	const line = PathBuilder.combine(...parts).toPath();
	const { minX, minY, maxX, maxY } = getPathBounds(line, scale, true)!;
	const width = maxX - minX + 2,
		height = maxY - minY + 2;
	const offsetX = 1 - minX,
		offsetY = 1 - minY;
	const outline = extractEdges(line, scale, offsetX, offsetY, true);
	const previous = fillWasmStatus();
	ensureFillWasmReady();
	try {
		for (const rule of [FillRule.NonZero, FillRule.EvenOdd]) {
			const expected: number[] = [];
			setFillWasmEnabled(false);
			correctFillCoverage(
				line,
				width,
				height,
				scale,
				-scale,
				offsetX,
				offsetY,
				rule,
				(x, y, c) => expected.push((y * width + x) * 256 + c),
			);
			expect(expected.length).toBe(181);
			setFillWasmEnabled(true);
			if (fillWasmStatus().enabled) {
				const actual: number[] = [];
				expect(tryFillCoverageWasm(outline, actual, width, height, rule)).toBe(
					true,
				);
				expect(actual).toEqual(expected);
			}
		}
	} finally {
		setFillWasmEnabled(!previous.forceDisabled);
	}
});

test("a nearly flat contour cannot change a neighboring pixel by one gray level", () => {
	const y = 2 - 1e-15;
	const commands: GlyphPath["commands"] = [
		{ type: "M", x: 4, y },
		{ type: "L", x: 3, y },
		{ type: "L", x: 0, y: 2 },
		{ type: "L", x: 1, y: 2 },
		{ type: "Q", x1: 4, y1: y, x: 4, y },
		{ type: "Z" },
		{ type: "M", x: 1.328125, y: 2.125 },
		{ type: "L", x: 1.328125, y: 2.314375 },
		{ type: "L", x: 1.746875, y: 2.314375 },
		{ type: "L", x: 1.746875, y: 2.125 },
		{ type: "Z" },
	];
	// Empty moves take the same geometry past the wide-path threshold.
	while (commands.length <= 64) commands.push({ type: "M", x: 0, y: 0 });
	const previous = fillWasmStatus();
	try {
		setFillWasmEnabled(true);
		const bitmap = rasterizePath(
			{ commands, bounds: null },
			{
				width: 24,
				height: 12,
				scale: 1.6,
				flipY: false,
			},
		);
		expect(bitmap.buffer[3 * bitmap.pitch + 2]).toBe(51);
	} finally {
		setFillWasmEnabled(!previous.forceDisabled);
	}
});
