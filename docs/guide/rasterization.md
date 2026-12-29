# Rasterization

TextShaper includes a complete FreeType-style rasterization engine for converting glyph outlines into bitmaps. This enables server-side rendering, texture atlas generation for GPU rendering, and TrueType hinting support.

## Basic Glyph Rasterization

Rasterize a single glyph to a bitmap:

```typescript
import { Font, rasterizeGlyph, PixelMode } from "text-shaper";

const font = await Font.fromFile("font.ttf");
const glyphId = font.glyphId(0x41); // 'A'

const result = rasterizeGlyph(font, glyphId, 48, {
  pixelMode: PixelMode.Gray,
  padding: 1,
  hinting: true,
  // sizeMode: "em", // default
});

if (result) {
  console.log({
    width: result.bitmap.width,
    height: result.bitmap.rows,
    bearingX: result.bearingX,
    bearingY: result.bearingY,
    advance: font.advanceWidth(glyphId) * 48 / font.unitsPerEm,
  });

  // Access pixel data
  const pixels = result.bitmap.buffer; // Uint8Array
}
```

### Font Size Modes

By default, `fontSize` sets the **em size** (CSS-like). Use `sizeMode: "height"`
to scale `font.height` to the requested pixel size. This height is
`ascender - descender + lineGap` for TrueType outlines and
`ascender - descender` for CFF and CFF2 outlines.

```typescript
const emSized = rasterizeGlyph(font, glyphId, 48, {
  sizeMode: "em", // default
});

const heightSized = rasterizeGlyph(font, glyphId, 48, {
  sizeMode: "height",
});
```

To extract an outline with FreeType/libass real-dimension sizing, use
`getGlyphPathAtSize(font, glyphId, 48, "freetype-real-dim")`.

Rasterize a glyph and apply a raster-only transform:

```typescript
import { rasterizeGlyphWithTransform } from "text-shaper";

const transformed = rasterizeGlyphWithTransform(
  font,
  glyphId,
  48,
  [1, 0, 0, 1, 0.3, -0.4], // Matrix2D
  { offsetX26: 12, offsetY26: -8 }
);
```

## Pixel Modes

TextShaper supports multiple pixel formats:

```typescript
import { PixelMode } from "text-shaper";

// 8-bit grayscale (default)
PixelMode.Gray    // 1 byte per pixel, values 0-255

// 1-bit monochrome
PixelMode.Mono    // 1 bit per pixel, 8 pixels per byte

// LCD subpixel rendering
PixelMode.LCD     // 3 bytes per pixel (RGB), horizontal subpixels
PixelMode.LCD_V   // 3 bytes per pixel (RGB), vertical subpixels

// RGBA bitmap
PixelMode.RGBA    // 4 bytes per pixel (RGBA)
```

Selecting `LCD` or `LCD_V` in `rasterizeGlyph`, `rasterizeText`, or
`rasterizePath` copies the same coverage into all three channels. Use
`rasterizeLcd` for separate subpixel coverage.

## Text Rasterization

`rasterizeText` maps code points directly to glyphs and uses their nominal
advances. For ligatures, kerning, or script-specific placement, use `shape`
with the [Rendering](./rendering.md) helpers.

```typescript
import { Font, rasterizeText, PixelMode } from "text-shaper";

const font = await Font.fromFile("font.ttf");
const bitmap = rasterizeText(font, "Hello", 32, {
  pixelMode: PixelMode.Gray,
  padding: 2,
  // sizeMode: "height",
});

if (bitmap) {
  console.log(`${bitmap.width}x${bitmap.rows}`);
}
```

## Glyph Atlases

For GPU rendering, build a texture atlas containing multiple glyphs:

```typescript
import {
	PixelMode,
  Font, buildAtlas, buildAsciiAtlas, buildStringAtlas,
  atlasToRGBA, atlasToAlpha, getGlyphUV
} from "text-shaper";

const font = await Font.fromFile("font.ttf");

// Build atlas from specific glyph IDs
const ids = Array.from("ABC", char => font.glyphIdForChar(char));
const atlas = buildAtlas(font, ids, {
  fontSize: 32,
  // sizeMode: "height",
  padding: 1,
  pixelMode: PixelMode.Gray,
  hinting: true,
});

// Or build atlas for ASCII printable characters (32-126)
const asciiAtlas = buildAsciiAtlas(font, {
  fontSize: 32,
  padding: 1,
});

// Or build atlas for specific text
const textAtlas = buildStringAtlas(font, "Hello World!", {
  fontSize: 32,
});

// Access atlas data
console.log({
  width: atlas.bitmap.width,
  height: atlas.bitmap.rows,
  glyphCount: atlas.glyphs.size,
});

// Get UV coordinates for a glyph
const uv = getGlyphUV(atlas, ids[0]); // 'A'
if (uv) {
  console.log({ u0: uv.u0, v0: uv.v0, u1: uv.u1, v1: uv.v1 });
}

// Convert to GPU-ready formats
const rgba = atlasToRGBA(atlas);  // RGBA with white text
const alpha = atlasToAlpha(atlas); // Single-channel alpha
```

`buildStringAtlas` uses the font's direct character-to-glyph mapping. Pass shaped
glyph IDs to `buildAtlas` when you render a shaped run.

## Atlas Options

```typescript
interface AtlasOptions {
  fontSize: number;        // Target font size in pixels
  padding?: number;        // Padding between glyphs (default: 1)
  maxWidth?: number;       // Max atlas width (default: 2048)
  maxHeight?: number;      // Max atlas height (default: 2048)
  pixelMode?: PixelMode;   // Pixel format (default: Gray)
  hinting?: boolean;       // Use TrueType hinting (default: false)
}
```

## Glyph Metrics

Each glyph in the atlas includes positioning metrics:

```typescript
interface GlyphMetrics {
  glyphId: number;
  atlasX: number;   // X position in atlas
  atlasY: number;   // Y position in atlas
  width: number;    // Glyph bitmap width
  height: number;   // Glyph bitmap height
  bearingX: number; // Horizontal bearing (left side)
  bearingY: number; // Vertical bearing (top side)
  advance: number;  // Horizontal advance width
}

// Access metrics for a glyph
const metrics = atlas.glyphs.get(glyphId);
```

## TrueType Hinting

Enable TrueType hinting for sharper rendering at small sizes:

```typescript
const result = rasterizeGlyph(font, glyphId, 12, {
  hinting: true,
});

// Check if font has hinting
if (font.hasHinting) {
  console.log("Font has TrueType hinting instructions");
}
```

Hinting adjusts glyph outlines to align with the pixel grid, improving readability at small sizes.

## LCD Subpixel Rendering

For LCD displays, use subpixel rendering for sharper text:

```typescript
import { getGlyphPath, rasterizeLcd, lcdToRGBA, LcdMode } from "text-shaper";

const path = getGlyphPath(font, glyphId);
if (!path) throw new Error("Glyph has no outline");
const scale = fontSize / font.unitsPerEm;

const lcd = rasterizeLcd(path, 64, 64, scale, 4, 56, LcdMode.RGB);

// Convert to RGBA for display
const rgba = lcdToRGBA(lcd, [255, 255, 255], [0, 0, 0]); // bg, fg colors
```

LCD modes:
- `LcdMode.RGB` - Horizontal RGB subpixels
- `LcdMode.BGR` - Horizontal BGR subpixels
- `LcdMode.RGB_V` - Vertical RGB subpixels
- `LcdMode.BGR_V` - Vertical BGR subpixels

## Low-Level Path Rasterization

Rasterize arbitrary paths:

```typescript
import { PixelMode, rasterizePath, getGlyphPath } from "text-shaper";

const path = getGlyphPath(font, glyphId);
if (!path) throw new Error("Glyph has no outline");
const scale = 48 / font.unitsPerEm;

const bitmap = rasterizePath(path, {
  width: 64,
  height: 64,
  scale,
  offsetX: 0,
  offsetY: 48, // baseline offset
  flipY: true,
  pixelMode: PixelMode.Gray,
});
```

## Bitmap Conversion

Convert bitmaps between formats:

```typescript
import { bitmapToRGBA, bitmapToGray } from "text-shaper";

// Black text on an opaque white background
const rgba = bitmapToRGBA(bitmap);

// Any bitmap to grayscale
const gray = bitmapToGray(bitmap);
```

## Path Validation

Validate glyph paths before rasterization:

```typescript
import { getGlyphPath, validateOutline, OutlineError } from "text-shaper";

const path = getGlyphPath(font, glyphId);
if (!path) throw new Error("Glyph has no outline");
const result = validateOutline(path);

if (result.error !== OutlineError.Ok) {
  console.error("Invalid outline:", result.message);
}
```

## Fill Rules

Control how overlapping paths are filled:

```typescript
import { FillRule, getFillRuleFromFlags } from "text-shaper";

// Get fill rule from path flags
const rule = getFillRuleFromFlags(path, FillRule.NonZero);

// FillRule.NonZero - Non-zero winding (default)
// FillRule.EvenOdd - Even-odd alternating fill
```

## Fluent API for Rasterization

The fluent API provides a more ergonomic way to rasterize glyphs with transforms and effects:

### Basic Rasterization

```typescript
import { glyph, char } from "text-shaper";

// Rasterize with auto-computed bounds
const rgba = glyph(font, glyphId)
  ?.scale(2)
  .rasterizeAuto({ padding: 2 })
  .toRGBA();

// From character
const bitmap = char(font, "A")
  ?.scale(3)
  .rasterizeAuto()
  .toBitmap();
```

### Bitmap Effects

```typescript
// Blur effects
const blurred = glyph(font, glyphId)
  ?.rasterizeAuto({ padding: 20 })
  .blur(5)              // Gaussian blur
  .toRGBA();

// Fast blur for large radii
const fastBlurred = glyph(font, glyphId)
  ?.rasterizeAuto({ padding: 50 })
  .fastBlur(20)         // Cascade blur for Gray bitmaps
  .toRGBA();

// Bitmap emboldening
const bold = glyph(font, glyphId)
  ?.rasterizeAuto()
  .embolden(2, 2)
  .toRGBA();
```

### Compositing

```typescript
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

// Additive blending
const glow = shadow.add(main, x, y).toRGBA();
```

### SDF/MSDF for GPU Rendering

```typescript
// Signed Distance Field
const sdf = glyph(font, glyphId)
  ?.toSdfAuto({ spread: 8, scale: 0.1 })
  .toBitmap();

// Multi-channel SDF (better quality)
const msdf = glyph(font, glyphId)
  ?.toMsdfAuto({ spread: 8, scale: 0.1 })
  .toBitmap();
```

Use `sdf.buffer` for single-channel distances and `msdf.buffer` for RGB
distances. Each bitmap supplies its texture dimensions in `width` and `rows`.

### Pipe Style

```typescript
import { pipe, $scale, $rasterizeAuto, $blur, $toRGBA, getGlyphPath } from "text-shaper";

const path = getGlyphPath(font, glyphId);
if (path) {
  const rgba = pipe(
    path,
    $scale(2, 2),
    $rasterizeAuto({ padding: 5 }),
    $blur(3),
    $toRGBA
  );
}
```

See the [Fluent API Reference](/api/fluent) for complete documentation.

## Performance Tips

1. **Reuse atlases**: Build atlases once and reuse for rendering
2. **Enable hinting selectively**: Hinting improves small sizes but adds overhead
3. **Use appropriate pixel mode**: Gray is faster than LCD
4. **Batch atlas building**: Build atlases with all needed glyphs upfront
5. **Power-of-2 textures** use power-of-two limits for `maxWidth` and `maxHeight`. The atlas rounds up each dimension and then caps it at the configured limit.

## Example: Canvas Rendering with Atlas

```typescript
import { Font, atlasToRGBA, buildAsciiAtlas, shape, UnicodeBuffer } from "text-shaper";

const font = await Font.fromURL("/font.ttf");
const atlas = buildAsciiAtlas(font, { fontSize: 32, hinting: true });

// Shape text
const buffer = new UnicodeBuffer().addStr("Hello");
const shaped = shape(font, buffer);

// Render to canvas
const canvas = document.createElement("canvas");
const ctx = canvas.getContext("2d")!;
canvas.style.backgroundColor = "black";

const atlasCanvas = document.createElement("canvas");
atlasCanvas.width = atlas.bitmap.width;
atlasCanvas.height = atlas.bitmap.rows;
const pixels = new Uint8ClampedArray(atlasToRGBA(atlas));
const image = new ImageData(pixels, atlasCanvas.width, atlasCanvas.height);
atlasCanvas.getContext("2d")!.putImageData(image, 0, 0);

const scale = atlas.fontSize / font.unitsPerEm;
const baseline = 40;
let x = 0;
for (let i = 0; i < shaped.length; i++) {
  const info = shaped.infos[i];
  const pos = shaped.positions[i];
  const metrics = atlas.glyphs.get(info.glyphId);

  if (metrics) {
    // Draw glyph from atlas
    ctx.drawImage(
      atlasCanvas, // Atlas as canvas/image
      metrics.atlasX, metrics.atlasY, metrics.width, metrics.height,
      x + pos.xOffset * scale + metrics.bearingX,
      baseline - pos.yOffset * scale - metrics.bearingY,
      metrics.width, metrics.height
    );
  }

  x += pos.xAdvance * scale;
}

document.body.appendChild(canvas);
```
