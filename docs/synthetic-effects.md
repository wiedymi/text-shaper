# Synthetic Font Effects

The `src/raster/synth.ts` module provides functions for applying synthetic transformations to glyph outlines. These are useful when a font doesn't have native bold, italic, or condensed variants.

<script setup>
import { ref, shallowRef } from 'vue'
import FontPicker from './.vitepress/components/FontPicker.vue'
import SyntheticEffects from './.vitepress/components/SyntheticEffects.vue'

const selectedFont = shallowRef(null)
const fontName = ref('')

function handleFontLoaded(font, name) {
  selectedFont.value = font
  fontName.value = name
}
</script>

<FontPicker @font-loaded="handleFontLoaded" />
<SyntheticEffects :font="selectedFont" :fontName="fontName" />

## Functions

### `obliquePath(path: GlyphPath, slant: number): GlyphPath`

Applies an oblique (slant/italic) transformation to a path.

**Parameters:**
- `path` - The glyph path to transform
- `slant` - Tangent of the slant angle (0.2 ≈ 12°, typical for italic)

**Transform:**
```
x' = x + y * slant
y' = y
```

**Example:**
```typescript
import { obliquePath } from "text-shaper";

const italicPath = obliquePath(path, 0.2); // ~12° slant
```

### `emboldenPath(path: GlyphPath, strength: number): GlyphPath`

Makes outlines bolder by offsetting contours outward.

**Parameters:**
- `path` - The glyph path to embolden
- `strength` - Offset strength in font units (positive = bolder, negative = thinner)

**Algorithm:**
- Extracts contours from the path
- Flattens curves into line segments
- Offsets each point along the normal direction
- Handles winding order automatically

**Example:**
```typescript
import { emboldenPath } from "text-shaper";

const boldPath = emboldenPath(path, 30); // Offset by 30 font units
```

**Note:** This is a simplified emboldening algorithm. For production-quality results, consider using proper stroke-based emboldening or fonts with native bold variants.

### `condensePath(path: GlyphPath, factor: number): GlyphPath`

Applies horizontal scaling to a path.

**Parameters:**
- `path` - The glyph path to scale
- `factor` - Horizontal scale factor (< 1 = narrower, > 1 = wider)

**Transform:**
```
x' = x * factor
y' = y
```

**Example:**
```typescript
import { condensePath } from "text-shaper";

const condensedPath = condensePath(path, 0.75); // 75% width
const expandedPath = condensePath(path, 1.3);   // 130% width
```

### Affine transforms

Use `path(outline).matrix([a, b, c, d, e, f]).toPath()` to apply a 2D transform. The new coordinates are `x′ = ax + cy + e` and `y′ = bx + dy + f`.

```typescript
import { path as buildPath } from "text-shaper";

const translated = buildPath(path).translate(50, 100).toPath();
const rotated = buildPath(path).rotate(Math.PI / 4).toPath();
const scaled = buildPath(path).matrix([1.2, 0, 0, 0.8, 0, 0]).toPath();
```

## Composition

Effects can be composed by chaining function calls:

```typescript
import { obliquePath, emboldenPath, condensePath } from "text-shaper";

// Bold Italic
const boldItalic = emboldenPath(obliquePath(path, 0.2), 25);

// Condensed Italic
const condensedItalic = condensePath(obliquePath(path, 0.2), 0.75);
```

## Practical Use Cases

### Creating a synthetic font family

When a font only has a Regular variant, you can create synthetic variants:

```typescript
import { getGlyphPath, obliquePath, emboldenPath, condensePath } from "text-shaper";

const regular = getGlyphPath(font, glyphId);
if (!regular) throw new Error("Glyph has no outline");
const italic = obliquePath(regular, 0.2);
const bold = emboldenPath(regular, 30);
const boldItalic = emboldenPath(obliquePath(regular, 0.2), 25);
const condensed = condensePath(regular, 0.75);
const condensedItalic = condensePath(obliquePath(regular, 0.2), 0.75);
```

### Fallback rendering

Use synthetic effects when the requested font style is not available:

```typescript
import { type Font, getGlyphPath, obliquePath, emboldenPath, condensePath } from "text-shaper";

function getGlyphWithStyle(font: Font, glyphId: number,
  style: { italic?: boolean, bold?: boolean, condensed?: boolean }) {
  let outline = getGlyphPath(font, glyphId);
  if (!outline) return null;
  if (style.italic) outline = obliquePath(outline, 0.2);
  if (style.bold) outline = emboldenPath(outline, 30);
  if (style.condensed) outline = condensePath(outline, 0.75);
  return outline;
}
```

## Implementation Notes

### Curve Handling

- `obliquePath` and `condensePath` preserve curve types (Q, C)
- `emboldenPath` flattens curves into line segments for simplicity
  - Quadratic curves: 8 steps
  - Cubic curves: 12 steps

### Winding Order

`emboldenPath` automatically detects winding order:
- Counter-clockwise (positive area): positive offset expands
- Clockwise (negative area): offset direction is flipped

## Performance

- `obliquePath`: O(n) where n is the number of commands
- `condensePath`: O(n) where n is the number of commands
- `emboldenPath`: O(m) where m is the number of points after curve flattening

## Limitations

1. **Quality**: Synthetic effects are not as high-quality as native font variants
2. **Emboldening**: The current emboldening algorithm is simplified; it may produce artifacts at sharp corners
3. **Hinting**: Synthetic transformations don't preserve TrueType hinting
4. **Metrics**: Advance widths and side bearings are not automatically adjusted

## Best Practices

1. **Prefer native variants**: Always use native bold/italic/condensed variants when available
2. **Consistent parameters**: Use consistent slant/strength values across a document for visual harmony
3. **Test combinations**: Not all effect combinations work well together
4. **Monitor performance**: Avoid applying effects repeatedly; cache transformed paths when possible
5. **Adjust metrics**: Update advance widths after condensing/expanding

## See Also

- `src/raster/stroker.ts` - Path stroking for outline fonts
- `src/render/path.ts` - Path command types and rendering
- `tests/raster/synth.test.ts` - Comprehensive test suite
- `examples/synthetic-effects.ts` - Usage examples
