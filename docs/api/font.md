# Font API

## Font Class

The `Font` class represents a loaded font file with lazy-loaded tables.

### Static Methods

#### `Font.load(buffer: ArrayBuffer, options?: FontLoadOptions): Font`

Load an uncompressed TTF, OTF, or TTC from an ArrayBuffer.

```typescript
const buffer = await fetch("font.ttf").then(r => r.arrayBuffer());
const font = Font.load(buffer);
```

For TrueType Collections (`.ttc`), pass `collectionIndex` to select a subfont.

#### `Font.loadAsync(buffer: ArrayBuffer, options?: FontLoadOptions): Promise<Font>`

Use this method for WOFF2 or uncompressed fonts. `fromURL` and `fromFile` also decode WOFF2. WOFF1 is unsupported.

Pass `collectionIndex` to select a face from a WOFF2 collection. Index zero selects the first face and is the default. This option also works with `fromURL` and `fromFile`.

```typescript
import { Font } from "text-shaper";

const data = await fetch("/font.woff2").then(response => response.arrayBuffer());
const font = await Font.loadAsync(data);
```

#### `Font.fromURL(url: string, options?: FontLoadOptions): Promise<Font>`

Load a font from a URL (works in browsers, Bun, and Node.js with fetch).

```typescript
const font = await Font.fromURL("https://example.com/font.ttf");
```

#### `Font.fromFile(path: string, options?: FontLoadOptions): Promise<Font>`

Load a font from a file path (Bun only).

```typescript
const font = await Font.fromFile("./fonts/font.ttf");
```

#### `Font.collection(buffer: ArrayBuffer): FontCollection | null`

Create a collection helper from an uncompressed TrueType Collection.

```typescript
const buffer = await fetch("fonts.ttc").then(r => r.arrayBuffer());
const collection = Font.collection(buffer);
if (collection) {
  const names = collection.names();
  const font = collection.get(0);
}
```

### FontLoadOptions

```typescript
interface FontLoadOptions {
  /** Tables to parse eagerly (default: lazy) */
  eagerTables?: Tag[];
  /** Collection face index for TTC and WOFF2 (default: 0) */
  collectionIndex?: number;
}
```

### FontCollection

```typescript
interface CollectionFaceName {
  index: number;
  fullName?: string;
  family?: string;
  subfamily?: string;
  postScriptName?: string;
}

declare class FontCollection {
  readonly count: number;
  get(index: number, options?: FontLoadOptions): Font;
  names(): CollectionFaceName[];
}
```

### Properties

#### Basic Metrics

- `numGlyphs: number` - Number of glyphs in the font
- `unitsPerEm: number` - Font units per em
- `ascender: number` - Typographic ascender
- `descender: number` - Typographic descender
- `lineGap: number` - Line gap

#### Font Type Checks

- `isTrueType: boolean` - Is this a TrueType font (vs CFF)?
- `isCFF: boolean` - Is this a CFF font?
- `isVariable: boolean` - Is this a variable font?
- `hasOpenTypeLayout: boolean` - `true` if the font contains `GSUB` or `GPOS`.
- `hasAATLayout: boolean` - `true` if the font contains `morx` or `kerx`.
- `isColorFont: boolean` - Is this a color font?
- `hasHinting: boolean` - Does this font have TrueType hinting?

### Methods

#### Table Access

**`hasTable(tag: Tag): boolean`**

Check if font has a specific table.

```typescript
if (font.hasTable(Tags.GSUB)) {
  // Font has substitution table
}
```

**`getTableRecord(tag: Tag): TableRecord | undefined`**

Get table record metadata.

**`getTableReader(tag: Tag): Reader | null`**

Get a binary reader for a table.

**`listTables(): string[]`**

List all table tags in the font.

```typescript
const tables = font.listTables();
// ["head", "hhea", "maxp", "cmap", "glyf", "loca", ...]
```

#### Character Mapping

**`glyphId(codepoint: number): GlyphId`**

Get glyph ID for a Unicode codepoint.

```typescript
const glyphId = font.glyphId(0x0041); // 'A'
```

**`glyphIdForChar(char: string): GlyphId`**

Get glyph ID for a character.

```typescript
const glyphId = font.glyphIdForChar("A");
```

#### Metrics

**`advanceWidth(glyphId: GlyphId): number`**

Get advance width for a glyph.

**`leftSideBearing(glyphId: GlyphId): number`**

Get left side bearing for a glyph.

#### Outline Access

**`getGlyph(glyphId: GlyphId): Glyph | null`**

Get raw glyph data from the TrueType outline table. The glyph can be simple, composite, or empty.

**`getGlyphContours(glyphId: GlyphId): Contour[] | null`**

Get flattened contours for a glyph (resolves composites, works for TrueType and CFF).

```typescript
const contours = font.getGlyphContours(glyphId);
if (contours) {
  for (const contour of contours) {
    for (const point of contour) {
      console.log(point.x, point.y, point.onCurve);
    }
  }
}
```

**`getGlyphBounds(glyphId: GlyphId): {xMin, yMin, xMax, yMax} | null`**

Get the bounds stored in the glyph record for TrueType. For CFF and CFF2, the method computes the bounds from the outline points.

**`getGlyphContoursAndBounds(glyphId: GlyphId)`**

Get `{ contours, bounds }` in one call, or `null` if the font cannot supply contours. For TrueType composites, the method computes the bounds from the flattened contours. An empty composite has null bounds.

**`getGlyphContoursWithVariation(glyphId: GlyphId, axisCoords: number[]): Contour[] | null`**

Get contours for a glyph with variation applied. Use normalized coordinates in `fvar` axis order. A `Face` converts user values for you.

```typescript
import { Face } from "text-shaper";

const face = new Face(font, { wght: 500 });
const contours = font.getGlyphContoursWithVariation(glyphId, face.normalizedCoords);
```

### Table Getters

Table getters parse and cache tables. Parsing is lazy by default. Pass `eagerTables` to parse selected tables during loading. A getter returns `null` when an optional table is absent and throws when its required table is missing.

#### Required Tables

- `head: HeadTable` - Font header
- `maxp: MaxpTable` - Maximum profile
- `hhea: HheaTable` - Horizontal header
- `hmtx: HmtxTable` - Horizontal metrics
- `cmap: CmapTable` - Character to glyph mapping

#### OpenType Layout Tables

- `gdef: GdefTable | null` - Glyph definition
- `gsub: GsubTable | null` - Glyph substitution
- `gpos: GposTable | null` - Glyph positioning
- `kern: KernTable | null` - Legacy kerning
- `base: BaseTable | null` - Baseline data
- `jstf: JstfTable | null` - Justification
- `math: MathTable | null` - Math typesetting

#### Variable Font Tables

- `fvar: FvarTable | null` - Font variations
- `hvar: HvarTable | null` - Horizontal metrics variations
- `vvar: VvarTable | null` - Vertical metrics variations
- `gvar: GvarTable | null` - Glyph variations
- `avar: AvarTable | null` - Axis variations
- `mvar: MvarTable | null` - Metrics variations

#### Vertical Layout Tables

- `vhea: VheaTable | null` - Vertical header
- `vmtx: VmtxTable | null` - Vertical metrics
- `vorg: VorgTable | null` - Vertical origin

#### Color Font Tables

- `colr: ColrTable | null` - Color layered glyphs
- `cpal: CpalTable | null` - Color palettes
- `svg: SvgTable | null` - SVG glyphs
- `sbix: SbixTable | null` - Apple bitmap glyphs
- `cbdt: CbdtTable | null` - Google bitmap data
- `cblc: CblcTable | null` - Google bitmap location

#### AAT Tables

- `morx: MorxTable | null` - Extended morphing
- `kerx: KerxTable | null` - Extended kerning
- `trak: TrakTable | null` - Tracking
- `feat: FeatTable | null` - Feature names

#### Outline Tables

- `loca: LocaTable | null` - Glyph location (TrueType)
- `glyf: GlyfTable | null` - Glyph data (TrueType)
- `cff: CffTable | null` - Compact Font Format
- `cff2: Cff2Table | null` - CFF2 outlines for static and variable fonts

#### Hinting Tables

- `fpgm: FpgmTable | null` - Font program
- `prep: PrepTable | null` - Control value program
- `cvtTable: CvtTable | null` - Control value table
- `gasp: GaspTable | null` - Grid-fitting and scan-conversion

#### Other Tables

- `os2: Os2Table | null` - OS/2 and Windows metrics
- `name: NameTable | null` - Naming table
- `post: PostTable | null` - PostScript information
- `stat: StatTable | null` - Style attributes for static and variable fonts

## Face Class

The `Face` class represents a specific instance of a variable font with applied variation settings. For non-variable fonts, it simply wraps the Font.

### Constructor

```typescript
new Face(font: Font, variations?: Record<string, number> | Variation[])
```

Create a face with optional variation settings.

```typescript
const face = new Face(font, { wght: 700, wdth: 100 });
```

### Methods

**`setVariations(variations: Record<string, number> | Variation[]): void`**

Set variation axis values.

```typescript
face.setVariations({ wght: 600, wdth: 75 });
```

**`getAxisValue(axisTag: Tag | string): number | null`**

Get current value for an axis.

```typescript
const weight = face.getAxisValue("wght");
```

**`advanceWidth(glyphId: GlyphId): number`**

Get the advance width for a glyph with variation deltas. TrueType fonts without
`HVAR` use `gvar` phantom points, which store changes to the glyph metrics. For a
composite, `USE_MY_METRICS` can select a component as the source of those points.

**`leftSideBearing(glyphId: GlyphId): number`**

Get left side bearing for a glyph, including variation deltas.
When `HVAR` supplies a left-bearing map, `Face` uses that map. Otherwise,
variable TrueType outlines use the first `gvar` phantom point as the glyph
origin. A composite can inherit that point from its metrics component.

### Properties

- `font: Font` - The underlying font
- `normalizedCoords: number[]` - Normalized axis coordinates (-1 to 1)
- `isVariable: boolean` - Whether this is a variable font instance
- `axes: VariationAxis[]` - Available variation axes

### Delegated Properties

These properties delegate to the underlying font:

- `numGlyphs: number`
- `unitsPerEm: number`
- `ascender: number`
- `descender: number`
- `lineGap: number`
- `glyphId(codepoint: number): GlyphId`
- `glyphIdForChar(char: string): GlyphId`
- `hasTable(tag: Tag): boolean`

Table accessors:
- `gdef`, `gsub`, `gpos`, `kern`, `morx`, `cmap`, `hmtx`, `hhea`

### Helper Function

**`createFace(font: Font, variations?: Record<string, number> | Variation[]): Face`**

Create a face from a font with optional variations.

```typescript
const face = createFace(font, { wght: 700 });
```
