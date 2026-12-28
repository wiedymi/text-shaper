# Buffer API

## UnicodeBuffer

Input buffer for text to be shaped. Holds Unicode codepoints with associated properties.

### Constructor

```typescript
const buffer = new UnicodeBuffer();
```

### Methods

#### Adding Text

The first cluster defaults to zero. Later calls continue from the last cluster
plus one. Pass an explicit cluster, including zero, to set a new starting index.
Each Unicode code point uses one index.

**`addStr(text: string, startCluster?: number): this`**

Add a string to the buffer.

```typescript
buffer.addStr("Hello World");
```

**`addCodepoints(codepoints: number[], startCluster?: number): this`**

Add codepoints directly.

```typescript
buffer.addCodepoints([0x48, 0x65, 0x6c, 0x6c, 0x6f]);
```

**`addCodepoint(codepoint: number, cluster?: number): this`**

Add a single codepoint.

```typescript
buffer.addCodepoint(0x0041); // 'A'
```

#### Configuration

**`setDirection(direction: Direction): this`**

Set text direction.

```typescript
import { Direction } from "text-shaper";

buffer.setDirection(Direction.RTL); // Right-to-left
buffer.setDirection(Direction.LTR); // Left-to-right (default)
buffer.setDirection(Direction.TTB); // Top-to-bottom
buffer.setDirection(Direction.BTT); // Bottom-to-top
```

For vertical text, `shape` and `shapeInto` select vertical forms by default.
Apply both offsets when drawing each glyph. Then move down by the magnitude of
`yAdvance`, which is negative in font coordinates. Bottom-to-top runs return
the graphemes in reverse order. Marks stay with their base.

If the font lacks vertical metrics, the shaper uses the horizontal line
height. It subtracts the descender from the ascender, using the `OS/2`
typographic metrics when `USE_TYPO_METRICS` is set and the `hhea` metrics
otherwise. For a varied face it also applies any `MVAR` adjustments to those
metrics. Passing `direction: "ltr"` or `direction: "rtl"` to the shaper
overrides the buffer direction.

`breakIntoLines` measures horizontal widths. It keeps glyphs from reordered
source clusters on the same line. It also keeps each horizontal mark with its
base, for both OpenType and fallback positioning.
Supply the nominal space glyph ID to prefer breaks at word boundaries.
If a separator between words overflows and no earlier word break fits,
the line keeps the overflowing U+0020 spaces with zero advance. This avoids
a line containing only the separator. The original buffer stays unchanged.
Trailing spaces at the end of the input keep their widths.
The wrapper follows Unicode rules for retained source spaces, including
em spaces, thin spaces, and tabs. A break after an em space or tab also
keeps any following combining marks on that line when the Unicode rules
treat them as part of the same sequence. Glyphs inserted by AAT also
contribute to line widths. If the font has no space glyph, pass `0` to
keep that preference for spaces in the source text.

When `justify` changes a space advance, it keeps the relative positions of
glyphs within the same cluster. Word and letter spacing preserve horizontal
mark attachments across clusters. Kashida spacing uses only
joining gaps outside those attachment spans.

**`setScript(script: string): this`**

Use an OpenType script tag such as `latn` or `arab`.

```typescript
buffer.setScript("arab");
```

**`setLanguage(language: string | null): this`**

Set language (OpenType language system tag, e.g., 'ENG ', 'ARA ').

```typescript
buffer.setLanguage("ENG ");
```

**`setClusterLevel(level: ClusterLevel): this`**

Set cluster level for glyph-character mapping.

```typescript
import { ClusterLevel } from "text-shaper";

buffer.setClusterLevel(ClusterLevel.MonotoneGraphemes);
```

**`setFlags(flags: BufferFlags): this`**

Set buffer flags.

By default, shaping hides default-ignorable characters such as U+2060 WORD
JOINER with a zero-advance space glyph. If the font has no space glyph,
shaping removes the hidden glyph. `PreserveDefaultIgnorables` keeps its
original visibility. `RemoveDefaultIgnorables` removes hidden glyphs even
when the font has a space glyph. A variation selector can select a glyph for
its base through cmap. A non-default mapping can select a variant even when the
font has no nominal glyph for the base. Fallback decomposition keeps an encoded
pair together. Script mark reordering carries a selector along with its mark.
If GSUB or AAT changes the glyph for a default-ignorable character, the glyph
stays visible in all three modes, even if a later substitution restores its
original glyph ID. Other unmatched selectors are removed after substitution. Selectors at the
start of the source follow the buffer flags even when layout changes their order.

```typescript
import { BufferFlags } from "text-shaper";

buffer.setFlags(BufferFlags.BeginningOfText | BufferFlags.EndOfText);
```

**`setPreContext(text: string): this`**

Set pre-context string (text before the buffer for contextual shaping).

```typescript
buffer.setPreContext("pre");
```

**`setPostContext(text: string): this`**

Set post-context string (text after the buffer for contextual shaping).

```typescript
buffer.setPostContext("post");
```

#### Buffer Management

**`clear(): this`**

Clear the buffer.

```typescript
buffer.clear();
```

**`toGlyphInfos(): GlyphInfo[]`**

Copy the code points and cluster indices into new glyph records. Each
record starts with `glyphId` and `mask` set to zero.

### Properties

- `codepoints: number[]` - Codepoints to shape
- `clusters: number[]` - Cluster indices
- `preContext: number[]` - Pre-context codepoints
- `postContext: number[]` - Post-context codepoints
- `length: number` - Number of codepoints
- `direction: Direction` - Text direction
- `script: string` - Script tag
- `language: string | null` - Language tag
- `clusterLevel: ClusterLevel` - Cluster level
- `flags: BufferFlags` - Buffer flags

### Enums

**Direction**

```typescript
enum Direction {
  Invalid = 0,
  LTR = 4,      // Left-to-right
  RTL = 5,      // Right-to-left
  TTB = 6,      // Top-to-bottom
  BTT = 7       // Bottom-to-top
}
```

**ClusterLevel**

```typescript
enum ClusterLevel {
  MonotoneGraphemes = 0,
  MonotoneCharacters = 1,
  Characters = 2
}
```

**BufferFlags**

```typescript
enum BufferFlags {
  Default = 0x0,
  BeginningOfText = 0x1,
  EndOfText = 0x2,
  PreserveDefaultIgnorables = 0x4,
  RemoveDefaultIgnorables = 0x8,
  DoNotInsertDottedCircle = 0x10
}
```

## GlyphBuffer

Output buffer containing shaped glyphs. Result of the shaping process.

### Static Methods

**`GlyphBuffer.withCapacity(capacity: number): GlyphBuffer`**

Create an empty buffer. The capacity argument is a hint. The buffer
allocates glyph storage when it first needs it.

```typescript
const buffer = GlyphBuffer.withCapacity(100);
```

### Properties

- `infos: GlyphInfo[]` - Glyph information array
- `positions: GlyphPosition[]` - Glyph position array
- `direction: Direction` - Direction used during shaping
- `script: string` - Requested script tag. Keeps automatic tags such as `Zyyy`.
- `language: string | null` - Requested OpenType language system tag, or `null` for the default.
- `length: number` - Number of glyphs

### Methods

#### Buffer Initialization

**`initFromInfos(infos: GlyphInfo[]): void`**

Initialize from glyph infos (positions zeroed).

#### Glyph Manipulation

**`setAdvance(index: number, xAdvance: number, yAdvance?: number): void`**

Set advance width for a glyph.

**`addOffset(index: number, xOffset: number, yOffset: number): void`**

Add offset to a glyph position.

**`replaceGlyph(index: number, glyphId: GlyphId): void`**

Replace glyph at index.

**`insertGlyph(index: number, info: GlyphInfo, position: GlyphPosition): void`**

Insert glyph at index.

**`removeRange(start: number, end: number): void`**

Remove glyphs in range [start, end).

**`mergeClusters(start: number, end: number): void`**

Merge clusters from start to end (inclusive).

#### Buffer Transformation

**`reverse(): void`**

Reverse glyph order (for RTL).

**`reverseRange(start: number, end: number): void`**

Reverse range [start, end).

#### Output

**`getTotalAdvance(): {x: number, y: number}`**

Get the sum of the signed X and Y advances in font units.

```typescript
const advance = glyphBuffer.getTotalAdvance();
console.log(`X advance: ${advance.x}, Y advance: ${advance.y}`);
```

**`serialize(): string`**

Serialize numeric glyph IDs in HarfBuzz text syntax. To read a nonempty run
in HarfBuzz, use unsigned 32-bit integers for glyph IDs and clusters, and
signed 32-bit integers for positions. The output keeps fractional positions
from operations such as justification.

```typescript
const str = glyphBuffer.serialize();
// "[65=0+640|66=1+600|67=2+580]"
```

**`glyphIds(): GlyphId[]`**

Get glyph IDs as array.

**`clusters(): number[]`**

Get clusters as array.

#### Iteration

The buffer is iterable:

```typescript
for (const { info, position } of glyphBuffer) {
  console.log(info.glyphId, position.xAdvance);
}
```

### Types

**GlyphInfo**

```typescript
interface GlyphInfo {
  glyphId: GlyphId;
  cluster: number;
  mask: number;
  codepoint: number; // Code point associated with this glyph
}
```

Shaping can replace or add code points. For example, shaping `e\u0301` can
produce one glyph with code point `é`. Use `cluster` to map the glyph back to
the input.

**GlyphPosition**

Line copies from `breakIntoLines` retain the mark attachments for later
justification.

```typescript
interface GlyphPosition {
  xAdvance: number;
  yAdvance: number;
  xOffset: number;
  yOffset: number;
}
```
