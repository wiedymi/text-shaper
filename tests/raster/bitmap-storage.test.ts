import { expect, test } from "bun:test";
import type { Matrix3x3 } from "../../src/render/outline-transform.ts";
import {
	LcdMode,
	lcdToRGBA,
	rasterizeLcd,
} from "../../src/raster/lcd-filter.ts";
import { Font } from "../../src/font/font.ts";
import {
	atlasToAlpha,
	atlasToRGBA,
	buildAtlas,
} from "../../src/raster/atlas.ts";
import {
	addBitmaps,
	blendBitmap,
	compositeBitmaps,
	convertBitmap,
	copyBitmap,
	emboldenBitmap,
	expandToFit,
	fixOutline,
	maxBitmaps,
	mulBitmaps,
	padBitmap,
	resizeBitmap,
	resizeBitmapBilinear,
	shiftBitmap,
	subBitmaps,
	transformBitmap3D,
} from "../../src/raster/bitmap-utils.ts";
import { boxBlur, gaussianBlur } from "../../src/raster/blur.ts";
import { buildMsdfAtlas, msdfAtlasToRGB } from "../../src/raster/msdf.ts";
import { bitmapToGray, rasterizeGlyph } from "../../src/raster/rasterize.ts";
import {
	createBitmap,
	createBottomUpBitmap,
	PixelMode,
} from "../../src/raster/types.ts";

const modes = [
	PixelMode.Gray,
	PixelMode.Mono,
	PixelMode.LCD,
	PixelMode.LCD_V,
	PixelMode.RGBA,
];

test("grayscale exports stop at the last pixel of a larger buffer", () => {
	const bitmap = createBitmap(2, 1);
	bitmap.buffer = Uint8Array.of(91, 42, 73, 16);
	const expected = Uint8Array.of(91, 42);
	expect(bitmapToGray(bitmap)).toEqual(expected);
	expect(atlasToAlpha({ bitmap, glyphs: new Map(), fontSize: 9 })).toEqual(
		expected,
	);
});

test("an MSDF upload contains only the RGB triples in the atlas", () => {
	const bitmap = createBitmap(1, 1, PixelMode.LCD);
	bitmap.buffer = Uint8Array.of(10, 20, 30, 40, 50, 60);
	const atlas = { bitmap, glyphs: new Map(), fontSize: 9 };
	expect(msdfAtlasToRGB(atlas)).toEqual(Uint8Array.of(10, 20, 30));
});

test.each([
	["Gray", buildAtlas, 25, 20],
	["MSDF", buildMsdfAtlas, 24, 26],
] as const)(
	"%s atlas respects fractional maximum dimensions",
	async (_mode, build, fontSize, cap) => {
		const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
		const ids = [font.glyphId(65)];
		const options = { fontSize, padding: 0 };
		const atlas = build(font, ids, {
			...options,
			maxWidth: cap + 0.5,
			maxHeight: cap + 0.5,
		});
		expect(atlas.glyphs.has(ids[0])).toBe(true);
		expect([atlas.bitmap.width, atlas.bitmap.rows]).toEqual([cap, cap]);
		expect(atlas).toEqual(
			build(font, ids, { ...options, maxWidth: cap, maxHeight: cap }),
		);
	},
);

for (const mode of modes) {
	test(`atlas matches directly rendered glyphs in ${PixelMode[mode]}`, async () => {
		const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
		const ids = [font.glyphId(65), font.glyphId(66)];
		const atlas = buildAtlas(font, ids, { fontSize: 18, pixelMode: mode });
		const alpha = bitmapToGray(atlas.bitmap);
		const expected = new Uint8Array(alpha.length);
		for (const id of ids) {
			const { atlasX, atlasY, width, height } = atlas.glyphs.get(id)!;
			const glyph = rasterizeGlyph(font, id, 18, { pixelMode: mode })!;
			const gray = bitmapToGray(glyph.bitmap);
			expect(gray.some(Boolean)).toBe(true);
			for (let y = 0; y < height; y++) {
				expected.set(
					gray.subarray(y * width, (y + 1) * width),
					(atlasY + y) * atlas.bitmap.width + atlasX,
				);
			}
		}
		expect(alpha).toEqual(expected);
		expect(atlasToAlpha(atlas)).toEqual(expected);
		expect(atlasToRGBA(atlas).filter((_, i) => i % 4 === 3)).toEqual(expected);
	});

	test(`padding and expanding preserve ${PixelMode[mode]} pixels at unaligned offsets`, () => {
		const source = createBitmap(9, 1, mode);
		source.buffer.fill(255);
		const expected = new Uint8Array(12 * 2);
		expected.fill(255, 14, 23);
		expect(bitmapToGray(padBitmap(source, 2, 1, 1, 0))).toEqual(expected);
		const bigger = createBitmap(12, 2, mode);
		expect(bitmapToGray(expandToFit(source, bigger, -2, -1).expanded)).toEqual(
			expected,
		);
	});

	test(`bottom-up ${PixelMode[mode]} rows survive resampling and dilation`, () => {
		const src = createBottomUpBitmap(2, 2, mode);
		src.buffer.fill(255, 0, -src.pitch);
		const expected = Uint8Array.of(0, 0, 255, 255);
		expect(bitmapToGray(resizeBitmap(src, 2, 2))).toEqual(expected);
		expect(bitmapToGray(resizeBitmapBilinear(src, 2, 2))).toEqual(expected);
		expect(bitmapToGray(shiftBitmap(src, 0, 0))).toEqual(expected);
		expect(bitmapToGray(emboldenBitmap(src, 1, 0))).toEqual(expected);
	});
}

test("RGBA transforms preserve color channels", () => {
	const rgba = createBitmap(1, 1, PixelMode.RGBA);
	rgba.buffer.set([1, 2, 3, 4]);
	for (const transform of [resizeBitmap, resizeBitmapBilinear]) {
		expect(transform(rgba, 2, 1).buffer).toEqual(
			Uint8Array.of(1, 2, 3, 4, 1, 2, 3, 4),
		);
	}
	expect(shiftBitmap(rgba, 0, 0).buffer).toEqual(rgba.buffer);
});

for (const resize of [resizeBitmap, resizeBitmapBilinear]) {
	test(`${resize.name} ignores storage without source pixels`, () => {
		for (const pixelMode of modes) {
			for (const [width, height] of [
				[0, 2],
				[2, 0],
			]) {
				const source = {
					...createBitmap(width, height, pixelMode),
					pitch: 8,
					buffer: new Uint8Array(16).fill(255),
				};
				expect(resize(source, 3, 3)).toEqual(createBitmap(3, 3, pixelMode));
			}
		}
	});
}

test("vertical LCD conversion preserves monochrome coverage in both directions", () => {
	const mono = createBitmap(2, 1, PixelMode.Mono);
	mono.buffer[0] = 0x80;
	const lcd = convertBitmap(mono, PixelMode.LCD_V);
	expect(lcd.buffer).toEqual(Uint8Array.of(255, 255, 255, 0, 0, 0));
	expect(convertBitmap(lcd, PixelMode.Gray).buffer).toEqual(
		Uint8Array.of(255, 0),
	);
});

test("bottom-up compositing uses the logical source and target rows", () => {
	const bottom = createBottomUpBitmap(1, 2);
	bottom.buffer.set([200, 40]);
	const top = createBitmap(1, 2);
	top.buffer.set([40, 200]);
	for (const op of [
		addBitmaps,
		subBitmaps,
		maxBitmaps,
		mulBitmaps,
		compositeBitmaps,
		blendBitmap,
		fixOutline,
	]) {
		const a = copyBitmap(bottom);
		const b = copyBitmap(top);
		op(a, top, 0, 0, 1);
		op(b, top, 0, 0, 1);
		expect(bitmapToGray(a)).toEqual(b.buffer);
		const c = copyBitmap(top);
		op(c, bottom, 0, 0, 1);
		expect(c.buffer).toEqual(b.buffer);
	}
	expect(convertBitmap(bottom, PixelMode.Mono).buffer).toEqual(
		Uint8Array.of(0, 128),
	);
});

for (const op of [
	addBitmaps,
	subBitmaps,
	maxBitmaps,
	mulBitmaps,
	compositeBitmaps,
	blendBitmap,
	fixOutline,
]) {
	test(`${op.name} reads original coverage when a shifted bitmap overlaps itself`, () => {
		const mask = createBitmap(4, 1);
		mask.buffer.set([200, 180, 120, 30]);
		const expected = copyBitmap(mask);
		op(expected, mask, 1, 0, 1);
		op(mask, mask, 1, 0, 1);
		expect(mask.buffer).toEqual(expected.buffer);
	});
}

test("overlapping views can share a bottom-up pixel buffer", () => {
	const storage = Uint8Array.of(30, 120, 180, 200);
	const src = { ...createBottomUpBitmap(1, 3), buffer: storage.subarray(1) };
	const dst = { ...createBottomUpBitmap(1, 3), buffer: storage.subarray(0, 3) };
	maxBitmaps(dst, src);
	expect(bitmapToGray(dst)).toEqual(Uint8Array.of(200, 180, 120));
});

test("bottom-up blur matches top-down blur", () => {
	for (const blur of [gaussianBlur, boxBlur]) {
		const bottom = createBottomUpBitmap(1, 3);
		bottom.buffer.set([200, 40, 80]);
		const top = createBitmap(1, 3);
		top.buffer.set([80, 40, 200]);
		expect(bitmapToGray(blur(bottom, 1))).toEqual(blur(top, 1).buffer);
	}
});

test("26.6 translation is applied after perspective division", () => {
	const bitmap = createBitmap(4, 3);
	bitmap.buffer.fill(200);
	const matrix: Matrix3x3 = [
		[1, 0, 0],
		[0, 1, 0],
		[0.25, 0, 1],
	];
	const initial = transformBitmap3D(bitmap, matrix);
	const shifted = transformBitmap3D(bitmap, matrix, {
		offsetX26: 128,
		offsetY26: 64,
	});
	expect(shifted.bearingX).toBe(initial.bearingX + 2);
	expect(shifted.bearingY).toBe(initial.bearingY + 1);
	expect(shifted.bitmap).toEqual(initial.bitmap);
});

test("atlas honors the TrueType hinting option", async () => {
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	let checked = false;
	Object.defineProperty(font, "hasHinting", {
		get() {
			checked = true;
			return false;
		},
	});
	buildAtlas(font, [font.glyphId(65)], { fontSize: 18, hinting: true });
	expect(checked).toBe(true);
});

for (const mode of [LcdMode.RGB, LcdMode.RGB_V]) {
	test(`LCD ${LcdMode[mode]} preserves the height of an offset rectangle`, () => {
		const rect = {
			commands: [
				{ type: "M" as const, x: 0, y: 1 },
				{ type: "L" as const, x: 1, y: 1 },
				{ type: "L" as const, x: 1, y: 2 },
				{ type: "L" as const, x: 0, y: 2 },
				{ type: "Z" as const },
			],
			bounds: { xMin: 0, yMin: 1, xMax: 1, yMax: 2 },
		};
		const raster = rasterizeLcd(rect, 3, 4, 1, 1, 3, mode, [0, 0, 1, 0, 0]);
		const expected = new Uint8Array(3 * 4 * 3);
		expected.fill(255, 12, 15);
		expect(raster.buffer).toEqual(expected);
	});
}

test("LCD display respects bottom-up rows", () => {
	const src = createBottomUpBitmap(1, 2, PixelMode.LCD);
	src.buffer.fill(255, 0, 3);
	expect(lcdToRGBA(src)).toEqual(
		Uint8Array.of(255, 255, 255, 255, 0, 0, 0, 255),
	);
});

test("gradient rasterization only reuses a correctly sized RGBA target", async () => {
	const { rasterizePathWithGradient } = await import(
		"../../src/raster/gradient.ts"
	);
	const { rasterizeWithGradient } = await import("../../src/fluent/pipe.ts");
	const { getGlyphPath } = await import("../../src/render/path.ts");
	const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const path = getGlyphPath(font, font.glyphId(65))!;
	const gradient = {
		type: "linear" as const,
		x0: 0,
		y0: 0,
		x1: 16,
		y1: 0,
		stops: [
			{
				offset: 0,
				color: [255, 0, 0, 255] as [number, number, number, number],
			},
		],
	};
	const out = new Uint8Array(16 * 16 * 4);
	const opts = {
		width: 16,
		height: 16,
		scale: 16 / font.unitsPerEm,
		offsetY: 14,
		flipY: true,
		out,
	};
	expect(rasterizePathWithGradient(path, gradient, opts).buffer).toBe(out);
	expect(out.some(Boolean)).toBe(true);
	out.fill(0);
	expect(rasterizeWithGradient(gradient, opts)(path).buffer).toBe(out);
	const small = new Uint8Array(16 * 16);
	expect(
		rasterizePathWithGradient(path, gradient, { ...opts, out: small }).buffer,
	).not.toBe(small);
	expect(small.some(Boolean)).toBe(false);
});
