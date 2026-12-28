# Getting Started

TextShaper is a TypeScript-first text shaping engine. It handles OpenType layout, complex text shaping, TrueType hinting, FreeType-style rasterization, and an opt-in libass-style tiled rasterizer backed by a small embedded WebAssembly kernel.

## Installation

```bash
bun add text-shaper
```

Or with npm:

```bash
npm install text-shaper
```

## Quick Start

Run this example with Bun and a local font.

```typescript
import { Font, shape, UnicodeBuffer } from "text-shaper";

// Load a font
const font = await Font.fromFile("path/to/font.ttf");

// Create a buffer with text
const buffer = new UnicodeBuffer().addStr("Hello, world!");

// Shape the text
const result = shape(font, buffer);

// Access shaped glyphs
for (let i = 0; i < result.length; i++) {
	const info = result.infos[i];
	const pos = result.positions[i];

	console.log({
		glyphId: info.glyphId,
		cluster: info.cluster,
		xAdvance: pos.xAdvance,
		yAdvance: pos.yAdvance,
		xOffset: pos.xOffset,
		yOffset: pos.yOffset,
	});
}
```

## Loading Fonts

Use `Font.load` for an uncompressed TTF, OTF, or TTC. For WOFF2, use `Font.loadAsync`, `Font.fromFile`, or `Font.fromURL`. WOFF1 is unsupported.

### From File (Bun)

```typescript
const font = await Font.fromFile("/path/to/font.ttf");
```

### From File (Node.js)

```typescript
import { readFile } from "node:fs/promises";
import { Font } from "text-shaper";

const bytes = await readFile("./font.woff2");
const font = await Font.loadAsync(Uint8Array.from(bytes).buffer);
```

### From URL (Browser/Bun/Node.js)

```typescript
const font = await Font.fromURL("https://example.com/font.ttf");
```

### From ArrayBuffer

```typescript
const buffer = await fetch("font.ttf").then(r => r.arrayBuffer());
const font = Font.load(buffer);
```

### From TTC (TrueType Collection)

```typescript
const buffer = await fetch("fonts.ttc").then(r => r.arrayBuffer());
const collection = Font.collection(buffer);
if (collection) {
  const font = collection.get(0);
}
```

## Understanding the Output

The `shape()` function returns a `GlyphBuffer` with two parallel arrays:

- **infos**: Array of `GlyphInfo` objects containing:
  - `glyphId`: The glyph index in the font
  - `cluster`: Character cluster this glyph belongs to
  - `mask`: Feature application mask
  - `codepoint`: Code point associated with the glyph. Shaping can replace or add code points.

- **positions**: Array of `GlyphPosition` objects containing:
  - `xAdvance`: Horizontal advance width
  - `yAdvance`: Vertical advance width (usually 0 for horizontal text)
  - `xOffset`: Horizontal positioning offset
  - `yOffset`: Vertical positioning offset

All position values are in font units. To convert to pixels:

```typescript
const pixelSize = 16;
const unitsPerEm = font.unitsPerEm;
const xAdvancePixels = (pos.xAdvance * pixelSize) / unitsPerEm;
```

## Next Steps

- Learn about [basic usage](./basic-usage.md) including text direction and scripts
- Explore [features](./features.md) to apply OpenType features like ligatures and kerning
