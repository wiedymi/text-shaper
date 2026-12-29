# Raster API

## Types

### PixelMode

```typescript
enum PixelMode {
  Mono = 0,    // 1-bit per pixel, 8 pixels per byte
  Gray = 1,    // 8-bit grayscale, 1 byte per pixel
  LCD = 2,     // 24-bit LCD subpixel RGB, 3 bytes per pixel
  LCD_V = 3,   // 24-bit LCD subpixel vertical RGB
  RGBA = 4,    // 32-bit RGBA, 4 bytes per pixel
}
```

`rasterizeGlyph`, `rasterizeText`, and `rasterizePath` use `LCD` and `LCD_V`
for the three-channel layout. Each copies the same coverage into all three channels.
Use `rasterizeLcd` to sample horizontal or vertical subpixels separately.

### FillRule

```typescript
enum FillRule {
  NonZero = 0,  // Non-zero winding rule (default)
  EvenOdd = 1,  // Even-odd alternating fill rule
}
```

### LcdMode

```typescript
enum LcdMode {
  RGB = 0,    // Horizontal RGB subpixels
  BGR = 1,    // Horizontal BGR subpixels
  RGB_V = 2,  // Vertical RGB subpixels
  BGR_V = 3,  // Vertical BGR subpixels
}
```

### FontSizeMode

```typescript
type FontSizeMode = "em" | "height";
// "em"     -> fontSize is treated as em size (CSS-like)
// "height" -> fontSize is treated as font.height
```

`font.height` is `ascender - descender + lineGap` for TrueType outlines
and `ascender - descender` for CFF and CFF2 outlines.

### Bitmap

```typescript
interface Bitmap {
  buffer: Uint8Array;   // Pixel data
  width: number;        // Width in pixels
  rows: number;         // Height in pixels
  numGrays: number;     // Gray levels (256 for 8-bit grayscale)
  pitch: number;        // Bytes per row
  pixelMode: PixelMode; // Pixel format
}
```

### RasterizedGlyph

```typescript
interface RasterizedGlyph {
  bitmap: Bitmap;     // Rasterized pixels
  bearingX: number;   // Horizontal bearing (left side)
  bearingY: number;   // Vertical bearing (top side)
}
```

### GlyphMetrics

```typescript
interface GlyphMetrics {
  glyphId: number;  // Font glyph index
  atlasX: number;   // X position in atlas
  atlasY: number;   // Y position in atlas
  width: number;    // Glyph bitmap width
  height: number;   // Glyph bitmap height
  bearingX: number; // Horizontal bearing
  bearingY: number; // Vertical bearing
  advance: number;  // Horizontal advance
}
```

### GlyphAtlas

```typescript
interface GlyphAtlas {
  bitmap: Bitmap;                    // Atlas texture
  glyphs: Map<number, GlyphMetrics>; // Per-glyph metrics
  fontSize: number;                  // Font size used
}
```

### AtlasOptions

```typescript
interface AtlasOptions {
  fontSize: number;        // Target font size in pixels
  sizeMode?: FontSizeMode; // Size interpretation (default: "em")
  padding?: number;        // Padding between glyphs (default: 1)
  maxWidth?: number;       // Max atlas width (default: 2048)
  maxHeight?: number;      // Max atlas height (default: 2048)
  pixelMode?: PixelMode;   // Pixel format (default: Gray)
  hinting?: boolean;       // Use TrueType hinting (default: false)
}
```

### RasterizeOptions

```typescript
interface RasterizeOptions {
  width: number;           // Bitmap width
  height: number;          // Bitmap height
  scale: number;           // Scale factor (fontSize / unitsPerEm)
  offsetX?: number;        // X offset in pixels
  offsetY?: number;        // Y offset in pixels (baseline)
  flipY?: boolean;         // Flip Y axis (default: true)
  pixelMode?: PixelMode;   // Pixel format (default: Gray)
  fillRule?: FillRule;     // From path flags, with NonZero as the fallback
  rasterizer?: "freetype" | "libass"; // Gray non-zero fill engine
  out?: Uint8Array;        // Optional zeroed output buffer to reuse
}
```

Path fills use the winding at each point to measure pixel coverage.
Nonzero fill includes every area with nonzero winding. Even-odd fill includes
areas with odd winding. This applies to repeated and intersecting contours,
including opposite-winding areas in the same pixel. Filtered LCD rendering
uses the same rules for each subpixel before it applies the filter.

`out` is for allocation-sensitive rendering loops. When provided, the rasterizer reuses it only if its length exactly matches the computed `pitch * height`; otherwise it allocates a fresh bitmap. The buffer must already be zeroed because uncovered pixels are left untouched.

`rasterizePath` and `rasterizePathWithGradient` require finite `width`, `height`, and `scale` values. The offsets default to zero and must also be finite. Both functions throw `RangeError` for invalid values.

### BitmapTransformOptions

```typescript
interface BitmapTransformOptions {
  bearingX?: number;
  bearingY?: number;
  offsetX26?: number; // 26.6 translation in X (1px = 64)
  offsetY26?: number; // 26.6 translation in Y (1px = 64)
}
```

### RasterMetrics

```typescript
interface RasterMetrics {
  width: number;
  height: number;
  bearingX: number;
  bearingY: number;
  ascent: number;
  descent: number;
}
```

### RasterEffectOptions

```typescript
interface RasterEffectOptions {
  blur?: number;
  be?: number;
  border?: number;
  shadowX?: number;
  shadowY?: number;
}
```

### OutlineError

```typescript
enum OutlineError {
  Ok = 0,
  InvalidOutline = 1,
  InvalidArgument = 2,
  EmptyOutline = 3,
}
```

### ValidationResult

```typescript
interface ValidationResult {
  error: OutlineError;
  message?: string;
}
```

## Glyph Rasterization

### rasterizeGlyph

Rasterize a single glyph. A blank glyph such as a space can return a 1 × 1 bitmap
with zero bearings. A failed outline lookup can return `null`.
With TrueType hinting, rasterization keeps a fractional scale unless the font
requires integer pixels per em. This applies whether its preparation program
enables or disables grid fitting.
The rasterizer measures nonzero coverage after it applies any hint instructions.

```typescript
function rasterizeGlyph(
  font: Font,
  glyphId: GlyphId,
  fontSize: number,
  options?: {
    pixelMode?: PixelMode;
    padding?: number;
    hinting?: boolean;
    sizeMode?: FontSizeMode;
  }
): RasterizedGlyph | null
```

### rasterizeGlyphWithVariation

Rasterize a single glyph with normalized coordinates in `fvar` axis order.
A blank glyph returns a 1 × 1 bitmap with zero bearings, as at the default
coordinates. An outline lookup failure returns `null`.
Unhinted TrueType glyphs use the same 26.6 pixel grid as `rasterizeGlyph`
when neither the glyph nor its components has an active variation tuple.
Composites with scaled component offsets also use that grid to place their
components.
With TrueType hinting enabled, changing an axis updates the control values
from `cvar` and runs the preparation program again, even at the same size.

```typescript
function rasterizeGlyphWithVariation(
  font: Font,
  glyphId: GlyphId,
  fontSize: number,
  axisCoords: number[],
  options?: {
    pixelMode?: PixelMode;
    padding?: number;
    hinting?: boolean;
    sizeMode?: FontSizeMode;
  }
): RasterizedGlyph | null
```

### rasterizeGlyphWithTransform

Rasterize a glyph and apply a bitmap transform (2D or 3D).

```typescript
function rasterizeGlyphWithTransform(
  font: Font,
  glyphId: GlyphId,
  fontSize: number,
  matrix: Matrix2D | Matrix3x3,
  options?: {
    pixelMode?: PixelMode;
    padding?: number;
    hinting?: boolean;
    sizeMode?: FontSizeMode;
    offsetX26?: number; // 26.6 translation in X (1px = 64)
    offsetY26?: number; // 26.6 translation in Y (1px = 64)
  }
): RasterizedGlyph | null
```

### rasterizeText

Rasterize a text string. This function maps code points directly to glyphs
and places them with their nominal advances. Use `shape` and the [Rendering
API](./rendering.md) for ligatures, kerning, and script-specific placement.
The rasterizer measures nonzero coverage for each glyph before it blends that
glyph into the text bitmap. The bitmap frame includes the full nominal advance
and any ink beyond it. A negative em size reverses both axes around the starting
position.

```typescript
function rasterizeText(
  font: Font,
  text: string,
  fontSize: number,
  options?: {
    pixelMode?: PixelMode;
    padding?: number;
    sizeMode?: FontSizeMode;
  }
): Bitmap | null
```

### rasterizePath

Low-level path rasterization.

```typescript
function rasterizePath(
  path: GlyphPath,
  options: RasterizeOptions
): Bitmap
```

### Fill WASM Controls

The gray fill rasterizer can use an optional WebAssembly SIMD fast path. It is self-verified at initialization and automatically falls back to the TypeScript implementation if WebAssembly is unavailable or verification fails.

```typescript
function ensureFillWasmReady(): void
function fillWasmStatus(): {
  status: "uninit" | "ready" | "disabled";
  enabled: boolean;
  forceDisabled: boolean;
}
function isFillWasmEnabled(): boolean
function setFillWasmEnabled(enabled: boolean): void
```

`ensureFillWasmReady()` performs synchronous module compilation and verification. Call it during application warm-up if you want to avoid first-rasterization initialization cost. `setFillWasmEnabled(false)` forces the scalar TypeScript path for diagnostics, benchmarks, or compatibility testing.

`rasterizer: "libass"` selects a separate embedded 16x16 tiled rasterizer ported from libass. It owns curve subdivision and coverage generation end to end and is not the same kernel as `fill-wasm`, which accelerates the default FreeType-style scan converter. The libass path currently requires Gray pixels, non-zero fill, and a tightly packed output; unsupported combinations fall back to the default rasterizer.

### libass Raster WASM Controls

The libass rasterizer is also self-verified before use. These controls let applications warm it up explicitly or force the default FreeType-style fallback for diagnostics and compatibility testing.

```typescript
function ensureAssRasterWasmReady(): void
function assRasterWasmStatus(): {
  status: "uninit" | "ready" | "disabled";
  enabled: boolean;
  forceDisabled: boolean;
}
function isAssRasterWasmEnabled(): boolean
function setAssRasterWasmEnabled(enabled: boolean): void
```

`ensureAssRasterWasmReady()` performs synchronous module compilation and verification. When the module is unavailable, fails verification, or is force-disabled, `rasterizer: "libass"` falls back to the default rasterizer.

### Fill Profiling

Fill profiling is a lightweight benchmark hook for measuring the single-band gray fill path.

```typescript
function setFillProfiling(enabled: boolean): void
function resetFillProfile(): void
function getFillProfile(): { ms: number; count: number }
```

Profiling is off by default and intended for development or benchmark harnesses.

## Atlas Building

### buildAtlas

Build atlas from specific glyph IDs.

```typescript
function buildAtlas(
  font: Font,
  glyphIds: number[],
  options: AtlasOptions
): GlyphAtlas
```

### buildAsciiAtlas

Build atlas for ASCII printable characters (32-126).

```typescript
function buildAsciiAtlas(
  font: Font,
  options: AtlasOptions
): GlyphAtlas
```

### buildStringAtlas

Build an atlas from the font's direct character-to-glyph mapping. Pass the
glyph IDs from shaping to `buildAtlas` to include ligatures and other substitutions.

```typescript
function buildStringAtlas(
  font: Font,
  text: string,
  options: AtlasOptions
): GlyphAtlas
```

### getGlyphUV

Get normalized UV coordinates for a glyph in the atlas.

```typescript
function getGlyphUV(
  atlas: GlyphAtlas,
  glyphId: number
): { u0: number; v0: number; u1: number; v1: number } | null
```

### atlasToRGBA

Convert atlas to RGBA format (white text on transparent).

```typescript
function atlasToRGBA(atlas: GlyphAtlas): Uint8Array
```

### atlasToAlpha

Convert atlas to single-channel alpha.

```typescript
function atlasToAlpha(atlas: GlyphAtlas): Uint8Array
```

## Bitmap Conversion

### bitmapToRGBA

Convert any bitmap to RGBA format.

```typescript
function bitmapToRGBA(bitmap: Bitmap): Uint8Array
```

### bitmapToGray

Convert any bitmap to grayscale.

```typescript
function bitmapToGray(bitmap: Bitmap): Uint8Array
```

## LCD Subpixel Rendering

### rasterizeLcd

Rasterize with LCD subpixel rendering.

```typescript
function rasterizeLcd(
  path: GlyphPath,
  width: number,
  height: number,
  scale: number,
  offsetX: number,
  offsetY: number,
  mode?: LcdMode,
  filterWeights?: number[]
): Bitmap
```

### lcdToRGBA

Convert LCD bitmap to RGBA with custom colors.

Each RGB channel uses its subpixel coverage to blend the foreground and background channel values. The output is opaque.

```typescript
function lcdToRGBA(
  lcd: Bitmap,
  bgColor?: [number, number, number],  // Background RGB (default: white)
  fgColor?: [number, number, number]   // Foreground RGB (default: black)
): Uint8Array
```

### LCD Filter Presets

```typescript
declare const LCD_FILTER_LIGHT: number[]   // [0, 85, 86, 85, 0]
declare const LCD_FILTER_DEFAULT: number[] // [8, 77, 86, 77, 8]
declare const LCD_FILTER_LEGACY: number[]  // [0, 64, 128, 64, 0]
```

## Path Validation

### validateOutline

Validate a glyph path before rasterization.

```typescript
function validateOutline(
  path: GlyphPath | null | undefined,
  allowEmpty?: boolean
): ValidationResult
```

### getFillRuleFromFlags

Get fill rule from path flags.

```typescript
function getFillRuleFromFlags(
  path: GlyphPath | null | undefined,
  defaultRule?: FillRule
): FillRule
```

### getPathBounds

Calculate pixel bounds of a scaled path.

```typescript
function getPathBounds(
  path: GlyphPath,
  scale: number,
  flipY?: boolean,
  roundToGrid?: boolean
): { minX: number; minY: number; maxX: number; maxY: number } | null
```

## Fixed-Point Constants

```typescript
const PIXEL_BITS = 8;          // Subpixel precision bits
const ONE_PIXEL = 256;         // One pixel in fixed-point
const F26DOT6_ONE = 64;        // FreeType 26.6 format unit
const F16DOT16_ONE = 65536;    // 16.16 fixed-point unit
```

## Hinting

### HintingEngine

```typescript
interface HintingEngine {
  ctx: ExecContext;
  unitsPerEM: number;
  fpgmExecuted: boolean;
  currentPpem: number;
}
```

### createHintingEngine

Create a TrueType hinting engine.

```typescript
function createHintingEngine(
  unitsPerEM: number,
  maxStack?: number,
  maxStorage?: number,
  maxFDefs?: number,
  maxTwilightPoints?: number,
  cvtValues?: Int32Array
): HintingEngine
```

### loadFontProgram

Load the font program (`fpgm`). The next call to `setSize` executes it.
Use `executeFontProgram` to run it immediately.

```typescript
function loadFontProgram(engine: HintingEngine, fpgm: Uint8Array): void
```

### loadCVTProgram

Load the control value program (`prep`). The next call to `setSize` runs
the program after scaling the control values.

```typescript
function loadCVTProgram(engine: HintingEngine, prep: Uint8Array): void
```

### setSize

Prepare the engine before calling `hintGlyph`. Pass the pixel size in pixels
per em and the point size in points. A successful call returns `null`.

```typescript
function setSize(engine: HintingEngine, ppem: number, pointSize: number): string | null
```

### hintGlyph

Apply hinting to a glyph outline.

```typescript
function hintGlyph(engine: HintingEngine, outline: GlyphOutline): HintedGlyph
```

## Stroke Support

### LineCap

```typescript
type LineCap = "butt" | "round" | "square"
```

Line cap styles for path stroking:
- `butt`: Flat cap at the endpoint (default)
- `round`: Rounded semicircular cap
- `square`: Square cap extending beyond the endpoint

### LineJoin

```typescript
type LineJoin = "miter" | "round" | "bevel"
```

Line join styles for path stroking:
- `miter`: Sharp corner extending to a point (default)
- `round`: Rounded arc at the join
- `bevel`: Flat diagonal corner

### StrokerOptions

```typescript
interface StrokerOptions {
  width: number;        // Stroke width in font units
  lineCap?: LineCap;    // Line cap style (default: "butt")
  lineJoin?: LineJoin;  // Line join style (default: "miter")
  miterLimit?: number;  // Miter limit for miter joins (default: 4)
}
```

### strokePath

Convert a path outline into a stroked outline that can be filled.

```typescript
function strokePath(path: GlyphPath, options: StrokerOptions): GlyphPath
```

The stroker flattens Bézier curves before offsetting the path by half the stroke
width in both directions. Round joins and caps can add new curves.

Short inner joins, turns that double back, crossings, and nearby non-adjacent
segments can produce overlapping borders in both open and closed strokes. A short
inner bevel can leave shared ink even when the inner intersection would extend
past the shorter segment. Round and square caps can also overlap each other or a
distant part of the same open stroke. A projecting miter can also meet a
non-adjacent segment. When the stroker marks an overlap, nonzero bitmap fills
count the shared area once.
Copy `flags` with `commands` so the rasterizer can detect these strokes.

## SDF Rendering

### SdfOptions

```typescript
interface SdfOptions {
  width: number;     // Width in pixels
  height: number;    // Height in pixels
  scale: number;     // Scale factor (font units to pixels)
  offsetX?: number;  // X offset in pixels
  offsetY?: number;  // Y offset in pixels
  flipY?: boolean;   // Flip Y axis (default: false)
  spread?: number;   // Distance field radius in pixels (default: 8)
}
```

### renderSdf

Render a glyph path as a signed distance field (SDF).

```typescript
function renderSdf(path: GlyphPath, options: SdfOptions): Bitmap
```

For each pixel, computes the shortest distance to the outline. Positive values are inside the outline, negative are outside. Values are normalized to 0-255 range where:
- `0` = `-spread` (far outside)
- `128` = edge boundary
- `255` = `+spread` (far inside)

SDF textures enable GPU text rendering at any scale with smooth edges and effects like outlines, shadows, and glows.

## Bitmap Utilities

### emboldenBitmap

Make a bitmap bolder by dilating pixel values.

```typescript
function emboldenBitmap(
  bitmap: Bitmap,
  xStrength: number,
  yStrength: number
): Bitmap
```

Spreads coverage in horizontal and vertical directions to make text appear bolder. Supports Mono, Gray, LCD, LCD_V, and RGBA.
RGBA dilation takes the maximum of each color channel over pixels with nonzero alpha.

### emboldenBitmapWithBearing

Embolden bitmap and update bearings to avoid clipping.

```typescript
function emboldenBitmapWithBearing(
  bitmap: Bitmap,
  bearingX: number,
  bearingY: number,
  xStrength: number,
  yStrength: number
): { bitmap: Bitmap; bearingX: number; bearingY: number }
```

### transformBitmap2D

Transform a bitmap with a 2D affine matrix (bearing-aware, bilinear resampling).
RGBA resampling weights colors by their alpha and returns straight RGBA pixels.

```typescript
function transformBitmap2D(
  bitmap: Bitmap,
  matrix: Matrix2D,
  options?: {
    bearingX?: number;
    bearingY?: number;
    offsetX26?: number; // 26.6 translation in X
    offsetY26?: number; // 26.6 translation in Y
  }
): { bitmap: Bitmap; bearingX: number; bearingY: number }
```

### transformBitmap3D

Transform a bitmap with a 3x3 perspective matrix (bearing-aware, bilinear resampling).
RGBA resampling uses the same alpha weighting as `transformBitmap2D`.
All nine coefficients share homogeneous units. A common nonzero multiplier
preserves the projection when it preserves the coefficient ratios.

```typescript
function transformBitmap3D(
  bitmap: Bitmap,
  matrix: Matrix3x3,
  options?: {
    bearingX?: number;
    bearingY?: number;
    offsetX26?: number;
    offsetY26?: number;
  }
): { bitmap: Bitmap; bearingX: number; bearingY: number }
```

### shearBitmapX / shearBitmapY

Shear a bitmap horizontally or vertically (synthetic italic without paths).

```typescript
function shearBitmapX(
  bitmap: Bitmap,
  amount: number,
  options?: BitmapTransformOptions
): { bitmap: Bitmap; bearingX: number; bearingY: number }

function shearBitmapY(
  bitmap: Bitmap,
  amount: number,
  options?: BitmapTransformOptions
): { bitmap: Bitmap; bearingX: number; bearingY: number }
```

### measureRasterGlyph

Measure ascent/descent from a rasterized bitmap.

```typescript
function measureRasterGlyph(
  bitmap: Bitmap,
  bearingX: number,
  bearingY: number
): { ascent: number; descent: number }
```

### expandRasterMetrics

Expand raster metrics to account for blur, border, and shadow.

```typescript
function expandRasterMetrics(
  metrics: RasterMetrics,
  options: RasterEffectOptions
): RasterMetrics & {
  padLeft: number;
  padRight: number;
  padTop: number;
  padBottom: number;
}
```

### convertBitmap

Convert bitmap between pixel modes.

```typescript
function convertBitmap(bitmap: Bitmap, targetMode: PixelMode): Bitmap
```

Supported conversions:
- Gray ↔ Mono (threshold at 128)
- Gray → LCD / LCD_V
- Mono → LCD / LCD_V
- LCD / LCD_V → Gray (average RGB channels)

A matching target mode returns the input bitmap. An unsupported pair returns
a zero-filled bitmap in the target mode. Use `bitmapToRGBA` for an RGBA pixel
array, or `bitmapToGray` to extract alpha from an RGBA bitmap.

### blendBitmap

Add source coverage to destination coverage with an opacity multiplier.

```typescript
function blendBitmap(
  dst: Bitmap,
  src: Bitmap,
  x: number,
  y: number,
  opacity: number
): void
```

For two Gray bitmaps, this updates each overlapping destination pixel to
`Math.min(255, Math.floor(dst + src * opacity))`. The operation clamps opacity
to [0, 1]. Use `compositeBitmaps` for Porter-Duff over on grayscale coverage.

### copyBitmap

Create a deep copy of a bitmap.

```typescript
function copyBitmap(bitmap: Bitmap): Bitmap
```

### resizeBitmap

Resize bitmap using nearest-neighbor interpolation.

```typescript
function resizeBitmap(
  bitmap: Bitmap,
  newWidth: number,
  newHeight: number
): Bitmap
```

## Blur Filters

### blurBitmap

Apply blur filter to a bitmap in-place.

```typescript
function blurBitmap(
  bitmap: Bitmap,
  radius: number,
  type?: "gaussian" | "box"
): Bitmap
```

The default type is `"gaussian"`. Mono inputs return a new Gray bitmap and preserve the source. Other inputs are modified and returned. Both filters weight RGBA color by alpha so fully transparent pixels contribute no color.

### gaussianBlur

Gaussian blur using separable 2-pass algorithm.

```typescript
function gaussianBlur(bitmap: Bitmap, radius: number): Bitmap
```

Applies a Gaussian kernel horizontally and then vertically. Mono inputs return a new Gray bitmap and preserve the source. Other inputs are modified and returned.

### boxBlur

Box blur using running sum for O(1) per pixel.

```typescript
function boxBlur(bitmap: Bitmap, radius: number): Bitmap
```

Uses a running sum to apply a uniform kernel in constant time per pixel. Mono inputs return a new Gray bitmap and preserve the source. Other inputs are modified and returned.

### createGaussianKernel

Generate 1D Gaussian kernel weights.

```typescript
function createGaussianKernel(radius: number): Float32Array
```

For a positive radius, the kernel samples integer offsets from
`-Math.ceil(2 * radius)` through `Math.ceil(2 * radius)`. The radius is the
standard deviation. The sampled weights are normalized to sum to 1. A radius
of zero or less returns one weight of 1.

## Gradient Fill

### Types

```typescript
interface GradientColorStop {
  offset: number;  // 0.0 to 1.0
  color: [number, number, number, number];  // RGBA 0-255
}

interface LinearGradient {
  type: "linear";
  x0: number;      // Start X coordinate
  y0: number;      // Start Y coordinate
  x1: number;      // End X coordinate
  y1: number;      // End Y coordinate
  stops: GradientColorStop[];
}

interface RadialGradient {
  type: "radial";
  cx: number;      // Center X coordinate
  cy: number;      // Center Y coordinate
  radius: number;  // Gradient radius
  stops: GradientColorStop[];
}

type Gradient = LinearGradient | RadialGradient;
```

### rasterizePathWithGradient

Rasterize a path with gradient fill.

```typescript
function rasterizePathWithGradient(
  path: GlyphPath,
  gradient: Gradient,
  options: RasterizeOptions
): Bitmap
```

Rasterizes the path to get a coverage mask, then fills it with the specified gradient. Returns an RGBA bitmap where the alpha channel is modulated by the coverage and gradient opacity.

`flipY` defaults to `false` for this function. Set `flipY: true` to draw a Y-up outline in a Y-down bitmap.

### createGradientBitmap

Create a bitmap filled with gradient.

```typescript
function createGradientBitmap(
  width: number,
  height: number,
  gradient: Gradient
): Bitmap
```

Creates an RGBA bitmap filled with the specified gradient pattern (no path mask).

### interpolateGradient

Get interpolated color at position in gradient.

```typescript
function interpolateGradient(
  gradient: Gradient,
  x: number,
  y: number
): [number, number, number, number]
```

Computes the RGBA color at pixel coordinates `(x, y)` within the gradient. For linear gradients, projects the point onto the gradient line. For radial gradients, computes distance from center. Clamps to [0,1] range and interpolates between color stops. Editing the returned color leaves the gradient stops unchanged.

## Synthetic Effects

### obliquePath

Apply oblique (slant/italic) transformation to a path.

```typescript
function obliquePath(path: GlyphPath, slant: number): GlyphPath
```

Creates fake italic by slanting the glyph. The `slant` parameter is the tangent of the slant angle (0.2 ≈ 12 degrees, typical italic).

Transform: `x' = x + y * slant`, `y' = y`

### emboldenPath

Embolden (make bolder) a path by offsetting the outline.

```typescript
function emboldenPath(path: GlyphPath, strength: number): GlyphPath
```

Creates fake bold by offsetting each contour outward. The `strength` parameter is the offset in font units (positive = bolder, negative = thinner).

### condensePath

Apply horizontal scaling to a path.

```typescript
function condensePath(path: GlyphPath, factor: number): GlyphPath
```

Scales the glyph horizontally. Use `factor < 1` for narrower (condensed) glyphs, `factor > 1` for wider (expanded) glyphs.

Transform: `x' = x * factor`, `y' = y`

### Affine transforms

Apply a 2D affine matrix with the public path builder.

```typescript
import { path as buildPath } from "text-shaper";

const transformed = buildPath(path).matrix([1, 0, 0.2, 1, 0, 0]).toPath();
```

## Exact Bounding Box

### BBox

```typescript
interface BBox {
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}
```

### getExactBounds

Calculate exact bounding box for a path including bezier extrema.

```typescript
function getExactBounds(path: GlyphPath): BBox | null
```

Unlike simple bounds that only consider control points, this finds the actual extrema of bezier curves by solving for where the derivative equals zero.

## Cascade Blur

High-performance blur for large radii using pyramid scaling algorithm.

### cascadeBlur

Apply blur with independent X and Y radii using cascade algorithm.

```typescript
function cascadeBlur(
  bitmap: Bitmap,
  radiusX: number,
  radiusY?: number
): Bitmap
```

When omitted, `radiusY` uses `radiusX`. If both radii are zero or less, the
function returns the input bitmap.

The cascade algorithm uses a scale-down, blur, and scale-up pyramid on Gray
bitmaps and converts Mono input to Gray first. The result can be larger than
the input. LCD, LCD_V, and RGBA input use separable Gaussian blur on a copy
with the original dimensions.

### fastGaussianBlur

Gaussian blur using cascade algorithm.

```typescript
function fastGaussianBlur(bitmap: Bitmap, radius: number): Bitmap
```

Convenience wrapper for cascadeBlur with equal X/Y radii.

### adaptiveBlur

Automatically choose optimal blur algorithm based on radius.

```typescript
function adaptiveBlur(
  bitmap: Bitmap,
  radiusX: number,
  radiusY?: number  // defaults to radiusX
): Bitmap
```

When both radii are at most 3, this calls `gaussianBlur` with the two radii.
That path modifies the input in place, except that Mono input returns a new
Gray bitmap. For greater radii, this calls `cascadeBlur`. When omitted,
`radiusY` uses `radiusX`.

## Asymmetric Stroke

Generate stroked outlines with independent X and Y border widths.

### AsymmetricStrokeOptions

```typescript
interface AsymmetricStrokeOptions {
  xBorder: number;     // Horizontal stroke width in font units
  yBorder: number;     // Vertical stroke width in font units
  eps?: number;       // Curve flattening precision (default: 1)
  lineJoin?: LineJoin; // Join style: "miter" | "round" | "bevel"
  miterLimit?: number; // Miter limit for miter joins (default: 4)
}
```

### strokeAsymmetric

Generate separate outer and inner stroked paths.

```typescript
function strokeAsymmetric(
  path: GlyphPath,
  options: AsymmetricStrokeOptions
): { outer: GlyphPath; inner: GlyphPath }
```

Returns two paths: outer border (expanded outward) and inner border (contracted inward). Useful for outline effects where you need separate control over each border.

### strokeAsymmetricCombined

Generate combined stroked path (outer - inner hole).

```typescript
function strokeAsymmetricCombined(
  path: GlyphPath,
  options: AsymmetricStrokeOptions
): GlyphPath
```

Returns a single path representing the stroke region (outer contour with inner as a hole). When filled, produces a hollow stroke effect. With nonzero fill, the rasterizers count shared coverage from overlapping borders once.

### strokeUniform

Convenience function for uniform stroke width.

```typescript
function strokeUniform(
  path: GlyphPath,
  border: number,
  options?: Omit<AsymmetricStrokeOptions, "xBorder" | "yBorder">
): { outer: GlyphPath; inner: GlyphPath }
```

The function uses the same border width on both axes and returns the
outer and inner paths.

```typescript
import { strokeUniform } from "text-shaper";

const { outer, inner } = strokeUniform(path, 2, {
  lineJoin: "miter",
  miterLimit: 3
});
```

## Bitmap Compositing

Operations for combining and manipulating bitmaps.

### addBitmaps

Add source bitmap values to destination (additive blend).

```typescript
function addBitmaps(
  dst: Bitmap,
  src: Bitmap,
  srcX?: number,
  srcY?: number
): void
```

Result: `dst = clamp(dst + src, 0, 255)`. Modifies dst in place.

### mulBitmaps

Multiply source and destination bitmap values.

```typescript
function mulBitmaps(
  dst: Bitmap,
  src: Bitmap,
  srcX?: number,
  srcY?: number
): void
```

Result: `dst = (dst * src) / 255`. Used for masking operations.

### subBitmaps

Subtract source from destination (subtractive blend).

```typescript
function subBitmaps(
  dst: Bitmap,
  src: Bitmap,
  srcX?: number,
  srcY?: number
): void
```

Result: `dst = clamp(dst - src, 0, 255)`. Used for outline effects.

### subtractBitmap

Alias for `subBitmaps`.

```typescript
function subtractBitmap(
  dst: Bitmap,
  src: Bitmap,
  srcX?: number,
  srcY?: number
): void
```

### compositeBitmaps

Porter-Duff "over" compositing.

```typescript
function compositeBitmaps(
  dst: Bitmap,
  src: Bitmap,
  srcX?: number,
  srcY?: number
): void
```

Result: `dst = src + dst * (1 - src_alpha)`. Standard alpha blending.

### maxBitmaps

Maximum of source and destination values.

```typescript
function maxBitmaps(
  dst: Bitmap,
  src: Bitmap,
  srcX?: number,
  srcY?: number
): void
```

Result: `dst = max(dst, src)`. Useful for combining coverage masks.

### shiftBitmap

Shift bitmap by integer pixel offset.

```typescript
function shiftBitmap(
  bitmap: Bitmap,
  dx: number,
  dy: number
): Bitmap
```

Returns new bitmap shifted by (dx, dy) pixels.

### padBitmap

Add padding around a bitmap.

```typescript
function padBitmap(
  bitmap: Bitmap,
  padLeft: number,
  padTop: number,
  padRight: number,
  padBottom: number
): Bitmap
```

Returns new bitmap with specified padding on each side.

```typescript
import { padBitmap } from "text-shaper";

// Add 1 px on the left, 2 px at the top, 3 px on the right and 4 px at the bottom.
const padded = padBitmap(bitmap, 1, 2, 3, 4);
```

### expandToFit

Expand bitmap to fit both source and destination at given offset.

```typescript
function expandToFit(
  dst: Bitmap,
  src: Bitmap,
  srcX: number,
  srcY: number
): {
  expanded: Bitmap;
  dstOffsetX: number;
  dstOffsetY: number;
  srcOffsetX: number;
  srcOffsetY: number;
}
```

Creates a new bitmap large enough to contain both dst and src at the specified position, returning offsets for positioning both.

### fixOutline

Remove glyph interior from an outline bitmap.

```typescript
function fixOutline(
  outlineBitmap: Bitmap,
  glyphBitmap: Bitmap,
  glyphX?: number,
  glyphY?: number,
  threshold?: number
): void
```

For grayscale bitmaps, this sets the matching outline pixels to zero where glyph coverage is at or above `threshold`. The default threshold is 128.

```typescript
import { createBitmap, fixOutline } from "text-shaper";

const outline = createBitmap(3, 1);
outline.buffer.fill(200);
const glyph = createBitmap(3, 1);
glyph.buffer.set([127, 128, 129]);
fixOutline(outline, glyph);
// outline.buffer contains [200, 0, 0].
```

### fixOutlineBitmap

Alias for `fixOutline`.

```typescript
function fixOutlineBitmap(
  outlineBitmap: Bitmap,
  glyphBitmap: Bitmap,
  glyphX?: number,
  glyphY?: number,
  threshold?: number
): void
```
