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

  /** OpenType language system tag. Use null for the default. Omit to use buffer.language. */
  language?: string | null;

  /** Text direction: "ltr" or "rtl" */
  direction?: "ltr" | "rtl";

  /** OpenType features to enable/disable */
  features?: ShapeFeature[];

  /** How to round variable mark positions */
  markRounding?: MarkRounding;
}
```

Omit `script` to use `buffer.script`. Common (`Zyyy`, the buffer default),
Inherited (`Zinh`), and Unknown (`Zzzz`) select a script from the text.
A short OpenType tag such as `"lao"` uses the same shaping rules as `"lao "`.
Set the direction separately for right-to-left text. OpenType pair positioning
follows that direction, with the rightmost glyph first in a right-to-left pair.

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

The shape plan determines which lookups to apply during shaping. GSUB can
use script stages. The plan arrays list the lookups in application order.
See [Shape Plans](../advanced/shape-plan.md#feature-order).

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

These are the baseline features for horizontal text. Script-specific plans
can change them. For example, Khmer uses `clig` and disables `liga` by
default. Set the buffer direction to `Direction.TTB` or `Direction.BTT`
for the vertical defaults.

With `vert` enabled, vertical runs use the font's `vert` substitutions and
positioning. If neither table defines `vert`, they use encoded vertical
punctuation forms when available. A variation selector uses the code point of
the selected punctuation form for the font's variation lookup.

For a sequence of Unicode decimal digits on both sides of U+2044 FRACTION
SLASH, the shaper uses the available `frac` feature or the `numr` and `dnom`
pair. These features can select glyphs and adjust their positions. Use
`feature("frac", true)` to enable `frac` across the entire run, including
ordinary slashes if the font supports them. To turn off automatic fraction
shaping, disable `frac`, `numr` and `dnom`.

**GSUB (Substitution)**
- `rvrn` - Required variation alternates
- `ccmp` - Glyph composition/decomposition
- `locl` - Localized forms
- `rlig` - Required ligatures
- `rclt` - Required contextual alternates
- `calt` - Contextual alternates
- `clig` - Contextual ligatures in horizontal text
- `liga` - Standard ligatures
- `ltra` and `ltrm` - Directional forms in horizontal left-to-right text
- `rtla` - Directional alternates in horizontal right-to-left text
- `rtlm` - Font mirroring for glyphs without an available Unicode mirror in horizontal right-to-left text

**GPOS (Positioning)**
- `kern` - Kerning
- `curs` - Cursive attachment in horizontal text
- `dist` - Distance adjustments in horizontal text
- `abvm` - Above-base mark positioning
- `blwm` - Below-base mark positioning
- `mark` - Mark positioning
- `mkmk` - Mark-to-mark positioning

## AAT Morphing

When a font has `morx` and no `GSUB`, the shaper uses the `morx` substitutions.
For horizontal `morx` runs, `kerx` takes precedence over `GPOS` when the shaper
can apply its horizontal positioning subtables. `GPOS` can position the glyphs
when the font has no `kerx` pairs or uses unsupported `kerx` positioning.

For example, Apple Color Emoji on macOS uses `morx` to compose the flag below.

```typescript
import { Font, shape, UnicodeBuffer } from "text-shaper";

const emojiFont = await Font.fromFile("/System/Library/Fonts/Apple Color Emoji.ttc");
const flag = shape(emojiFont, new UnicodeBuffer().addStr("🇺🇸"));
```

## Fallback Positioning

The shaper can apply fallback positioning when the shaping plan has no GPOS
lookups or when horizontal `morx` shaping selects `kerx`. A font can have a
GPOS table that supplies no lookups for the current run.

- For horizontal kerning, the shaper uses pair data from `kerx` if the font has
  that table. Otherwise, it uses the legacy `kern` table.
- For basic mark attachment, the shaper uses Unicode combining classes and
  font metrics. The shaper skips this step for fonts with `kerx`, Thai and Lao
  runs shaped by `morx`, and horizontal Tibetan and Gurmukhi runs shaped by
  `morx`. The glyph outlines in these `morx` runs provide the mark placement.

Pass `feature("kern", false)` or `feature("mark", false)` to `shape` or
`shapeInto` to disable the respective fallback step. In Latin text, nonspacing marks that the
font classifies as marks keep a zero advance when mark positioning is disabled,
in both horizontal and vertical runs.
In horizontal Cham, Siddham, Sundanese, and Tai Tham OpenType shaping, GDEF
mark glyphs start with zero advance. Mark attachment keeps any advance adjustments made by earlier GPOS
lookups.

For a custom pipeline, apply the helpers to unpositioned glyph data whose
advances already contain the nominal widths from the font.

```typescript
import {
  applyFallbackKerning, applyFallbackMarkPositioning, type Font, type GlyphBuffer
} from "text-shaper";

const positionLeftToRight = (font: Font, glyphs: GlyphBuffer) => {
  const { infos, positions } = glyphs;
  applyFallbackKerning(font, infos, positions);
  if (!font.kerx) applyFallbackMarkPositioning(font, infos, positions);
};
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
