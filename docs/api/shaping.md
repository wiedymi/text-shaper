# Shaping API

## shape()

The main text shaping function. Converts text to positioned glyphs using OpenType and AAT features.

```typescript
function shape(
  fontLike: Font | Face,
  buffer: UnicodeBuffer,
  options?: ShapeOptions
): GlyphBuffer
```

### Parameters

- `fontLike` - Either a `Font` or `Face` instance. Use `Face` for variable fonts.
- `buffer` - `UnicodeBuffer` containing the text to shape
- `options` - Optional shaping options

### ShapeOptions

```typescript
interface ShapeOptions {
  /** Script tag (e.g., "arab", "latn") */
  script?: string;

  /** OpenType language system tag, e.g., "ENG " or "ARA " */
  language?: string | null;

  /** Text direction: "ltr" or "rtl" */
  direction?: "ltr" | "rtl";

  /** OpenType features to enable/disable */
  features?: ShapeFeature[];

  /** How to round variable mark positions */
  markRounding?: MarkRounding;
}
```

By default, `MarkRounding.PerAnchor` rounds each anchor first. Use
`MarkRounding.PerAttachment` to round their difference once. This setting applies
to each call to `shape` or `shapeInto`. See [variable mark positioning](../guide/variable-fonts.md#variable-mark-positioning).

### ShapeFeature

```typescript
interface ShapeFeature {
  tag: Tag;      // Feature tag (e.g., tag("liga"))
  enabled: boolean;  // true to enable, false to disable
}
```

### Basic Usage

```typescript
import { Font, UnicodeBuffer, shape } from "text-shaper";

const font = await Font.fromFile("font.ttf");
const buffer = new UnicodeBuffer();
buffer.addStr("Hello World");

const shaped = shape(font, buffer);

for (const { info, position } of shaped) {
  console.log(`Glyph ${info.glyphId}: advance ${position.xAdvance}`);
}
```

### With Options

```typescript
import { shape, tag } from "text-shaper";

const shaped = shape(font, buffer, {
  script: "arab",
  language: "ARA ",
  direction: "rtl",
  features: [
    { tag: tag("liga"), enabled: false }, // Disable ligatures
    { tag: tag("calt"), enabled: true }   // Enable contextual alternates
  ]
});
```

### Variable Fonts

Use `Face` for variable font instances:

```typescript
import { Font, Face, UnicodeBuffer, shape } from "text-shaper";

const font = await Font.fromFile("variable.ttf");
const face = new Face(font, { wght: 700, wdth: 100 });

const buffer = new UnicodeBuffer();
buffer.addStr("Variable");

const shaped = shape(face, buffer);
```

### Complex Scripts

The shaper automatically detects and handles complex scripts:

**Arabic**
```typescript
buffer.addStr("مرحبا");
buffer.setScript("arab");
buffer.setDirection(Direction.RTL);
const shaped = shape(font, buffer, { direction: "rtl" });
```

**Indic (Devanagari)**
```typescript
buffer.addStr("नमस्ते");
buffer.setScript("deva");
const shaped = shape(font, buffer, { script: "deva" });
```

**Thai**
```typescript
buffer.addStr("สวัสดี");
buffer.setScript("thai");
const shaped = shape(font, buffer, { script: "thai" });
```

**Korean (Hangul)**
```typescript
buffer.addStr("안녕하세요");
buffer.setScript("hang");
const shaped = shape(font, buffer, { script: "hang" });
```

## Shape Plan

The shape plan determines which lookups to apply during shaping. Plans are cached for performance.

### ShapePlan Interface

```typescript
interface ShapePlan {
  script: Tag;
  language: Tag | null;
  direction: "ltr" | "rtl";
  gsubLookups: Array<{ index: number; lookup: AnyGsubLookup }>;
  gposLookups: Array<{ index: number; lookup: AnyGposLookup }>;
}
```

### createShapePlan()

Manually create a shape plan (usually not needed, as `shape()` handles this).

```typescript
function createShapePlan(
  font: Font,
  script: string,
  language: string | null,
  direction: "ltr" | "rtl",
  features?: ShapeFeature[],
  axisCoords?: number[] | null
): ShapePlan
```

### getOrCreateShapePlan()

Get or create a cached shape plan.

```typescript
function getOrCreateShapePlan(
  font: Font,
  script: string,
  language: string | null,
  direction: "ltr" | "rtl",
  userFeatures?: ShapeFeature[],
  axisCoords?: number[] | null
): ShapePlan
```

## Feature Helpers

Convenient functions for common OpenType features.

### Ligatures

```typescript
import { shape, standardLigatures, discretionaryLigatures } from "text-shaper";

const shaped = shape(font, buffer, {
  features: [standardLigatures(true)] // Enable standard ligatures
});
```

### Small Caps

```typescript
import { shape, smallCaps } from "text-shaper";

const shaped = shape(font, buffer, {
  features: [smallCaps(true)]
});
```

### Kerning

```typescript
import { shape, kerning } from "text-shaper";

const shaped = shape(font, buffer, {
  features: [kerning(false)] // Disable kerning
});
```

### Number Styles

```typescript
import { shape, oldstyleFigures, tabularFigures } from "text-shaper";

const shaped = shape(font, buffer, {
  features: [oldstyleFigures(true), tabularFigures(true)]
});
```

### Stylistic Sets

```typescript
import { shape, stylisticSet } from "text-shaper";

const shaped = shape(font, buffer, {
  features: [stylisticSet(1, true)] // Enable stylistic set 1
});
```

### Combining Features

```typescript
import { shape, combineFeatures, smallCaps, kerning, standardLigatures } from "text-shaper";

const shaped = shape(font, buffer, {
  features: combineFeatures(
    smallCaps(true),
    kerning(true),
    standardLigatures(true)
  )
});
```

## Default Features

These are the baseline features. Script-specific plans can change them. For example, Khmer uses `clig` and disables `liga` by default.

**GSUB (Substitution)**
- `ccmp` - Glyph composition/decomposition
- `locl` - Localized forms
- `rlig` - Required ligatures
- `rclt` - Required contextual alternates
- `calt` - Contextual alternates
- `liga` - Standard ligatures

**GPOS (Positioning)**
- `kern` - Kerning
- `mark` - Mark positioning
- `mkmk` - Mark-to-mark positioning

## AAT Morphing

For fonts with Apple Advanced Typography (AAT) tables, the shaper automatically falls back to `morx` if no OpenType layout is present.

```typescript
// Automatically uses morx if available and GSUB/GPOS not present
const shaped = shape(font, buffer);
```

## Fallback Positioning

When GPOS is not available, the shaper applies fallback positioning:

1. **Fallback Kerning** - Uses legacy `kern` table if present
2. **Fallback Mark Positioning** - Uses Unicode combining classes for basic mark attachment

```typescript
import { applyFallbackKerning, applyFallbackMarkPositioning } from "text-shaper";

// These are called automatically when GPOS is not available
// Can also be called manually for custom workflows
const { infos, positions } = glyphBuffer;
applyFallbackKerning(font, infos, positions);
applyFallbackMarkPositioning(font, infos, positions);
```

## Unicode segmentation

Use `splitGraphemes(text)` and `countGraphemes(text)` for user-perceived characters.
They follow the [Unicode 17 default grapheme rules](https://www.unicode.org/reports/tr29/tr29-47.html).
Some boundaries change for Myanmar, Balinese and emoji sequences. Recompute saved
grapheme offsets when updating existing documents.

`splitWords` keeps the original behavior. Use `splitUnicodeWords` to opt in to
Unicode 17 word boundaries. Both omit whitespace-only segments. Neither function
uses a dictionary for languages that require one.

```ts
import { splitGraphemes, splitUnicodeWords } from "text-shaper";

splitGraphemes("a\u0301🇹🇭"); // ["á", "🇹🇭"]
splitUnicodeWords("A:B 3.14"); // ["A:B", "3.14"]
```

For lower-level access, `getUnicodeWordBreakProperty(codepoint)` returns a word
class. `findUnicodeWordBoundaries(codepoints)` includes whitespace and returns
code point offsets, including zero and the end for nonempty input.
`findGraphemeBoundaries(codepoints)` returns the end offset of each cluster.
