# OpenType Features

OpenType features control typographic refinements like ligatures, kerning, small caps, and more. TextShaper provides helper functions for common features and a flexible API for custom feature tags.

## Applying Features

Pass features to the `shape()` function:

```typescript
import { Font, shape, UnicodeBuffer, feature } from "text-shaper";

const font = await Font.fromFile("font.ttf");
const buffer = new UnicodeBuffer().addStr("Hello");

const result = shape(font, buffer, {
	features: [
		feature("liga"),  // Standard ligatures
		feature("kern"),  // Kerning
	]
});
```

## Feature Helpers

TextShaper provides helper functions for common OpenType features:

### Ligatures

```typescript
import {
	shape,
	standardLigatures,
	discretionaryLigatures,
	historicalLigatures,
	contextualAlternates
} from "text-shaper";

const result = shape(font, buffer, {
	features: [
		standardLigatures(),        // liga: fi, fl
		discretionaryLigatures(),   // dlig: ct, st
		historicalLigatures(),      // hlig
		contextualAlternates(),     // calt
	]
});
```

### Small Caps

```typescript
import {
	shape,
	smallCaps,
	capsToSmallCaps,
	petiteCaps
} from "text-shaper";

const result = shape(font, buffer, {
	features: [
		smallCaps(),          // smcp: lowercase to small caps
		capsToSmallCaps(),    // c2sc: uppercase to small caps
		petiteCaps(),         // pcap: petite caps
	]
});
```

### Number Styles

Choose a digit style and a spacing style. Use `oldstyleFigures()` or
`liningFigures()` for the digit shapes. Use `proportionalFigures()` for
different digit widths or `tabularFigures()` for equal widths.

```typescript
import { shape, oldstyleFigures, proportionalFigures } from "text-shaper";

const result = shape(font, buffer, {
	features: [
		oldstyleFigures(),         // onum
		proportionalFigures(),     // pnum
	]
});
```

### Stylistic Alternates

```typescript
import {
	shape,
	stylisticAlternates,
	stylisticSet,
	characterVariant,
	swash
} from "text-shaper";

const result = shape(font, buffer, {
	features: [
		stylisticAlternates(),     // salt
		stylisticSet(1),           // ss01
		stylisticSet(2),           // ss02
		characterVariant(1),       // cv01
		swash(),                   // swsh
	]
});
```

### Positioning

Choose the form you need from `superscript()`, `subscript()` and
`scientificInferiors()`. Each feature applies to the whole run. For example,
shape the digit `2` in a separate run to raise it and keep the surrounding
text at its normal size.

```typescript
import { shape, superscript } from "text-shaper";

const result = shape(font, buffer, {
	features: [superscript()] // sups
});
```

### Fractions

```typescript
import { shape, fractions, ordinals, slashedZero } from "text-shaper";

const result = shape(font, buffer, {
	features: [
		fractions(),               // frac: 1/2 → ½
		ordinals(),                // ordn: 1st, 2nd
		slashedZero(),             // zero: 0 with slash
	]
});
```

### Kerning

```typescript
import { shape, kerning } from "text-shaper";

const result = shape(font, buffer, {
	features: [
		kerning(),                 // kern: adjust spacing
	]
});
```

### Case-Sensitive Forms

```typescript
import { shape, caseSensitiveForms, capitalSpacing } from "text-shaper";

const result = shape(font, buffer, {
	features: [
		caseSensitiveForms(),      // case: adjust punctuation for caps
		capitalSpacing(),          // cpsp: add spacing in all caps
	]
});
```

## CJK Features

### Japanese Forms

Choose the form for the JIS edition you need when the font provides it.
Use `jis78Forms()`, `jis83Forms()`, `jis90Forms()` or `jis2004Forms()`.

```typescript
import { shape, jis90Forms } from "text-shaper";

const result = shape(font, buffer, {
	features: [jis90Forms()] // jp90
});
```

### Chinese Forms

Use `simplifiedForms()` or `traditionalForms()` to request the corresponding
glyph forms when the font provides them. The input text stays the same.

```typescript
import { shape, simplifiedForms } from "text-shaper";

const result = shape(font, buffer, {
	features: [simplifiedForms()] // smpl
});
```

### Width Variants

Choose the width you want from the forms the font provides. The helpers are
`halfWidthForms()`, `fullWidthForms()`, `proportionalWidthForms()` and
`quarterWidthForms()`.

```typescript
import { shape, halfWidthForms } from "text-shaper";

const result = shape(font, buffer, {
	features: [halfWidthForms()] // hwid
});
```

### Vertical Layout

Set the input direction for vertical advances and origins. Use the features
below when the font provides the corresponding alternate forms.

```typescript
import {
	Direction,
	shape,
	verticalForms,
	verticalAlternatesRotation,
	verticalKanaAlternates
} from "text-shaper";

const result = shape(font, buffer.setDirection(Direction.TTB), {
	features: [
		verticalForms(),                  // vert
		verticalAlternatesRotation(),     // vrt2
		verticalKanaAlternates(),         // vkna
	]
});
```

### Ruby

```typescript
import { shape, ruby } from "text-shaper";

const result = shape(font, buffer, {
	features: [
		ruby(),                    // ruby: ruby characters
	]
});
```

## Custom Features

Use the `feature()` function for any OpenType feature tag:

```typescript
import { shape, feature } from "text-shaper";

const result = shape(font, buffer, {
	features: [
		feature("liga"),           // Enable liga
		feature("dlig", true),     // Explicitly enable dlig
		feature("kern", false),    // Disable kern
	]
});
```

## Combining Features

Combine multiple features using the `combineFeatures()` helper or by passing an array:

```typescript
import {
	shape,
	standardLigatures,
	kerning,
	oldstyleFigures,
	smallCaps,
	combineFeatures
} from "text-shaper";

// Using array
const result = shape(font, buffer, {
	features: [
		standardLigatures(),
		kerning(),
		oldstyleFigures(),
		smallCaps(),
	]
});

// Using combineFeatures
const myFeatures = combineFeatures([
	standardLigatures(),
	kerning(),
	oldstyleFigures(),
]);

const result2 = shape(font, buffer, {
	features: myFeatures
});
```

## Feature Sets

Create reusable feature sets for consistent typography:

```typescript
import {
	capitalSpacing,
	caseSensitiveForms,
	liningFigures,
	shape,
	slashedZero,
	tabularFigures,
	standardLigatures,
	kerning,
	contextualAlternates
} from "text-shaper";

// Default text features
const defaultFeatures = [
	standardLigatures(),
	kerning(),
	contextualAlternates(),
];

// Heading features
const headingFeatures = [
	kerning(),
	capitalSpacing(),
	caseSensitiveForms(),
];

// Number features
const numberFeatures = [
	tabularFigures(),
	liningFigures(),
	slashedZero(),
];

// Compare feature sets on the same text
const bodyResult = shape(font, buffer, { features: defaultFeatures });
const headingResult = shape(font, buffer, { features: headingFeatures });
const numberResult = shape(font, buffer, { features: numberFeatures });
```

## Numbered Feature Tags

These numbers select feature tags such as `ss01` and `cv03`. Each setting
applies to the whole shaping run. Use the optional boolean argument to
enable or disable it.

```typescript
import { shape, stylisticSet, characterVariant } from "text-shaper";

const result = shape(font, buffer, {
	features: [
		stylisticSet(1),       // ss01
		stylisticSet(5),       // ss05
		characterVariant(3),   // cv03
	]
});
```

## Checking Available Features

Read the feature records in the font's GSUB and GPOS tables. These lists
cover the whole font. For a particular run, the shape plan selects features
for its script, language and shaping settings. See [Inspecting Shape Plans](../advanced/shape-plan.md#inspecting-shape-plans).

```typescript
import { Font, tagToString } from "text-shaper";

const font = await Font.fromFile("font.ttf");

for (const [name, table] of Object.entries({ GSUB: font.gsub, GPOS: font.gpos })) {
	const records = table?.featureList.features ?? [];
	const tags = new Set(records.map(record => tagToString(record.featureTag)));
	console.log(name, [...tags]);
}
```

## Complete Example

```typescript
import {
	Font,
	shape,
	UnicodeBuffer,
	standardLigatures,
	discretionaryLigatures,
	kerning,
	oldstyleFigures,
	smallCaps
} from "text-shaper";

const font = await Font.fromFile("font.ttf");

const buffer = new UnicodeBuffer()
	.addStr("The Office: 1234")
	.setScript("latn")
	.setLanguage("ENG ");

const result = shape(font, buffer, {
	features: [
		standardLigatures(),      // fi, fl ligatures
		discretionaryLigatures(), // ct, st ligatures
		kerning(),                // spacing adjustments
		oldstyleFigures(),        // old-style numbers
		smallCaps(),              // small caps
	]
});

// Render glyphs
for (let i = 0; i < result.length; i++) {
	const info = result.infos[i];
	const pos = result.positions[i];

	console.log(`Glyph ${info.glyphId}: advance ${pos.xAdvance}`);
}
```
