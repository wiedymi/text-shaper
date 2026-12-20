# Complex Scripts

Use a font that covers the text and set the script and direction for each run. A run is a span of text with the same shaping settings. Script support varies by font and feature. See [benchmark output checks](../benchmarks.md) for comparisons with HarfBuzz.

## Arabic

Arabic requires joining forms based on context (isolated, initial, medial, final):

```typescript
import { Font, UnicodeBuffer, shape, Direction } from "text-shaper";

const font = await Font.fromFile("noto-sans-arabic.ttf");

const buffer = new UnicodeBuffer()
  .addStr("مرحبا")  // "Hello" in Arabic
  .setScript("arab")
  .setDirection(Direction.RTL);

const result = shape(font, buffer);
```

The Arabic shaper automatically:
1. Applies joining logic to select correct glyph forms
2. Handles contextual substitutions via GSUB
3. Positions marks (diacritics) via GPOS
4. Processes ligatures (lam-alef combinations)

```typescript
// Example with diacritics
const textWithMarks = new UnicodeBuffer()
  .addStr("مَرْحَبًا")  // with vowel marks
  .setScript("arab")
  .setDirection(Direction.RTL);

const shaped = shape(font, textWithMarks);

// Access shaped glyphs
for (const [i, info] of shaped.infos.entries()) {
  const pos = shaped.positions[i];
  console.log(info.glyphId, pos.xOffset, pos.yOffset);
}
```

## Hebrew

Hebrew is RTL with combining marks positioned above and below base characters:

```typescript
const buffer = new UnicodeBuffer()
  .addStr("שלום")  // "Shalom"
  .setScript("hebr")
  .setDirection(Direction.RTL);

const result = shape(font, buffer);
```

## Indic Scripts

Indic scripts (Devanagari, Bengali, Tamil, Telugu, etc.) require complex reordering:

```typescript
// Devanagari
const devanagari = new UnicodeBuffer()
  .addStr("नमस्ते")  // "Namaste"
  .setScript("deva")
  .setDirection(Direction.LTR);

const result = shape(font, devanagari);

// Bengali
const bengali = new UnicodeBuffer()
  .addStr("হ্যালো")  // "Hello"
  .setScript("beng")
  .setDirection(Direction.LTR);

// Tamil
const tamil = new UnicodeBuffer()
  .addStr("வணக்கம்")  // "Vanakkam"
  .setScript("taml")
  .setDirection(Direction.LTR);
```

The Indic shaper groups syllables and reorders vowels and consonants. Some conjuncts and half-forms can differ from HarfBuzz. Check the result with your own text and font.

## Thai and Lao

Thai and Lao leading vowels stay in visual order. When the shaper splits Sara Am, it places the upper mark before the tone mark.

```typescript
const thai = new UnicodeBuffer()
  .addStr("สวัสดี")  // "Hello" in Thai
  .setScript("thai")
  .setDirection(Direction.LTR);

const lao = new UnicodeBuffer()
  .addStr("ສະບາຍດີ")  // "Hello" in Lao
  .setScript("lao ")
  .setDirection(Direction.LTR);

const thaiResult = shape(font, thai);
const laoResult = shape(font, lao);
```

## Khmer

Khmer requires complex coeng (subscript) reordering:

```typescript
const khmer = new UnicodeBuffer()
  .addStr("ជំរាបសួរ")  // "Hello" in Khmer
  .setScript("khmr")
  .setDirection(Direction.LTR);

const result = shape(font, khmer);
```

## Myanmar (Burmese)

Myanmar uses complex kinzi and medial reordering:

```typescript
const myanmar = new UnicodeBuffer()
  .addStr("မင်္ဂလာပါ")  // "Hello" in Burmese
  .setScript("mymr")
  .setDirection(Direction.LTR);

const result = shape(font, myanmar);
```

## Hangul (Korean)

Hangul characters can be composed from Jamo components:

```typescript
const hangul = new UnicodeBuffer()
  .addStr("안녕하세요")  // "Hello" in Korean
  .setScript("hang")
  .setDirection(Direction.LTR);

const result = shape(font, hangul);
```

TextShaper normalizes Hangul syllables and applies OpenType features for proper spacing.

## Universal Shaping Engine (USE)

TextShaper has a Universal Shaping Engine (USE) for additional scripts. Coverage varies across scripts and fonts.

- Javanese, Balinese, Sundanese
- Tibetan, Mongolian
- New Tai Lue, Tai Tham
- Chakma, Sharada
- And many more

```typescript
const javanese = new UnicodeBuffer()
  .addStr("ꦲꦭꦺꦴ")  // Javanese text
  .setScript("java")
  .setDirection(Direction.LTR);

const result = shape(font, javanese);
```

USE automatically:
1. Identifies syllable boundaries
2. Reorders characters based on category
3. Applies substitutions and positioning
4. Handles marks and modifiers

## Script Detection

TextShaper can automatically detect scripts:

```typescript
import { detectScript, getScriptRuns, Script } from "text-shaper";

// Detect dominant script
const script = detectScript("مرحبا");
console.log(script);  // Script.Arabic

// Get all script runs in mixed text
const text = "Hello مرحبا שלום";
const runs = getScriptRuns(text);

runs.forEach(run => {
  console.log(`${run.script}: "${Array.from(text).slice(run.start, run.end).join("")}"`);
});

// Output:
// Latn: "Hello "
// Arab: "مرحبا "
// Hebr: "שלום"
```

## Mixed Direction Text

Use `getEmbeddings` to find the level of each character. Odd levels indicate right-to-left text. Shape each directional run in logical order. Use the visual order to place the runs.

```typescript
import { getEmbeddings, getVisualOrder } from "text-shaper";

const text = "Hello עברית مرحبا world";
const bidi = getEmbeddings(text);
console.log(bidi.levels, getVisualOrder(text, bidi));
```

## Complex Features

Access OpenType features explicitly:

```typescript
import { Direction, UnicodeBuffer, feature, shape } from "text-shaper";

// Enable specific features
const buffer = new UnicodeBuffer()
  .addStr("مرحبا")
  .setScript("arab")
  .setDirection(Direction.RTL);

const result = shape(font, buffer, {
  features: [feature("liga"), feature("calt"), feature("mset")]
});
```

Common features by script:

Arabic: `init`, `medi`, `fina`, `isol`, `liga`, `calt`, `mset`
Indic: `nukt`, `akhn`, `rphf`, `blwf`, `half`, `pstf`, `vatu`, `cjct`
Thai: `ccmp`, `liga`
Hangul: `ljmo`, `vjmo`, `tjmo`

## Practical Example: Multi-Script Document

```typescript
import { Font, UnicodeBuffer, shape, getScriptRuns, getScriptTag, getScriptDirection, Direction } from "text-shaper";

async function shapeMultiScriptText(text: string, fontPath: string) {
  const font = await Font.fromFile(fontPath);
  const runs = getScriptRuns(text);
  const results = [];

  for (const run of runs) {
    const runText = Array.from(text).slice(run.start, run.end).join("");

    // Determine direction based on script
    const direction = getScriptDirection(run.script) === "rtl"
      ? Direction.RTL
      : Direction.LTR;

    const buffer = new UnicodeBuffer()
      .addStr(runText)
      .setScript(getScriptTag(run.script))
      .setDirection(direction);

    const shaped = shape(font, buffer);
    results.push({ shaped, direction });
  }

  return results;
}

// Usage
const text = "Hello مرحبا नमस्ते";
const results = await shapeMultiScriptText(text, "noto-sans.ttf");
```

## Debugging Complex Shaping

Enable verbose output to understand shaping decisions:

```typescript
import { shape, UnicodeBuffer } from "text-shaper";

// Check the shaped glyphs
const buffer = new UnicodeBuffer()
  .addStr("नमस्ते")
  .setScript("deva");

const result = shape(font, buffer);

// Inspect glyph clusters
for (let i = 0; i < result.length; i++) {
  const { glyphId, cluster } = result.infos[i];
  const glyph = result.positions[i];
  console.log(`Cluster ${cluster}: Glyph ${glyphId} (${glyph.xAdvance}, ${glyph.yAdvance})`);
}
```

## Performance Considerations

- Complex shapers use specialized reordering algorithms optimized for each script
- Shape plan caching makes repeated shaping of the same script/language combination efficient
- For long documents, process text in paragraphs rather than entire document at once
