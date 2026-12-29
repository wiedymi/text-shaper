import { expect, test } from "bun:test";
import { PathBuilder } from "../../src/fluent/path-builder.ts";
import { Font } from "../../src/font/font.ts";
import type { Contour } from "../../src/font/tables/glyf.ts";
import {
	identity3x3,
	translate2D,
} from "../../src/render/outline-transform.ts";
import {
	glyphToSVG,
	type ShapedGlyph,
	renderShapedText,
	renderShapedTextWithVariation,
	SVG_SCALE,
	shapedTextToSVG,
	shapedTextToSVGWithVariation,
} from "../../src/render/path.ts";

const square = [
	{ x: 0, y: 0, onCurve: true },
	{ x: 10, y: 0, onCurve: true },
	{ x: 10, y: 10, onCurve: true },
	{ x: 0, y: 10, onCurve: true },
];
const peak = [square[0], { x: 5, y: 10, onCurve: true }, square[1]];
function contours(id: number): Contour[] {
	if (id === 3) return [peak];
	return [id === 2 ? square.toReversed() : square];
}
const font = {
	unitsPerEm: 10,
	getGlyphContoursAndBounds: (id: number) => ({
		contours: contours(id),
		bounds: { xMin: 0, yMin: 0, xMax: 10, yMax: 10 },
	}),
	getGlyphContoursWithVariation: contours,
} as unknown as Font;
const glyph = { glyphId: 1, xOffset: 0, yOffset: 0, xAdvance: 0, yAdvance: 0 };
const matrix = translate2D(2, 3);

for (const [mode, transform] of [
	["direct", {}],
	["variation", {}],
	["native", { matrix, useNativeTransform: true }],
	["matrix", { matrix }],
	["perspective", { matrix3D: identity3x3() }],
] as const) {
	test(`${mode} SVG paints overlapping glyphs independently and in order`, () => {
		const paths = (glyphs: ShapedGlyph[], fill: string): string[] => {
			const options = { fontSize: 10, fill, ...transform };
			const svg =
				mode === "variation"
					? shapedTextToSVGWithVariation(font, glyphs, [], options)
					: shapedTextToSVG(font, glyphs, options);
			return svg.match(/<path [^>]+>/g)!;
		};
		// One compound path would cancel opposite windings, or paint
		// translucent ink only once when two identical glyphs overlap.
		const reversed = { ...glyph, glyphId: 2 };
		expect(paths([glyph, reversed], "black")).toEqual([
			...paths([glyph], "black"),
			...paths([reversed], "black"),
		]);
		const fill = "rgba(0,0,0,0.5)";
		expect(paths([glyph, glyph], fill)).toEqual([
			...paths([glyph], fill),
			...paths([glyph], fill),
		]);
	});

	test(`${mode} SVG includes the projecting tip of an acute miter`, () => {
		const options = {
			fontSize: 10,
			stroke: "red",
			strokeWidth: 2,
			...transform,
		};
		const run = [{ ...glyph, glyphId: 3 }];
		const svg =
			mode === "variation"
				? shapedTextToSVGWithVariation(font, run, [], options)
				: shapedTextToSVG(font, run, options);
		const translation = mode === "native" || mode === "matrix" ? 3 : 0;
		// The sloped edge has equation 2x − y = 0. Offsetting the two
		// edges by 1 moves their intersection by sqrt(5) along the Y axis.
		expect(viewTop(svg)).toBeLessThanOrEqual(
			translation - 10 - Math.sqrt(5) + 1e-8,
		);
	});
}

function viewTop(svg: string) {
	const [, y, , height] = svg
		.match(/viewBox="([^"]+)"/)![1]
		.split(" ")
		.map(Number);
	return (y * Number(svg.match(/height="([^"]+)"/)![1])) / height;
}

test("the builder includes miters where curved segments meet at a closed contour's start", () => {
	const path = PathBuilder.fromPath({
		commands: [
			{ type: "M", x: 5, y: 10 },
			{ type: "Q", x1: 5, y1: 10, x: 0, y: 0 },
			{ type: "L", x: 10, y: 0 },
			{ type: "C", x1: 9, y1: 0, x2: 7, y2: 6, x: 5, y: 10 },
			{ type: "Z" },
		],
		bounds: null,
	});
	const svg = path.toSVGElement({ stroke: "red", strokeWidth: 2 });
	expect(viewTop(svg)).toBeLessThanOrEqual(-10 - Math.sqrt(5) + 1e-8);
});

test("miters use screen-space angles and the default SVG miter limit", () => {
	const run = [{ ...glyph, glyphId: 3 }];
	for (const useNativeTransform of [false, true]) {
		const top = (sx: number) =>
			viewTop(
				shapedTextToSVG(font, run, {
					fontSize: 10,
					stroke: "black",
					strokeWidth: 2,
					matrix: [sx, 0, 0, 1, 0, 0],
					useNativeTransform,
				}),
			);
		expect(top(0.5)).toBeCloseTo(-11); // longer than four radii, beveled
		expect(top(0.75)).toBeLessThanOrEqual(-10 - Math.hypot(1, 2 / 0.75) + 1e-8);
	}
	for (const lineJoin of ["round", "bevel"] as const) {
		const svg = shapedTextToSVG(font, run, {
			fontSize: 10,
			stroke: "red",
			strokeWidth: 2,
			lineJoin,
		});
		expect(viewTop(svg)).toBeCloseTo(-11);
	}
});

for (const lineJoin of ["round", "bevel"] as const) {
	test(`the SVG view box includes fractional ${lineJoin} strokes on rounded coordinates`, () => {
		const options = {
			fontSize: 10.75,
			stroke: "red",
			strokeWidth: 0.25,
			lineJoin,
		};
		const run = [{ ...glyph, yOffset: -10 }];
		for (const svg of [
			shapedTextToSVG(font, run, options),
			shapedTextToSVGWithVariation(font, run, [], options),
		]) {
			const [x, y, width, height] = svg
				.match(/viewBox="([^"]+)"/)![1]
				.split(" ")
				.map(Number);
			// Each side rounds from 107.5 to 108 SVG units before stroking.
			expect(svg).toContain("L 108 108");
			expect(x + width).toBeGreaterThanOrEqual(108 + 1.25);
			expect(y + height).toBeGreaterThanOrEqual(108 + 1.25);
		}
	});
}

for (const strokeWidth of [0, 0.25]) {
	test(`rounding a fractional SVG viewport preserves the path and ${strokeWidth}px pen scale`, () => {
		const path = PathBuilder.fromGlyph(font, 1)!.scale(0.55);
		const svg = path.toSVGElement({
			fontSize: 10,
			stroke: strokeWidth ? "red" : undefined,
			strokeWidth,
		});
		const [width, height] = svg
			.match(/width="([^"]+)" height="([^"]+)"/)!
			.slice(1)
			.map(Number);
		const [, , w, h] = svg
			.match(/viewBox="([^"]+)"/)![1]
			.split(" ")
			.map(Number);
		expect([w / width, h / height]).toEqual([SVG_SCALE, SVG_SCALE]);
		expect(svg).toContain("L 55 0");
		if (strokeWidth) expect(svg).toContain('stroke-width="2.5"');
	});
}

test("Inter X retains its bottom-left stroke tip", async () => {
	const inter = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
	const glyphId = inter.glyphId(88);
	const options = { fontSize: 72, stroke: "red", strokeWidth: 8 };
	for (const svg of [
		shapedTextToSVG(inter, [{ ...glyph, glyphId }], options),
		PathBuilder.fromGlyph(inter, glyphId)!.toSVGElement(options),
	]) {
		// The bottom of X runs horizontally into the first diagonal. At
		// y = 40 the offset diagonal meets the shifted baseline at this x.
		expect(svg).toContain("M 20 0 L 208 -268");
		const tip = 20 - (40 * (188 + Math.hypot(188, 268))) / 268;
		const left = Number(svg.match(/viewBox="([^ ]+)/)![1]);
		expect(left).toBeLessThanOrEqual(tip + 1e-8);
	}
});

for (const curve of [
	{ type: "Q", x1: 5, y1: 2.251, x: 10, y: 0.151 },
	{ type: "C", x1: 3, y1: 1.551, x2: 7, y2: 1.551, x: 10, y: 0.051 },
] as const) {
	test(`SVG bounds include the rounded ${curve.type} arch`, () => {
		const builder = PathBuilder.fromPath({
			commands: [{ type: "M", x: 0, y: 0.051 }, curve, { type: "Z" }],
			bounds: null,
		});
		const svg = builder.toSVGElement();
		// At t = 1/2, y is -12.25 for both serialized curves. The original
		// unrounded curves only reach about -11.76 in the same units.
		expect(viewTop(svg)).toBeLessThanOrEqual(-1.225);
		expect(builder.toSVG()).toBe(svg.match(/d="([^"]+)"/)![1]);
	});
}

for (const useNativeTransform of [false, true]) {
	test(`SVG bounds and paths agree at half units, native = ${useNativeTransform}`, async () => {
		const inter = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
		const variable = await Font.fromFile("tests/fixtures/AdobeVFPrototype.otf");
		const transform = useNativeTransform
			? { matrix: translate2D(0, 0), useNativeTransform }
			: {};
		const four = shapedTextToSVG(
			inter,
			[{ ...glyph, glyphId: inter.glyphId(52), xOffset: 200 }],
			{ fontSize: 36.8, ...transform },
		);
		expect(four).toContain('d="M 57 ');
		expect(Number(four.match(/viewBox="([^ ]+)/)![1])).toBeLessThanOrEqual(57);

		const mark = shapedTextToSVG(
			variable,
			[{ ...glyph, glyphId: variable.glyphId(33) }],
			{ fontSize: 70, ...transform },
		);
		expect(mark).toContain("M 100 -480");
		expect(viewTop(mark)).toBeLessThanOrEqual(-48);
	});
}

for (const renderer of ["builder", "direct", "variation"]) {
	test(`${renderer} Canvas skips a zero-width stroke instead of reusing a previous pen`, () => {
		const strokes: number[] = [];
		const ctx = {
			beginPath() {},
			moveTo() {},
			lineTo() {},
			closePath() {},
			lineWidth: 4,
			stroke() {
				strokes.push(ctx.lineWidth);
			},
		} as unknown as CanvasRenderingContext2D;
		for (const strokeWidth of [0, 2]) {
			const options = { fill: "none", stroke: "red", strokeWidth };
			if (renderer === "builder")
				PathBuilder.fromGlyph(font, 1)!.toCanvas(ctx, options);
			else if (renderer === "direct")
				renderShapedText(ctx, font, [glyph], options);
			else renderShapedTextWithVariation(ctx, font, [glyph], [], options);
		}
		expect(strokes).toEqual([2]);
	});
}

test("the SVG projection of a glyph is invariant under a common positive factor", () => {
	const project = (k: number) =>
		shapedTextToSVG(font, [glyph], {
			fontSize: 10,
			matrix3D: [
				[k, 0, 0],
				[0, k, 0],
				[k / 8, 0, k],
			],
		});
	expect(project(2 ** -21)).toBe(project(1));
});

for (const renderer of ["builder", "direct", "variation"]) {
	test(`${renderer} skips a disabled stroke without reusing a previous Canvas pen`, () => {
		let strokes = 0;
		const ctx = {
			beginPath() {},
			moveTo() {},
			lineTo() {},
			closePath() {},
			stroke() {
				strokes++;
			},
		} as unknown as CanvasRenderingContext2D;
		for (const stroke of ["red", "none"]) {
			const options = { fill: "none", stroke, strokeWidth: 4 };
			if (renderer === "builder")
				PathBuilder.fromGlyph(font, 1)!.toCanvas(ctx, options);
			else if (renderer === "direct")
				renderShapedText(ctx, font, [glyph], options);
			else renderShapedTextWithVariation(ctx, font, [glyph], [], options);
		}
		expect(strokes).toBe(1);
	});

	test(`${renderer} Canvas recognizes a CSS none keyword for fill and stroke`, () => {
		const paint: string[] = [];
		const ctx = {
			beginPath() {},
			moveTo() {},
			lineTo() {},
			closePath() {},
			fill() {
				paint.push(String(ctx.fillStyle));
			},
			stroke() {
				paint.push(String(ctx.strokeStyle));
			},
			fillStyle: "black",
			strokeStyle: "black",
		} as unknown as CanvasRenderingContext2D;
		const render = (fill: string, stroke: string) => {
			const options = { fill, stroke, strokeWidth: 4 };
			if (renderer === "builder")
				PathBuilder.fromGlyph(font, 1)!.toCanvas(ctx, options);
			else if (renderer === "direct")
				renderShapedText(ctx, font, [glyph], options);
			else renderShapedTextWithVariation(ctx, font, [glyph], [], options);
		};
		render("red", "blue");
		for (const none of [" \tNoNe\r\n ", "/* skip */n\\6f ne/**/"]) {
			render(none, "none");
			render("none", none);
		}
		render("transparent", "red");
		expect(paint).toEqual(["red", "blue", "transparent", "red"]);
	});

	test(`${renderer} SVG reserves no space for stroke="none"`, () => {
		const options = { fontSize: 10, stroke: "none", strokeWidth: 4 };
		const svg =
			renderer === "builder"
				? PathBuilder.fromGlyph(font, 1)!.toSVGElement(options)
				: renderer === "direct"
					? shapedTextToSVG(font, [glyph], options)
					: shapedTextToSVGWithVariation(font, [glyph], [], options);
		expect(svg).toContain('viewBox="0 -100 100 100"');
	});
}

test("the perspective clamp is independent of the glyph offset", () => {
	const svg = shapedTextToSVG(font, [{ ...glyph, xOffset: -5 }], {
		fontSize: 10,
		matrix3D: [
			[-0.1, 0, 1],
			[0, 0.01, 0],
			[-0.2, 0, 1],
		],
	});
	// The right edge projects at x = 5, so w = 0 and the divisor is 0.01.
	expect(svg).toContain("L 50 -10");
});

test("SVG output preserves quoted paint references in fill and stroke", () => {
	const options = {
		fontSize: 10,
		fill: 'url("#gradient") #4a7',
		stroke: "url('#pattern&ink') #369",
	};
	for (const svg of [
		glyphToSVG(font, glyph.glyphId, options),
		shapedTextToSVG(font, [glyph, glyph], options),
		shapedTextToSVGWithVariation(font, [glyph], [], options),
		PathBuilder.fromGlyph(font, glyph.glyphId)!.toSVGElement(options),
	]) {
		expect(svg).toContain('fill="url(&quot;#gradient&quot;) #4a7"');
		expect(svg).toContain('stroke="url(\'#pattern&amp;ink\') #369"');
	}
});

test("SVG paint attributes preserve CSS line continuations and whitespace", () => {
	const options = {
		fontSize: 10,
		fill: 'url("#grad\\\nient")\t#4a7',
		stroke: "url('#pattern\\\r\nink')\r#369",
	};
	for (const svg of [
		glyphToSVG(font, glyph.glyphId, options),
		shapedTextToSVG(font, [glyph, glyph], options),
		shapedTextToSVGWithVariation(font, [glyph], [], options),
		PathBuilder.fromGlyph(font, glyph.glyphId)!.toSVGElement(options),
	]) {
		expect(svg).toContain('fill="url(&quot;#grad\\&#10;ient&quot;)&#9;#4a7"');
		expect(svg).toContain('stroke="url(\'#pattern\\&#13;&#10;ink\')&#13;#369"');
	}
});

test("SVG frames treat CSS whitespace and case around none as no stroke", () => {
	const options = { fontSize: 10, strokeWidth: 20 };
	const builder = PathBuilder.fromGlyph(font, glyph.glyphId)!;
	const renderers = [
		(stroke: string) => glyphToSVG(font, glyph.glyphId, { ...options, stroke }),
		(stroke: string) => shapedTextToSVG(font, [glyph], { ...options, stroke }),
		(stroke: string) =>
			shapedTextToSVGWithVariation(font, [glyph], [], { ...options, stroke }),
		(stroke: string) => builder.toSVGElement({ ...options, stroke }),
	];
	for (const render of renderers) {
		const none = render(" \tNoNe\r\n ")!;
		expect(none).toContain('width="10" height="10" viewBox="0 -100 100 100"');
		expect(none).toContain('stroke=" &#9;NoNe&#13;&#10; "');
		expect(render(" \tred\n ")).toContain('width="30" height="30"');
	}
});

for (const stroke of ["initial", "/* outside */n\\6f ne/**/", "Ini\\000074ial"]) {
	test(`SVG frames treat ${stroke} as no stroke`, () => {
		const options = { fontSize: 10, stroke, strokeWidth: 20 };
		for (const svg of [
			glyphToSVG(font, glyph.glyphId, options),
			shapedTextToSVG(font, [glyph], options),
			shapedTextToSVGWithVariation(font, [glyph], [], options),
			PathBuilder.fromGlyph(font, glyph.glyphId)!.toSVGElement(options),
		]) {
			expect(svg).toContain('width="10" height="10" viewBox="0 -100 100 100"');
			expect(svg).toContain(`stroke="${stroke}"`);
		}
	});
}

test("SVG leaves formatting and inherited strokes to the renderer", () => {
	for (const stroke of ["/* outside */blue/**/", "\\62 lue", "inherit", "unset"]) {
		const svg = glyphToSVG(font, glyph.glyphId, {
			fontSize: 10,
			stroke,
			strokeWidth: 20,
		});
		expect(svg).toContain('width="30" height="30"');
		expect(svg).toContain(`stroke="${stroke}"`);
	}
});

function svgFrame(svg: string): string[] {
	const element = svg.slice(0, svg.indexOf(">"));
	return [...element.matchAll(/\b(?:width|height|viewBox)="([^"]+)"/g)].map(
		(match) => match[1]!,
	);
}

for (const stroked of [false, true]) {
	test(`empty subpaths do not enlarge the SVG frame (stroked ${stroked})`, () => {
		const drawn = PathBuilder.fromGlyph(font, glyph.glyphId)!;
		const isolated = PathBuilder.fromPath({
			commands: [
				{ type: "M", x: -220, y: 170 },
				{ type: "Z" },
				{ type: "M", x: 130, y: -300 },
			],
			bounds: null,
		});
		const mixed = PathBuilder.combine(isolated, drawn, isolated);
		const options = { fontSize: 10, stroke: stroked ? "red" : undefined };
		const svg = mixed.toSVGElement(options);

		expect(svgFrame(svg)).toEqual(svgFrame(drawn.toSVGElement(options)));
		expect(svg).toContain("M -2200 -1700 Z M 1300 3000");
		expect(mixed.tightBounds().xMin).toBe(-220);
	});
}

test("an SVG retains the starting point of a segment after close", () => {
	const start = { type: "M", x: 10, y: 11 } as const;
	const commands = [
		{ type: "Q", x1: 21, y1: 31, x: 29, y: 12 },
		{ type: "L", x: 32, y: 17 },
		{ type: "Z" },
	] as const;
	const closes = [{ type: "Z" }, { type: "Z" }] as const;
	const build = (prefix: readonly { type: "Z" }[]) =>
		PathBuilder.fromPath({
			commands: [start, ...prefix, ...commands],
			bounds: null,
		}).toSVGElement();
	expect(svgFrame(build(closes))).toEqual(svgFrame(build([])));
	expect(svgFrame(build(closes))[2]).toBe("100 -213 220 110");
});

test("a standalone move retains its SVG origin", () => {
	const svg = PathBuilder.fromPath({
		commands: [{ type: "M", x: 8, y: 12 }],
		bounds: null,
	}).toSVGElement();

	expect(svgFrame(svg)).toEqual(["0", "0", "80 -120 0 0"]);
});
