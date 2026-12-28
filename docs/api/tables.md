# Font Tables Reference

This document provides a brief overview of major OpenType and AAT font tables supported by TextShaper.

## Required Tables

### HeadTable

Font header containing basic metadata.

**Key Fields:**
- `unitsPerEm: number` - Font design units per em
- `flags: number` - Font flags
- `created: bigint` - Creation time in seconds since 1904-01-01 UTC
- `modified: bigint` - Last modification time in seconds since 1904-01-01 UTC
- `xMin, yMin, xMax, yMax: number` - Font bounding box
- `indexToLocFormat: number` - Format of loca table (0 or 1)

### MaxpTable

Maximum profile defining resource limits.

Both versions expose the glyph count in `numGlyphs`. CFF and CFF2 fonts use version 0.5. The version 1.0 (TrueType) table also includes resource limits.

**Version 1.0 fields:**
- `maxPoints: number` - Max points in non-composite glyph
- `maxContours: number` - Max contours in non-composite glyph

### HheaTable

Horizontal header with typographic metrics.

**Key Fields:**
- `ascender: number` - Typographic ascender
- `descender: number` - Typographic descender
- `lineGap: number` - Line gap
- `advanceWidthMax: number` - Maximum advance width
- `numberOfHMetrics: number` - Number of hMetric entries

### HmtxTable

Horizontal metrics for each glyph.

**Access via:**
```typescript
const advance = font.advanceWidth(glyphId);
const lsb = font.leftSideBearing(glyphId);
```

### CmapTable

Character to glyph mapping.

**Access via:**
```typescript
const glyphId = font.glyphId(0x0041); // Unicode codepoint
const byChar = font.glyphIdForChar("A"); // Character
```

To resize a format 4 subtable in memory, replace its segment arrays and set
`segCount` to the new number of segments. The selected Unicode view of a
Windows Symbol or Macintosh subtable shares those edits with the raw subtable.

## OpenType Layout Tables

### GdefTable

Glyph definition table classifying glyphs.

**Glyph Classes:**
- Base - Base character
- Ligature - Ligature glyph
- Mark - Non-spacing mark
- Component - Component of ligature

**Features:**
- Glyph class definitions
- Attachment points
- Ligature caret positions
- Mark attachment classes

### GsubTable

Glyph substitution table for character-to-glyph transformations.

**Lookup Types:**
1. Single - One-to-one substitution
2. Multiple - One-to-many substitution
3. Alternate - One-to-one from alternatives
4. Ligature - Many-to-one substitution
5. Context - Context-dependent substitution
6. Chaining Context - Extended context substitution
7. Extension - Extension mechanism
8. Reverse Chaining Single - Replace one glyph in context. Scan from the logical end of the run to its start.

**Common Features:**
- `liga` - Standard ligatures (fi, fl)
- `calt` - Contextual alternates
- `ccmp` - Glyph composition/decomposition
- `smcp` - Small capitals
- `swsh` - Swash forms

### GposTable

Glyph positioning table for layout adjustments.

**Lookup Types:**
1. Single - Adjust single glyph position
2. Pair - Adjust glyph pair (kerning)
3. Cursive - Cursive attachment
4. MarkToBase - Attach mark to base
5. MarkToLigature - Attach mark to ligature
6. MarkToMark - Attach mark to mark
7. Context - Context-dependent positioning
8. Chaining Context - Extended context positioning
9. Extension - Extension mechanism

**Common Features:**
- `kern` - Kerning
- `mark` - Mark positioning
- `mkmk` - Mark-to-mark positioning
- `curs` - Cursive attachment

### KernTable

Legacy kerning table (pre-OpenType).

**Access via:**
```typescript
import { getKernValue } from "text-shaper";

const kern = font.kern && getKernValue(font.kern, font.glyphIdForChar("A"), font.glyphIdForChar("V"));
```

## Variable Font Tables

### FvarTable

Font variations defining variation axes.

**Key Fields:**
- `axes: VariationAxis[]` - List of variation axes
- `instances: NamedInstance[]` - Named instances

**VariationAxis:**
```typescript
interface VariationAxis {
  tag: Tag;           // Axis tag (e.g., 'wght', 'wdth')
  minValue: number;   // Minimum value
  defaultValue: number; // Default value
  maxValue: number;   // Maximum value
  flags: number;      // Axis flags
  axisNameId: number; // Name table identifier
}
```

### GvarTable

Glyph variations for outline adjustments.

**Usage:**
```typescript
const contours = font.getGlyphContoursWithVariation(glyphId, normalizedCoords);
```

### HvarTable

Horizontal metrics variations.

**Features:**
- Advance width deltas
- Left side bearing deltas

**Access via Face:**
```typescript
const face = new Face(font, { wght: 700 });
const advance = face.advanceWidth(glyphId); // Includes HVAR delta
```

### AvarTable

Axis variations for non-linear axis mappings.

Remaps already normalized coordinates for each axis. `Face` first normalizes user values using the axis ranges in `fvar`, then applies the optional `avar` segment maps.

### MvarTable

Read a font-wide adjustment with `getMetricDelta(mvar, valueTag, face.normalizedCoords)`.

- `hasc`, `hdsc`, and `hlgp` target the OS/2 fields `sTypoAscender`, `sTypoDescender`, and `sTypoLineGap`.
- Other OS/2 adjustments include cap height, x-height, and subscript and superscript metrics.
- `undo` and `unds` target the PostScript underline position and thickness.
- `gsp0` through `gsp9` target each numbered `gasp` range's `maxPPEM`. The final range has no adjustment.

Use a constant from `MvarTags` or pass a four-character tag such as `tag("gsp4")`.
See the [OpenType MVAR value tags](https://learn.microsoft.com/en-us/typography/opentype/spec/mvar#value-tags) for the full list.

## Vertical Layout Tables

### VheaTable

Vertical header (vertical writing systems).

**Key Fields:**
- `ascender: number` - Vertical ascender
- `descender: number` - Vertical descender
- `lineGap: number` - Vertical line gap
- `yMaxExtent: number` - `max(tsb + (yMax - yMin))`, where `tsb` is the glyph's top side bearing.
- `numberOfVMetrics: number` - Number of vMetric entries

### VmtxTable

Vertical metrics for each glyph.

### VorgTable

Vertical origin for CJK fonts.

## Color Font Tables

### ColrTable

Color layered glyphs (COLRv0 and COLRv1).

**Features:**
- Simple color layers (v0)
- Gradient fills (v1)
- Transformations (v1)
- Compositing modes (v1)

Read the COLRv1 paint first, then fall back to COLRv0 layers when the glyph has no paint.

`getClipBox` returns a clip box for an integer glyph ID covered by the clip list,
or `null` if there is no match.

```typescript
import { getColorLayers, getColorPaint } from "text-shaper";

const colr = font.colr;
const paint = colr ? getColorPaint(colr, glyphId) : null;
const layers = colr && !paint ? getColorLayers(colr, glyphId) : null;
```

### CpalTable

Color palettes for COLR table.

**Access:**
```typescript
import { getColor } from "text-shaper";

const color = font.cpal && getColor(font.cpal, 0, 0);
// Returns { red, green, blue, alpha }
```

### SvgTable

SVG glyphs embedded in the font. `getSvgDocument` returns a document for an
integer glyph ID covered by the SVG table, or `null` if there is no match.

**Access:**
```typescript
import { hasSvgGlyph, getSvgDocument } from "text-shaper";

if (font.svg && hasSvgGlyph(font.svg, glyphId)) {
  const svg = getSvgDocument(font.svg, glyphId);
}
```

### SbixTable

Apple bitmap glyphs with alpha channel.

**Features:**
- PNG, JPEG, TIFF formats
- Multiple PPEM sizes
- Dupe glyph handling

**Access:**
```typescript
import { hasGlyphBitmap, getSbixGlyphBitmap } from "text-shaper";

const bitmap = font.sbix && getSbixGlyphBitmap(font.sbix, glyphId, 48);
```

### CBDT/CBLC Tables

Google color bitmap format.

**Features:**
- Multiple bitmap formats
- Embedded bitmaps at various sizes

## AAT Tables

### MorxTable

Extended morphing (Apple Advanced Typography).

**Subtable Types:**
- Rearrangement - Reorder glyphs
- Contextual - Context-dependent substitution
- Ligature - Ligature formation
- Non-contextual - Simple substitution
- Insertion - Insert glyphs

**Usage:**
```typescript
// Automatically applied if GSUB not present
const shaped = shape(font, buffer);
```

### KerxTable

Extended kerning (AAT).

`getKerxValue` reads horizontal kerning along the line of text from formats 0, 2, and 6. These formats store ordered pairs, class arrays, and indexed arrays, respectively.

The parser reads the format 1 state table header only and skips format 4 control-point positioning subtables.

### TrakTable

Tracking (letter spacing) adjustments.

**Access:**
```typescript
import { applyTracking } from "text-shaper";

const advances = glyphBuffer.positions.map(pos => pos.xAdvance);
if (font.trak) applyTracking(font.trak, advances, 12);
```

### FeatTable

List the features in `feat` or look up a feature by its AAT type.
Use the feature's name ID to read its label from the `name` table.

```typescript
import { FeatureType, getAatFeature, getAllFeatures, getNameById } from "text-shaper";

const features = font.feat ? getAllFeatures(font.feat) : [];
const ligatures = font.feat && getAatFeature(font.feat, FeatureType.Ligatures);
const label = font.name && ligatures ? getNameById(font.name, ligatures.nameId) : null;
```

## Outline Tables

### LocaTable

Glyph location table for TrueType outlines.

Maps glyph IDs to offsets in the glyf table.

### GlyfTable

Glyph data for TrueType outlines.

**Glyph Types:**
- Simple - Direct outline data with zero or more contours
- Composite - Outline built from component glyphs
- Empty - No glyph data, as with many space glyphs

**Access:**
```typescript
const contours = font.getGlyphContours(glyphId);
const bounds = font.getGlyphBounds(glyphId);
```

### CFF / CFF2 Tables

Compact Font Format (PostScript outlines).

- CFF - Static fonts
- CFF2 - Static and variable fonts

**Access:**
```typescript
const contours = font.getGlyphContours(glyphId); // Works with CFF, CFF2, and TrueType
```

## Hinting Tables

### FpgmTable

Font program executed once per font.

### PrepTable

TrueType control value program. TextShaper runs it when it prepares hinting.
A change in size, scale, render mode or hinting target can require a new run,
including a switch between monochrome and grayscale at the same size.

### CvtTable

Control value table with values used by instructions.

### GaspTable

Grid-fitting and scan-conversion procedure.

Defines which size ranges use hinting vs. smoothing.

## Other Tables

### Os2Table

OS/2 and Windows metrics.

Some version 0 tables end after the character range. For those tables, `Font.os2`
uses the typographic line metrics from `hhea` when available. The Windows ascent
and descent are zero. The standalone `parseOs2(reader)` sets all five
missing values to zero.

**Key Fields:**
- Weight class
- Width class
- Type flags
- Strikeout position (`yStrikeoutPosition`) and size (`yStrikeoutSize`)
- Unicode ranges
- Code page ranges

### NameTable

Naming table with human-readable strings.

**Name IDs:**
- 0: Copyright
- 1: Font family
- 2: Subfamily
- 4: Full name
- 6: PostScript name
- 16: Typographic family
- 17: Typographic subfamily

### PostTable

PostScript information.

**Features:**
- Glyph names in versions 1.0, 2.0, and 2.5. In versions 2.0 and 2.5, `glyphNameIndex` contains the resolved name indices. Version 2.0 can also contain custom names.
- Italic angle
- Underline position (`underlinePosition`) and thickness (`underlineThickness`)
- Fixed pitch flag

### StatTable

Style attributes for static and variable fonts.

**Features:**
- Axis records
- Axis values
- Elidable axis value names

**Usage:**
```typescript
import { getAxisRecord, tag } from "text-shaper";

const weightAxis = font.stat && getAxisRecord(font.stat, tag("wght"));
```

`matchAxisValue` includes both ends of a finite format 2 range and treats
the two OpenType sentinel values as unbounded ends. The parsed range fields
retain their original 16.16 values.

## Table Access Pattern

Tables load lazily by default. To parse selected tables when loading the font, pass `eagerTables` in the load options.

```typescript
// Table is parsed on first access
const gdef = font.gdef; // Parses GDEF table

// Subsequent accesses use cached value
const gdef2 = font.gdef; // Returns cached table

// Check for table presence
if (font.hasTable(Tags.GSUB)) {
  const gsub = font.gsub;
}
```

GSUB and GPOS read the script directory first. Shaping decodes the language systems for the script it selects. Reading `font.gsub?.scriptList.scripts` or `font.gpos?.scriptList.scripts` decodes the remaining scripts and returns the full editable array. A malformed script can therefore throw when a caller first selects it or reads the array.

Keep the font bytes intact while the font is in use. The standalone `parseScriptList` function still reads all script records immediately.

For mark-to-base, mark-to-ligature and mark-to-mark positioning, GPOS checks the size of the mark record list when it opens the subtable. It reads an anchor when a matching mark needs it. Accessing `markRecords` reads the remaining anchors and returns the editable array. An invalid anchor can throw at either point. The standalone `parseMarkArray` parser still reads all anchors immediately.
