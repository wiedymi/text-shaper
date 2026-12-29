# Variable Fonts

Variable fonts allow a single font file to contain multiple stylistic variations along design axes like weight, width, slant, and optical size.

## Checking for Variable Font Support

```typescript
import { Font } from "text-shaper";

const font = await Font.fromFile("inter-variable.ttf");

if (font.isVariable) {
  console.log("Variable font detected");
  console.log("Axes:", font.fvar?.axes);
}
```

## Available Axes

Each axis has a tag (4-byte identifier) and a value range:

```typescript
import { tagToString } from "text-shaper";

const axes = font.fvar?.axes;

axes?.forEach(axis => {
  console.log(`${tagToString(axis.tag)}: ${axis.minValue} - ${axis.maxValue} (default: ${axis.defaultValue})`);
});

// Example output for Inter Variable:
// opsz: 14 - 32 (default: 14)
// wght: 100 - 900 (default: 400)
```

Common registered axes:
- `wght` - Weight (thin to black)
- `wdth` - Width (condensed to expanded)
- `ital` - Italic
- `slnt` - Slant angle
- `opsz` - Optical size

## Creating Faces with Variations

Use the `Face` class to create an instance with specific axis values:

```typescript
import { Font, Face, tag } from "text-shaper";

const font = await Font.fromFile("variable.ttf");

// Using object notation (simpler)
const boldFace = new Face(font, { wght: 700 });
const boldCondensedFace = new Face(font, { wght: 700, wdth: 75 });

// Using array notation (explicit)
const face = new Face(font, [
  { tag: tag("wght"), value: 700 },
  { tag: tag("wdth"), value: 100 },
  { tag: tag("opsz"), value: 14 }
]);
```

## Shaping with Variable Fonts

```typescript
import { Font, Face, UnicodeBuffer, shape } from "text-shaper";

const font = await Font.fromFile("roboto-flex.ttf");

// Create different weight variations
const lightFace = new Face(font, { wght: 300 });
const regularFace = new Face(font, { wght: 400 });
const boldFace = new Face(font, { wght: 700 });

const buffer = new UnicodeBuffer().addStr("Hello");

// Shape with different weights
const lightResult = shape(lightFace, buffer);
const regularResult = shape(regularFace, buffer);
const boldResult = shape(boldFace, buffer);
```

### Changing an axis on an existing face

Shape the text again after changing an axis. A font can switch glyphs at a weight threshold, adjust kerning, or move a mark relative to its base. Pass the updated `Face` to `shape` so the layout rules and the glyph widths use the same coordinates.

```typescript
const face = new Face(font, { wght: 400 });
const prices = new UnicodeBuffer().addStr("$12.50");
const regular = shape(face, prices);

face.setVariations({ wght: 900 });
const heavy = shape(face, prices);
```

`setVariations` keeps the values of axes you omit. To restore an axis, pass its `defaultValue` from `face.axes`. To restore all defaults, use `new Face(font)`.

### Variable mark positioning

A variable font can move the two points that connect a mark to a base glyph
or another mark. Rounding those points separately can shift the mark by one
font unit compared with rounding their difference.

- `MarkRounding.PerAnchor` is the default. It matches the anchor rounding in [HarfBuzz 12](https://github.com/harfbuzz/harfbuzz/blob/12.0.0/src/OT/Layout/GPOS/AnchorFormat3.hh).
- `MarkRounding.PerAttachment` keeps both adjustments fractional until subtraction. Use it to match [HarfBuzz 15](https://github.com/harfbuzz/harfbuzz/blob/15.0.0/src/OT/Layout/GPOS/AnchorFormat3.hh) on these marks.

```typescript
import { Face, Font, MarkRounding, UnicodeBuffer, shape } from "text-shaper";

const font = await Font.fromFile("NotoSansArabic-Variable.ttf");
const face = new Face(font, { wght: 300 });
const result = shape(face, new UnicodeBuffer().addStr("بِ"), {
  script: "arab",
  direction: "rtl",
  markRounding: MarkRounding.PerAttachment,
});
console.log(result.positions.map(p => p.yOffset)); // [-198, -23, 0]
```

With the same font file and the default setting, the offsets are
`[-199, -24, 0]`. This option only affects variable mark attachments.
It leaves glyph selection, advance widths and kerning unchanged.

## Reading Face Properties

```typescript
const face = new Face(font, { wght: 600, wdth: 90 });

// Get all axes
console.log(face.axes);  // VariationAxis[]

// Get normalized coordinates (in range [-1, 1])
console.log(face.normalizedCoords);  // number[]

// Get specific axis value
const weight = face.getAxisValue("wght");  // 600
const width = face.getAxisValue("wdth");   // 90

// Get glyph advance width (includes HVAR delta)
const glyphId = font.glyphIdForChar("H");
const advance = face.advanceWidth(glyphId);
```

## Advanced Variations

The font determines which changes apply at each setting.

- `Face` normalizes axis values, applies the font’s optional `avar` mapping, and rounds the result to [OpenType’s 2.14 fixed-point format](https://learn.microsoft.com/en-us/typography/opentype/spec/otvaroverview#coordinate-scales-and-normalization). Each step in that format is 1/16,384.
- GSUB and GPOS can replace feature lookups using [`FeatureVariations`](https://learn.microsoft.com/en-us/typography/opentype/spec/chapter2#feature-variations). The first supported matching record wins. Axis range endpoints are inclusive.
- HVAR adjusts advance widths. GPOS can use variation data from GDEF to change glyph placement, pair spacing and mark attachment points.
- The `gvar` table stores outline changes for variable TrueType fonts.

```typescript
const font = await Font.fromFile("variable.ttf");

// Check for variation tables
console.log("HVAR:", font.hvar ? "present" : "absent");
console.log("GVAR:", font.gvar ? "present" : "absent");

// Create face with multiple axes
const face = new Face(font, {
  wght: 650,
  wdth: 95,
  opsz: 18,
  slnt: -5
});

const glyphId = font.glyphIdForChar("g");
const advance = face.advanceWidth(glyphId);  // adjusted by HVAR
```

## Practical Example: Dynamic Typography

```typescript
import { Font, Face, UnicodeBuffer, shape } from "text-shaper";

const font = await Font.fromFile("inter-variable.ttf");

// Function to shape text at different weights
function shapeAtWeight(text: string, weight: number) {
  const face = new Face(font, { wght: weight });
  const buffer = new UnicodeBuffer().addStr(text);
  return shape(face, buffer);
}

// Generate headings at different weights
const heading1 = shapeAtWeight("Main Title", 800);
const heading2 = shapeAtWeight("Subtitle", 600);
const body = shapeAtWeight("Body text", 400);

// Responsive typography: adjust weight based on size
function getOptimalWeight(fontSize: number): number {
  // Lighter weights for larger sizes
  if (fontSize >= 48) return 500;
  if (fontSize >= 24) return 600;
  return 400;
}

const fontSizePx = 32;
const opticalSizePt = fontSizePx * 72 / 96; // Convert CSS pixels to points
const dynamicFace = new Face(font, {
  wght: getOptimalWeight(fontSizePx),
  opsz: opticalSizePt
});
```

## Animation Example

```typescript
// Animate weight from 300 to 800
async function animateWeight(text: string, duration: number) {
  const font = await Font.fromFile("variable.ttf");
  const buffer = new UnicodeBuffer().addStr(text);

  const startWeight = 300;
  const endWeight = 800;
  const steps = 60;

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const weight = startWeight + (endWeight - startWeight) * t;

    const face = new Face(font, { wght: weight });
    const result = shape(face, buffer);

    // Render result...
    if (i < steps) await Bun.sleep(duration / steps);
  }
}
```

## Performance Notes

- Creating a `Face` is lightweight - it only stores axis values and calculates normalized coordinates
- Shaping caches lookups, so repeated shaping with the same face is fast
- HVAR/GVAR interpolation happens on-demand during glyph metric and outline queries
- Reuse `Face` instances when possible to benefit from internal caching
