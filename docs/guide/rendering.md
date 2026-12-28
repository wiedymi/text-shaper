# Rendering

TextShaper provides utilities to convert shaped glyphs into renderable paths for SVG, Canvas, and other graphics APIs.

## Glyph Paths

Extract vector paths from glyphs:

```typescript
import { Font, getGlyphPath } from "text-shaper";

const font = await Font.fromFile("font.ttf");
const glyphId = font.glyphId(0x41);

const path = getGlyphPath(font, glyphId);
if (!path) throw new Error("Glyph has no outline");

// Path contains commands and bounds
console.log(path.commands);  // PathCommand[]
console.log(path.bounds);    // { xMin, yMin, xMax, yMax }
```

### Path Commands

Path commands follow standard vector graphics operations:

```typescript
type PathCommand =
  | { type: "M"; x: number; y: number }           // moveTo
  | { type: "L"; x: number; y: number }           // lineTo
  | { type: "Q"; x1: number; y1: number; x: number; y: number }  // quadratic bezier
  | { type: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }  // cubic bezier
  | { type: "Z" };                                 // closePath

// Example path for letter "A"
const commands = [
  { type: "M", x: 100, y: 0 },
  { type: "L", x: 200, y: 600 },
  { type: "L", x: 300, y: 0 },
  { type: "L", x: 250, y: 0 },
  { type: "L", x: 200, y: 400 },
  { type: "L", x: 150, y: 0 },
  { type: "Z" }
];
```

TrueType fonts use quadratic bezier curves (Q), while PostScript/CFF fonts use cubic bezier curves (C).

## SVG Rendering

### Path to SVG String

```typescript
import { getGlyphPath, pathToSVG } from "text-shaper";

const path = getGlyphPath(font, glyphId);
if (!path) throw new Error("Glyph has no outline");
const svgPath = pathToSVG(path);

console.log(svgPath);
```

By default, `pathToSVG` flips Y and multiplies coordinates by 10 before
rounding. Account for that factor in the `viewBox` or SVG transform.

### Single Glyph SVG

```typescript
import { glyphToSVG } from "text-shaper";

const svg = glyphToSVG(font, glyphId, {
  fontSize: 48,
  fill: "#000000"
});

console.log(svg);
// <svg xmlns="http://www.w3.org/2000/svg" viewBox="...">
//   <path d="..." fill="#000000"/>
// </svg>

// Write to file
if (svg) await Bun.write("glyph.svg", svg);
```

### Shaped Text SVG

Use `glyphBufferToShapedGlyphs` to combine glyph IDs and positions for the rendering helpers.

```typescript
import { shape, UnicodeBuffer, glyphBufferToShapedGlyphs, shapedTextToSVG } from "text-shaper";

const buffer = new UnicodeBuffer().addStr("Hello World");
const glyphs = glyphBufferToShapedGlyphs(shape(font, buffer));
const svg = shapedTextToSVG(font, glyphs, { fontSize: 48, fill: "#222" });
```

## Canvas Rendering

Use a browser canvas with a 2D context. Set `x` and `y` to the start of the baseline.

```typescript
import { renderShapedText, glyphBufferToShapedGlyphs, shape, UnicodeBuffer, type Font } from "text-shaper";

function draw(canvas: HTMLCanvasElement, font: Font, text: string) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D context unavailable");
  const buffer = new UnicodeBuffer().addStr(text);
  const glyphs = glyphBufferToShapedGlyphs(shape(font, buffer));
  renderShapedText(ctx, font, glyphs, { x: 20, y: 80, fontSize: 48, fill: "black" });
}
```

### Path2D API

For individual outlines, use `createPath2D` to build a reusable path. `pathToCanvas` adds commands directly to the current path.

```typescript
import { getGlyphPath, createPath2D, pathToCanvas } from "text-shaper";

const path = getGlyphPath(font, glyphId);
if (path) {
  const options = { scale: 48 / font.unitsPerEm, flipY: true, offsetY: 60 };
  ctx.fill(createPath2D(path, options));
  ctx.beginPath();
  pathToCanvas(ctx, path, options);
  ctx.stroke();
}
```

## Text Metrics

### Measure Text Width

```typescript
import { getTextWidth, glyphBufferToShapedGlyphs, shape, UnicodeBuffer } from "text-shaper";

const buffer = new UnicodeBuffer().addStr("Hello World");
const glyphs = glyphBufferToShapedGlyphs(shape(font, buffer));
const widthPx = getTextWidth(glyphs, font, 48);
```

### Glyph Bounds

```typescript
import { getGlyphPath } from "text-shaper";

const glyphId = font.glyphId(0x41);
const path = getGlyphPath(font, glyphId);
if (!path?.bounds) throw new Error("Glyph has no bounds");

console.log(path.bounds);
// { xMin: 50, yMin: 0, xMax: 450, yMax: 700 }

// Calculate glyph dimensions
const width = path.bounds.xMax - path.bounds.xMin;
const height = path.bounds.yMax - path.bounds.yMin;
```

### Font Metrics

```typescript
// Global font metrics
const unitsPerEm = font.head.unitsPerEm;        // typically 1000 or 2048
const ascender = font.hhea.ascender;             // height above baseline
const descender = font.hhea.descender;           // depth below baseline (negative)
const lineGap = font.hhea.lineGap;               // spacing between lines

// Calculate line height in pixels
const fontSize = 48;
const lineHeight = ((ascender - descender + lineGap) / unitsPerEm) * fontSize;

console.log(`Line height: ${lineHeight}px`);
```

## Advanced Rendering

### Color Fonts (COLR/CPAL)

```typescript
import { getColorLayers, getGlyphPath } from "text-shaper";

if (font.colr) {
  for (const layer of getColorLayers(font.colr, glyphId) ?? []) {
    const path = getGlyphPath(font, layer.glyphId);
    console.log(path, layer.paletteIndex);
  }
}
```

### Bitmap Glyphs (CBDT/CBLC)

```typescript
import { getBitmapGlyph } from "text-shaper";

if (font.cblc && font.cbdt) {
  const bitmap = getBitmapGlyph(font.cblc, font.cbdt, glyphId, 48);
  if (bitmap) console.log(bitmap.metrics, bitmap.imageFormat, bitmap.data);
}
```

### Hinting

Enable TrueType hinting when rasterizing small glyphs.

```typescript
import { rasterizeGlyph } from "text-shaper";

const result = rasterizeGlyph(font, glyphId, 16, { hinting: true });
```

## Practical Examples

### Text to SVG File

```typescript
import { Font, UnicodeBuffer, shape, glyphBufferToShapedGlyphs, shapedTextToSVG } from "text-shaper";

async function textToSVG(text: string, fontPath: string, outputPath: string) {
  const font = await Font.fromFile(fontPath);
  const buffer = new UnicodeBuffer().addStr(text);
  const glyphBuffer = shape(font, buffer);

  const svg = shapedTextToSVG(font, glyphBufferToShapedGlyphs(glyphBuffer), {
    fontSize: 64,
    fill: "#000000"
  });

  await Bun.write(outputPath, svg);
}

await textToSVG("Hello World", "font.ttf", "output.svg");
```

### Multi-line Text

```typescript
import { Font, UnicodeBuffer, shape, getTextWidth, glyphBufferToShapedGlyphs } from "text-shaper";

async function renderMultilineText(
  text: string,
  font: Font,
  maxWidth: number,
  fontSize: number
) {
  const lines = [];
  const words = text.split(/\s+/);
  let currentLine = "";

  for (const word of words) {
    const testLine = currentLine ? `${currentLine} ${word}` : word;
    const buffer = new UnicodeBuffer().addStr(testLine);
    const shaped = shape(font, buffer);
    const width = getTextWidth(glyphBufferToShapedGlyphs(shaped), font, fontSize);

    if (width > maxWidth && currentLine) {
      lines.push(currentLine);
      currentLine = word;
    } else {
      currentLine = testLine;
    }
  }

  if (currentLine) {
    lines.push(currentLine);
  }

  return lines;
}

const font = await Font.fromFile("tests/fixtures/Inter-Regular.woff2");
const lines = await renderMultilineText(
  "The quick brown fox jumps over the lazy dog",
  font,
  132,
  16
);

console.log(lines);
// ["The quick brown", "fox jumps over", "the lazy dog"]
```

## Fluent API

For a more ergonomic approach, use the fluent API which provides method chaining:

### Builder Style

```typescript
import { glyph, char, combine } from "text-shaper";

// Single glyph rendering
const rgba = glyph(font, glyphId)
  ?.scale(2)
  .rotateDeg(15)
  .rasterizeAuto({ padding: 2 })
  .blur(5)
  .toRGBA();

// From character
const svg = char(font, "A")
  ?.scale(2)
  .italic(12)
  .toSVG();

// Canvas rendering
const path = glyph(font, glyphId)?.scale(48 / font.unitsPerEm);
path?.toCanvas(ctx, {
  offsetX: 100,
  offsetY: 200,
  fill: "black"
});

// Combining multiple glyphs
const hGlyphId = font.glyphIdForChar("H");
const h = glyph(font, hGlyphId);
const i = char(font, "i")?.translate(font.advanceWidth(hGlyphId), 0);
if (h && i) {
  const combined = combine(h, i).toSVGElement({ fontSize: 48 });
}
```

### Pipe Style

```typescript
import { pipe, $scale, $rotate, $toSVG, getGlyphPath } from "text-shaper";

const path = getGlyphPath(font, glyphId);
if (path) {
  const svg = pipe(
    path,
    $scale(2, 2),
    $rotate(Math.PI / 4),
    $toSVG()
  );
}
```

### Text Effects with Fluent API

```typescript
// Synthetic bold italic
const boldItalic = glyph(font, glyphId)
  ?.embolden(50)
  .italic(12)
  .scale(2)
  .toSVG();

// Stroked text
const stroked = glyph(font, glyphId)
  ?.stroke({ width: 20, lineCap: "round", lineJoin: "round" })
  .scale(2)
  .toSVG();

// Shadow effect
const glyphPath = glyph(font, glyphId)?.scale(2);
if (!glyphPath) throw new Error("Glyph not found");
const shadow = glyphPath.clone()
  .translate(4, 4)
  .rasterizeAuto({ padding: 20 })
  .cascadeBlur(8);
const main = glyphPath.rasterizeAuto({ padding: 20 });

// Place the main glyph relative to the shadow bitmap's top-left corner.
const x = main.bearingX - shadow.bearingX;
const y = shadow.bearingY - main.bearingY;
const result = shadow.composite(main, x, y).toRGBA();
```

See the [Fluent API Reference](/api/fluent) for complete documentation.

## Performance Optimization

- Cache Path2D objects for frequently used glyphs
- Reuse canvas contexts instead of creating new ones
- Batch glyph rendering operations
- Use web workers for heavy path generation
- Pre-generate SVGs for static text

```typescript
import { createPath2D, getGlyphPath, type Font, type GlyphPath } from "text-shaper";

// Glyph cache example
class GlyphCache {
  private cache = new WeakMap<GlyphPath, Path2D>();

  getPath2D(font: Font, glyphId: number): Path2D | null {
    const path = getGlyphPath(font, glyphId);
    if (!path) return null;

    const cached = this.cache.get(path);
    if (cached) return cached;

    const path2d = createPath2D(path);
    this.cache.set(path, path2d);
    return path2d;
  }
}
```

## Coordinate Systems

TextShaper uses font units (typically 1000 or 2048 per em):

```typescript
// Convert font units to pixels
function fontUnitsToPixels(units: number, fontSize: number, unitsPerEm: number): number {
  return (units / unitsPerEm) * fontSize;
}

// Convert pixels to font units
function pixelsToFontUnits(pixels: number, fontSize: number, unitsPerEm: number): number {
  return (pixels / fontSize) * unitsPerEm;
}

// Example
const glyphWidth = 600;  // font units
const fontSize = 48;
const unitsPerEm = 1000;

const widthPx = fontUnitsToPixels(glyphWidth, fontSize, unitsPerEm);
console.log(`${widthPx}px`);  // 28.8px
```
