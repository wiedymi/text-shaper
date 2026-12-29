# Shape Plans

A shape plan is a pre-computed collection of GSUB and GPOS lookups that will be applied during text shaping. Shape plans are cached and reused for identical shaping configurations.

## What is a Shape Plan?

```typescript
interface ShapePlan {
  script: Tag;
  language: Tag | null;
  direction: "ltr" | "rtl";

  // GSUB lookups to apply, in order
  gsubLookups: Array<{ index: number; lookup: AnyGsubLookup }>;

  // GPOS lookups to apply, in order
  gposLookups: Array<{ index: number; lookup: AnyGposLookup }>;
}
```

A shape plan answers: "Given this script, language, text direction, and set of features, which lookups should be applied and in what order?"

## How Shape Plans are Created

Shape plans are created during the `shape()` call:

```typescript
import { shape, tag } from "text-shaper";

const result = shape(font, buffer, {
  script: "arab",
  language: "ARA",
  direction: "rtl",
  features: [
    { tag: tag("liga"), enabled: true },
    { tag: tag("kern"), enabled: false }
  ]
});
```

Internally:

1. Look up the script in GSUB/GPOS script list
2. Find the language system (or use default)
3. Collect enabled features (defaults + user overrides)
4. Select any alternate feature lookup lists for the current variation coordinates
5. Collect and resolve lookup indices for the selected features
6. Return the lookups in application order

## Default Features

These are the horizontal defaults. For vertical text, set the buffer
direction to `Direction.TTB` or `Direction.BTT`. The shaper selects
`vert` and changes the horizontal defaults for that run.

### GSUB (Substitution)

```typescript
const DEFAULT_GSUB_FEATURES = [
  "rvrn", // Required variation alternates
  "ccmp", // Glyph composition/decomposition
  "locl", // Localized forms
  "rlig", // Required ligatures
  "rclt", // Required contextual alternates
  "calt", // Contextual alternates
  "clig", // Contextual ligatures in horizontal text
  "liga", // Standard ligatures
];
```

Horizontal plans also select directional features. Left-to-right plans
use `ltra` and `ltrm`. Right-to-left plans use `rtla` and apply `rtlm`
only to glyphs without an available Unicode mirror. An explicit `rtlm`
setting overrides this default.

### GPOS (Positioning)

```typescript
const DEFAULT_GPOS_FEATURES = [
  "kern", // Kerning
  "curs", // Cursive attachment in horizontal text
  "dist", // Distance adjustments in horizontal text
  "abvm", // Above-base mark positioning
  "blwm", // Below-base mark positioning
  "mark", // Mark positioning
  "mkmk", // Mark-to-mark positioning
];
```

## Customizing Features

Disable default features:

```typescript
import { shape, feature } from "text-shaper";

shape(font, buffer, {
  features: [
    feature("liga", false),  // disable ligatures
    feature("kern", false),  // disable kerning
  ]
});
```

Enable non-default features:

```typescript
shape(font, buffer, {
  features: [
    feature("dlig"),  // discretionary ligatures
    feature("smcp"),  // small caps
    feature("ss01"),  // stylistic set 1
  ]
});
```

Combine both:

```typescript
shape(font, buffer, {
  features: [
    feature("liga", false),  // disable standard ligatures
    feature("dlig"),         // enable discretionary ligatures
    feature("smcp"),         // enable small caps
  ]
});
```

## Shape Plan Caching

Shape plans are expensive to compute but can be reused. TextShaper caches plans per font using a combination of:

- Script
- Language
- Direction
- Feature set
- Variable font axis coordinates (if applicable)

```typescript
// First call: creates and caches plan
const result1 = shape(font, buffer1, { script: "latn" });

// Second call: reuses cached plan (same font, script, features)
const result2 = shape(font, buffer2, { script: "latn" });
```

### Cache Size and Eviction

- Cache is per-font (using `WeakMap`)
- Maximum 64 plans per font
- When full, the cache removes the first plan inserted (FIFO). A cache hit does not move the plan.
- Cache is garbage collected when font is no longer referenced

## Feature Variations (Variable Fonts)

For variable fonts, shape plans can vary based on axis coordinates. Feature variations allow different lookups at different coordinates.

```typescript
const face = new Face(font);
face.setVariations({ wght: 700 }); // Bold

const result = shape(face, buffer, { script: "latn" });
```

When feature variations are present:

1. Find matching condition for current axis coordinates
2. Substitute feature's lookup list with alternate lookups
3. Cache plan with axis coordinates in the key

Example: A font might use different kerning lookups at bold weights.

## Manual Plan Creation

`createShapePlan` uses the same cache as `shape`.

```typescript
import { createShapePlan, tag } from "text-shaper";

const plan = createShapePlan(
  font,
  "latn",     // script
  null,       // language (null = default)
  "ltr",      // direction
  [           // features
    { tag: tag("liga"), enabled: true },
    { tag: tag("kern"), enabled: true }
  ],
  null        // axis coords (null = no variation)
);

// plan.gsubLookups and plan.gposLookups contain the lookups
```

## Inspecting Shape Plans

```typescript
const plan = createShapePlan(font, "arab", "ARA", "rtl");

console.log("Script:", tagToString(plan.script));
console.log("Language:", plan.language ? tagToString(plan.language) : "default");
console.log("Direction:", plan.direction);
console.log("GSUB lookups:", plan.gsubLookups.length);
console.log("GPOS lookups:", plan.gposLookups.length);

for (const { index, lookup } of plan.gsubLookups) {
  console.log(`  Lookup ${index}: type ${lookup.type}, ${lookup.subtables.length} subtables`);
}
```

## Feature Order

For GSUB, TextShaper runs `rvrn` before other substitutions and uses script
stages for scripts such as Devanagari and Newa. Lookups run in font lookup
list order within each stage. Features in the same stage can share a lookup.
In Indic and Myanmar shaping, `locl` and `ccmp` share a stage. They run
within each syllable before the shaper changes glyph order.
In horizontal Arabic and Syriac shaping, composition and localization run
before the joining forms. Required Arabic ligatures then run before
contextual substitutions. If the selected language lists `rclt` in GSUB
or GPOS, contextual substitutions and standard ligatures share a stage.
A lookup used in more than one stage runs once in each stage. GPOS uses
font lookup list order.

Khmer basic forms run within each syllable before presentation forms. By
default, `cfar` applies to glyphs after COENG RO in the input syllable.
The shaper keeps this selection when it moves COENG RO before the base.

```typescript
// This list selects features. The plan determines lookup order.
shape(font, buffer, {
  features: [
    feature("kern"),
    feature("liga"),
    feature("calt")
  ]
});
```

To see the order, inspect the shape plan:

```typescript
import { createShapePlan, feature } from "text-shaper";

const plan = createShapePlan(font, "latn", null, "ltr", [feature("liga")]);
for (const { index, lookup } of plan.gsubLookups) {
  // Lookups are in application order
  console.log(`Lookup ${index}`);
}
```

## Script and Language Selection

### Script Fallback

For each layout table, TextShaper searches for these tags in order.

1. The modern OpenType tag, when applicable. For example, `dev2` for requested `deva` or `mym2` for requested `mymr`.
2. The requested script, such as `deva` or `arab`.
3. `DFLT`.
4. `latn`.

```typescript
// If font doesn't have "khmr" script
shape(font, buffer, { script: "khmr" });
// Falls back to DFLT or latn
```

### Language Fallback

If the requested language is not found under the script:

```typescript
// If script exists but language "KHM" doesn't
shape(font, buffer, { script: "khmr", language: "KHM" });
// Uses script's default language system
```

## Performance Tips

1. **Reuse shape plans**: Same script/language/features = cached plan
2. **Minimize feature changes**: Each unique feature set creates a new plan
3. **Use Face for variable fonts**: Axis coordinates are part of cache key
4. **Avoid per-glyph feature changes**: Not supported, use separate shape calls

```typescript
// Single plan, cached
for (const paragraph of paragraphs) {
  shape(font, paragraph, { script: "latn" });
}
```

Alternating one feature between on and off creates at most two plans when the other parameters stay the same.

## Debugging Shape Plans

Inspect the active lookup indices and find which features in the font reference them. Multiple features can share a lookup, so this list alone cannot tell you which feature enabled it.

```typescript
import { createShapePlan, tagToString } from "text-shaper";

const plan = createShapePlan(font, "arab", null, "rtl");
const records = font.gsub?.featureList.features ?? [];
for (const { index, lookup } of plan.gsubLookups) {
  const tags = records
    .filter(record => record.feature.lookupListIndices.includes(index))
    .map(record => tagToString(record.featureTag));
  console.log(index, lookup.type, tags);
}
```
