# Unicode

A code point is a Unicode value. A grapheme cluster is a group of code points that a reader usually sees as one character. A glyph is a shape in a font. These counts can differ.

## Bidirectional Text (UAX #9)

Use `detectDirection` for the base direction. `getEmbeddings` returns levels and paragraph ranges. `getVisualOrder` returns indices for display. The levels, ranges, and visual order use UTF-16 offsets, like JavaScript string indices. A supplementary code point has two levels with the same value.

```typescript
import { detectDirection, Direction, getEmbeddings, getVisualOrder } from "text-shaper";

const text = "Hello שלום";
const base = detectDirection(text);
const result = getEmbeddings(text, base);
console.log(base === Direction.LTR, result.paragraphs);
console.log(getVisualOrder(text, result));
```

The lower-level `processBidi(infos, baseDirection)` takes a `GlyphInfo[]` and returns `{ infos, levels }`. Keep glyph positions in sync if you change the order. For multiple scripts, see [Complex Scripts](./complex-scripts.md).

## Text Normalization

Use the built-in `String.normalize` to convert a string to NFC, NFD, NFKC, or NFKD. The library also exposes helpers for individual code points and glyph data.

```typescript
import { decompose, getCombiningClass, normalize, NormalizationMode, type GlyphInfo } from "text-shaper";

console.log("e\u0301".normalize("NFC")); // é
console.log(decompose(0x00e9), getCombiningClass(0x0301));

function decomposeGlyphs(infos: GlyphInfo[]) {
  return normalize(infos, NormalizationMode.Decompose);
}
```

The glyph helpers support reversible decompositions with marks from the Combining Diacritical Marks block (U+0300–U+036F). `Compose` combines supported pairs once. For example, `A` and a combining acute accent become a single `Á`. The result keeps the base glyph’s ID, cluster and mask. `Auto` uses the same behavior as `Decompose`. `None` returns the original array.

For full Unicode normalization, call `String.normalize` before shaping. This lets the font map the resulting code points to glyph IDs.

## Line Breaking (UAX #14)

`analyzeLineBreaks` returns break opportunities and character classes. To fit text into a given width, also measure the advances of the shaped glyphs.

Use the original text for line analysis when shaping can merge characters or change their order. `analyzeLineBreaksForGlyphs` reads one code point per glyph in array order. A flag ligature, for example, retains only the first of its two regional indicators.

```typescript
import { analyzeLineBreaks } from "text-shaper";

const { breaks, classes } = analyzeLineBreaks("First line\nSecond line");
console.log(breaks, classes);
```

## Text Segmentation (UAX #29)

Use `splitGraphemes` and `splitUnicodeWords` for the Unicode 17 default rules. Pass an array of code points to the lower-level boundary functions. A JavaScript string index counts UTF-16 units, so an emoji can occupy two indices.

```typescript
import {
  countGraphemes, splitGraphemes, splitUnicodeWords,
  findGraphemeBoundaries, findUnicodeWordBoundaries
} from "text-shaper";

const text = "A:B 3.14 👋🏽";
const points = Array.from(text, char => char.codePointAt(0)!);
console.log(countGraphemes(text), splitGraphemes(text));
console.log(splitUnicodeWords(text)); // ["A:B", "3.14", "👋🏽"]
console.log(findGraphemeBoundaries(points).boundaries);
console.log(findUnicodeWordBoundaries(points).boundaries);
```

For the original word boundary behavior, use `splitWords` or `findWordBoundaries`.

### Sentence Segmentation

Use the runtime's `Intl.Segmenter` for sentences and the string locale methods for case conversion.

```typescript
const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
for (const { segment } of sentences.segment("Hi! How are you?")) {
  console.log(segment.toLocaleUpperCase("en"));
}
```

## Script Detection

A script run groups adjacent characters. Run offsets count code points. Convert the script to its OpenType tag before selecting font features.

```typescript
import { getScriptRuns, getScriptTag, getScriptDirection } from "text-shaper";

const text = "Hello مرحبا";
const chars = Array.from(text);
for (const { script, start, end } of getScriptRuns(text)) {
  const run = chars.slice(start, end).join("");
  console.log(run, script, getScriptTag(script), getScriptDirection(script));
}
```

## Character Properties

Use `getScript`, `isRTL`, and `isLTR` with code points. `getCharType` takes a character. JavaScript Unicode property escapes can check general categories.

```typescript
import { getScript, isRTL, getCharType } from "text-shaper";

const char = "ش";
const point = char.codePointAt(0)!;
console.log(getScript(point), isRTL(point), getCharType(char));
console.log(/\p{Letter}/u.test(char));
```
