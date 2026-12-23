import { describe, expect, test, beforeAll } from "bun:test";
import { Face } from "../../src/font/face.ts";
import { Font } from "../../src/font/font.ts";
import { Tags, tag } from "../../src/types.ts";

// System font path (macOS)
const ARIAL_PATH = "/System/Library/Fonts/Supplemental/Arial.ttf";
const TIMES_PATH = "/System/Library/Fonts/Supplemental/Times New Roman.ttf";
const HELVETICA_PATH = "/System/Library/Fonts/Helvetica.ttc";
const INTER_VAR_PATH = "docs/public/fonts/Inter-Variable.ttf";

describe("Font", () => {
	let font: Font;

	beforeAll(async () => {
		font = await Font.fromFile(ARIAL_PATH);
	});

	describe("loading", () => {
		test("loads from file path", async () => {
			const f = await Font.fromFile(ARIAL_PATH);
			expect(f).toBeInstanceOf(Font);
		});

		test("loads from ArrayBuffer", async () => {
			const file = Bun.file(ARIAL_PATH);
			const buffer = await file.arrayBuffer();
			const f = Font.load(buffer);
			expect(f).toBeInstanceOf(Font);
		});

		test("throws for missing file", async () => {
			await expect(Font.fromFile("/nonexistent/font.ttf")).rejects.toThrow();
		});
	});

	describe("required tables", () => {
		test("has head table", () => {
			expect(font.head).toBeDefined();
			expect(font.head.unitsPerEm).toBeGreaterThan(0);
			expect(font.head.magicNumber).toBe(0x5f0f3cf5);
		});

		test("has maxp table", () => {
			expect(font.maxp).toBeDefined();
			expect(font.maxp.numGlyphs).toBeGreaterThan(0);
		});

		test("has hhea table", () => {
			expect(font.hhea).toBeDefined();
			expect(font.hhea.ascender).toBeDefined();
			expect(font.hhea.descender).toBeDefined();
		});

		test("has hmtx table", () => {
			expect(font.hmtx).toBeDefined();
			expect(font.hmtx.hMetrics.length).toBeGreaterThan(0);
		});

		test("has cmap table", () => {
			expect(font.cmap).toBeDefined();
			expect(font.cmap.subtables.size).toBeGreaterThan(0);
		});
	});

	describe("table presence checks", () => {
		test("hasTable returns true for existing tables", () => {
			expect(font.hasTable(Tags.head)).toBe(true);
			expect(font.hasTable(Tags.maxp)).toBe(true);
			expect(font.hasTable(Tags.cmap)).toBe(true);
		});

		test("hasTable returns false for non-existing tables", () => {
			expect(font.hasTable(tag("XXXX"))).toBe(false);
		});

		test("listTables returns all table tags", () => {
			const tables = font.listTables();
			expect(tables).toContain("head");
			expect(tables).toContain("maxp");
			expect(tables).toContain("cmap");
		});
	});

	describe("convenience properties", () => {
		test("numGlyphs", () => {
			expect(font.numGlyphs).toBe(font.maxp.numGlyphs);
			expect(font.numGlyphs).toBeGreaterThan(0);
		});

		test("unitsPerEm", () => {
			expect(font.unitsPerEm).toBe(font.head.unitsPerEm);
			expect(font.unitsPerEm).toBeGreaterThan(0);
		});

		test("ascender/descender", () => {
			expect(font.ascender).toBe(font.hhea.ascender);
			expect(font.descender).toBe(font.hhea.descender);
			expect(font.descender).toBeLessThanOrEqual(0);
		});

		test("lineGap", () => {
			expect(font.lineGap).toBe(font.hhea.lineGap);
		});
	});

	describe("font type detection", () => {
		test("isTrueType", () => {
			expect(typeof font.isTrueType).toBe("boolean");
		});

		test("isCFF", () => {
			expect(font.isCFF).toBe(font.hasTable(Tags.CFF) || font.hasTable(Tags.CFF2));
		});

		test("isVariable", () => {
			expect(font.isVariable).toBe(font.hasTable(Tags.fvar));
		});

		test("hasOpenTypeLayout", () => {
			expect(font.hasOpenTypeLayout).toBe(font.hasTable(Tags.GSUB) || font.hasTable(Tags.GPOS));
		});

		test("hasAATLayout", () => {
			expect(font.hasAATLayout).toBe(font.hasTable(Tags.morx) || font.hasTable(Tags.kerx));
		});

		test("isColorFont", () => {
			const hasColor = font.hasTable(Tags.COLR) || font.hasTable(Tags.SVG) ||
				font.hasTable(Tags.sbix) || font.hasTable(Tags.CBDT);
			expect(font.isColorFont).toBe(hasColor);
		});
	});

	describe("glyph operations", () => {
		test("glyphId maps codepoints", () => {
			// 'A' should map to a valid glyph
			const glyphA = font.glyphId(0x41);
			expect(glyphA).toBeGreaterThan(0);

			// Space should map to a valid glyph
			const glyphSpace = font.glyphId(0x20);
			expect(glyphSpace).toBeGreaterThanOrEqual(0);
		});

		test("glyphId returns 0 for unmapped codepoints", () => {
			// Private Use Area codepoint likely unmapped
			const glyph = font.glyphId(0xf0000);
			expect(glyph).toBe(0);
		});

		test("glyphIdForChar", () => {
			expect(font.glyphIdForChar("A")).toBe(font.glyphId(0x41));
			expect(font.glyphIdForChar("B")).toBe(font.glyphId(0x42));
		});

		test("advanceWidth", () => {
			const glyphA = font.glyphId(0x41);
			const width = font.advanceWidth(glyphA);
			expect(width).toBeGreaterThan(0);
		});

		test("leftSideBearing", () => {
			const glyphA = font.glyphId(0x41);
			const lsb = font.leftSideBearing(glyphA);
			expect(typeof lsb).toBe("number");
		});
	});

	describe("glyph outlines", () => {
		test("getGlyph returns glyph data", () => {
			if (font.isTrueType) {
				const glyphA = font.glyphId(0x41);
				const glyph = font.getGlyph(glyphA);
				expect(glyph).not.toBeNull();
			}
		});

		test("getGlyphContours returns contours", () => {
			const glyphA = font.glyphId(0x41);
			const contours = font.getGlyphContours(glyphA);
			expect(contours).not.toBeNull();
			if (contours) {
				expect(contours.length).toBeGreaterThan(0);
			}
		});

		test("getGlyphBounds returns bounding box", () => {
			const glyphA = font.glyphId(0x41);
			const bounds = font.getGlyphBounds(glyphA);
			expect(bounds).not.toBeNull();
			if (bounds) {
				expect(bounds.xMax).toBeGreaterThan(bounds.xMin);
				expect(bounds.yMax).toBeGreaterThan(bounds.yMin);
			}
		});

		test("empty glyph returns null bounds", () => {
			// Glyph 0 (notdef) or space might have no contours
			const bounds = font.getGlyphBounds(font.glyphId(0x20)); // space
			// Space typically has no outlines
		});

		test("composite variable glyph keeps sane component geometry", async () => {
			const inter = await Font.fromFile(INTER_VAR_PATH);
			const glyphId = inter.glyphIdForChar("i");
			const face = new Face(inter, { wght: 900, opsz: 14 });
			const contours = inter.getGlyphContoursWithVariation(
				glyphId,
				face.normalizedCoords,
			);

			expect(contours).not.toBeNull();
			expect(contours).toHaveLength(2);

			if (!contours || contours.length !== 2) return;

			const boxes = contours.map((contour) => {
				let xMin = Infinity;
				let yMin = Infinity;
				let xMax = -Infinity;
				let yMax = -Infinity;
				for (let i = 0; i < contour.length; i++) {
					const point = contour[i]!;
					if (point.x < xMin) xMin = point.x;
					if (point.y < yMin) yMin = point.y;
					if (point.x > xMax) xMax = point.x;
					if (point.y > yMax) yMax = point.y;
				}
				return { xMin, yMin, xMax, yMax };
			});

			const stem = boxes[0]!;
			const dot = boxes[1]!;

			expect(stem.xMax).toBeGreaterThan(stem.xMin);
			expect(stem.yMax).toBeGreaterThan(stem.yMin);
			expect(dot.xMax).toBeGreaterThan(dot.xMin);
			expect(dot.yMax).toBeGreaterThan(dot.yMin);
			expect(dot.yMin).toBeGreaterThan(stem.yMax);
			expect(dot.xMin).toBeLessThanOrEqual(stem.xMax);
			expect(dot.xMax).toBeGreaterThanOrEqual(stem.xMin);
		});

		test("sparse gvar interpolation matches expected Inter dot outline", async () => {
			const inter = await Font.fromFile(INTER_VAR_PATH);
			const face = new Face(inter, { wght: 900, opsz: 14 });
			const contours = inter.getGlyphContoursWithVariation(
				2705,
				face.normalizedCoords,
			);

			expect(contours).not.toBeNull();
			expect(contours).toHaveLength(1);

			if (!contours || contours.length !== 1) return;

			expect(contours[0]).toEqual([
				{ x: 334, y: 1232, onCurve: true },
				{ x: 252, y: 1232, onCurve: false },
				{ x: 136, y: 1340, onCurve: false },
				{ x: 136, y: 1416, onCurve: true },
				{ x: 136, y: 1493, onCurve: false },
				{ x: 252, y: 1600, onCurve: false },
				{ x: 334, y: 1600, onCurve: true },
				{ x: 416, y: 1600, onCurve: false },
				{ x: 532, y: 1493, onCurve: false },
				{ x: 532, y: 1416, onCurve: true },
				{ x: 532, y: 1340, onCurve: false },
				{ x: 416, y: 1232, onCurve: false },
			]);
		});
	});

	describe("optional tables", () => {
		test("gsub returns table or null", () => {
			const gsub = font.gsub;
			if (gsub) {
				expect(gsub.version).toBeDefined();
			}
		});

		test("gpos returns table or null", () => {
			const gpos = font.gpos;
			if (gpos) {
				expect(gpos.version).toBeDefined();
			}
		});

		test("gdef returns table or null", () => {
			const gdef = font.gdef;
			if (gdef) {
				expect(gdef.version).toBeDefined();
			}
		});

		test("kern returns table or null", () => {
			const kern = font.kern;
			if (kern) {
				expect(kern.subtables).toBeDefined();
			}
		});

		test("fvar returns table or null", () => {
			const fvar = font.fvar;
			if (fvar) {
				expect(fvar.axes).toBeDefined();
			}
		});

		test("hvar returns table or null", () => {
			const hvar = font.hvar;
			if (hvar) {
				expect(hvar.majorVersion).toBeDefined();
			}
		});

		test("vhea returns table or null", () => {
			const vhea = font.vhea;
			if (vhea) {
				expect(vhea.ascender).toBeDefined();
			}
		});

		test("vmtx returns table or null", () => {
			const vmtx = font.vmtx;
			if (vmtx) {
				expect(vmtx.vMetrics).toBeDefined();
			}
		});

		test("morx returns table or null", () => {
			const morx = font.morx;
			if (morx) {
				expect(morx.chains).toBeDefined();
			}
		});

		test("gvar returns table or null", () => {
			const gvar = font.gvar;
			if (gvar) {
				expect(gvar.glyphVariationData).toBeDefined();
			}
		});

		test("avar returns table or null", () => {
			const avar = font.avar;
			if (avar) {
				expect(avar.axisSegmentMaps).toBeDefined();
			}
		});

		test("kerx returns table or null", () => {
			const kerx = font.kerx;
			if (kerx) {
				expect(kerx.subtables).toBeDefined();
			}
		});

		test("trak returns table or null", () => {
			const trak = font.trak;
			if (trak) {
				expect(trak.horizData).toBeDefined();
			}
		});

		test("cff returns table or null", () => {
			const cff = font.cff;
			if (cff) {
				expect(cff.topDicts).toBeDefined();
			}
		});

		test("cff2 returns table or null", () => {
			const cff2 = font.cff2;
			if (cff2) {
				expect(cff2.topDict).toBeDefined();
			}
		});

		test("colr returns table or null", () => {
			const colr = font.colr;
			if (colr) {
				expect(colr.version).toBeDefined();
			}
		});

		test("cpal returns table or null", () => {
			const cpal = font.cpal;
			if (cpal) {
				expect(cpal.numPaletteEntries).toBeDefined();
			}
		});

		test("vvar returns table or null", () => {
			const vvar = font.vvar;
			if (vvar) {
				expect(vvar.majorVersion).toBeDefined();
			}
		});

		test("mvar returns table or null", () => {
			const mvar = font.mvar;
			if (mvar) {
				expect(mvar.majorVersion).toBeDefined();
			}
		});

		test("os2 returns table or null", () => {
			const os2 = font.os2;
			if (os2) {
				expect(os2.version).toBeDefined();
			}
		});

		test("name returns table or null", () => {
			const name = font.name;
			if (name) {
				expect(name.records.length).toBeGreaterThan(0);
			}
		});

		test("post returns table or null", () => {
			const post = font.post;
			if (post) {
				expect(post.version).toBeDefined();
			}
		});

		test("base returns table or null", () => {
			const base = font.base;
			if (base) {
				expect(base.majorVersion).toBeDefined();
			}
		});

		test("jstf returns table or null", () => {
			const jstf = font.jstf;
			if (jstf) {
				expect(jstf.majorVersion).toBeDefined();
			}
		});

		test("math returns table or null", () => {
			const math = font.math;
			if (math) {
				expect(math.majorVersion).toBeDefined();
			}
		});

		test("loca returns table or null", () => {
			const loca = font.loca;
			if (loca) {
				expect(loca.offsets).toBeDefined();
			}
		});

		test("glyf returns table or null", () => {
			const glyf = font.glyf;
			if (glyf) {
				expect(glyf.reader).toBeDefined();
			}
		});

		test("svg returns table or null", () => {
			const svg = font.svg;
			if (svg) {
				expect(svg.version).toBeDefined();
			}
		});

		test("vorg returns table or null", () => {
			const vorg = font.vorg;
			if (vorg) {
				expect(vorg.defaultVertOriginY).toBeDefined();
			}
		});

		test("sbix returns table or null", () => {
			const sbix = font.sbix;
			if (sbix) {
				expect(sbix.version).toBeDefined();
			}
		});

		test("stat returns table or null", () => {
			const stat = font.stat;
			if (stat) {
				expect(stat.majorVersion).toBeDefined();
			}
		});

		test("cblc returns table or null", () => {
			const cblc = font.cblc;
			if (cblc) {
				expect(cblc.majorVersion).toBeDefined();
			}
		});

		test("cbdt returns table or null", () => {
			const cbdt = font.cbdt;
			if (cbdt) {
				expect(cbdt.majorVersion).toBeDefined();
			}
		});

		test("feat returns table or null", () => {
			const feat = font.feat;
			if (feat) {
				expect(feat.version).toBeDefined();
			}
		});
	});

	describe("lazy loading", () => {
		test("tables are lazily loaded", async () => {
			// Create a new font instance
			const f = await Font.fromFile(ARIAL_PATH);

			// Access head table multiple times - should return same instance
			const head1 = f.head;
			const head2 = f.head;
			expect(head1).toBe(head2);
		});
	});

	describe("table reader", () => {
		test("getTableReader returns reader for existing table", () => {
			const reader = font.getTableReader(Tags.head);
			expect(reader).not.toBeNull();
		});

		test("getTableReader returns null for non-existing table", () => {
			const reader = font.getTableReader(tag("XXXX"));
			expect(reader).toBeNull();
		});

		test("getTableRecord returns record for existing table", () => {
			const record = font.getTableRecord(Tags.head);
			expect(record).toBeDefined();
			if (record) {
				expect(record.tag).toBe(Tags.head);
				expect(record.length).toBeGreaterThan(0);
			}
		});
	});
});

describe("Font with different formats", () => {
	test("loads Times New Roman", async () => {
		try {
			const font = await Font.fromFile(TIMES_PATH);
			expect(font.numGlyphs).toBeGreaterThan(0);
		} catch {
			// Font might not exist on all systems
		}
	});
});

describe("Font edge cases", () => {
	let font: Font;

	beforeAll(async () => {
		font = await Font.fromFile(ARIAL_PATH);
	});

	describe("glyph ID edge cases", () => {
		test("glyphId for null character", () => {
			const glyph = font.glyphId(0);
			expect(typeof glyph).toBe("number");
		});

		test("glyphId for very high codepoint", () => {
			const glyph = font.glyphId(0x10ffff);
			expect(glyph).toBe(0); // Should return .notdef
		});

		test("glyphIdForChar with emoji", () => {
			// May or may not be supported by Arial
			const glyph = font.glyphIdForChar("😀");
			expect(typeof glyph).toBe("number");
		});

		test("glyphIdForChar with empty string", () => {
			const glyph = font.glyphIdForChar("");
			expect(glyph).toBe(0);
		});

		test("glyphIdForChar with multi-character string uses first char", () => {
			const glyphA = font.glyphIdForChar("ABC");
			const expectedA = font.glyphId(0x41);
			expect(glyphA).toBe(expectedA);
		});
	});

	describe("advance width edge cases", () => {
		test("advanceWidth for glyph 0 (notdef)", () => {
			const width = font.advanceWidth(0);
			expect(width).toBeGreaterThanOrEqual(0);
		});

		test("advanceWidth for invalid glyph ID", () => {
			const width = font.advanceWidth(99999);
			expect(typeof width).toBe("number");
		});

		test("leftSideBearing for glyph 0", () => {
			const lsb = font.leftSideBearing(0);
			expect(typeof lsb).toBe("number");
		});
	});

	describe("glyph outline edge cases", () => {
		test("getGlyph for glyph 0 (notdef)", () => {
			if (font.isTrueType) {
				const glyph = font.getGlyph(0);
				// .notdef typically has some outline
			}
		});

		test("getGlyphContours for space glyph", () => {
			const spaceId = font.glyphId(0x20);
			const contours = font.getGlyphContours(spaceId);
			// Space typically has no contours
			if (contours) {
				expect(contours.length).toBe(0);
			}
		});

		test("getGlyphBounds for glyph with no outline", () => {
			const spaceId = font.glyphId(0x20);
			const bounds = font.getGlyphBounds(spaceId);
			// May be null for space
		});

		test("getGlyphContoursWithVariation without variation support", () => {
			const glyphA = font.glyphId(0x41);
			const contours = font.getGlyphContoursWithVariation(glyphA, []);
			// Should return contours even without variations
			expect(contours).not.toBeNull();
		});

		test("getGlyphContoursWithVariation with axis coords", () => {
			const glyphA = font.glyphId(0x41);
			// Even if not a variable font, should handle gracefully
			const contours = font.getGlyphContoursWithVariation(glyphA, [0, 0]);
			expect(contours).not.toBeNull();
		});

		test("getGlyphContoursWithVariation uses current axis coordinate values", async () => {
			const variableFont = await Font.fromFile("docs/public/fonts/Inter-Variable.ttf");
			const glyphA = variableFont.glyphId(0x41);
			const coords = [0, 0];
			const baseContours = variableFont.getGlyphContoursWithVariation(glyphA, coords);
			coords[0] = 1;
			const variedContours = variableFont.getGlyphContoursWithVariation(glyphA, coords);

			expect(baseContours).not.toBeNull();
			expect(variedContours).not.toBeNull();

			let changed = false;
			for (let i = 0; i < baseContours!.length && !changed; i++) {
				const baseContour = baseContours![i]!;
				const variedContour = variedContours![i]!;
				for (let j = 0; j < baseContour.length; j++) {
					const basePoint = baseContour[j]!;
					const variedPoint = variedContour[j]!;
					if (basePoint.x !== variedPoint.x || basePoint.y !== variedPoint.y) {
						changed = true;
						break;
					}
				}
			}

			expect(changed).toBe(true);
		});
	});

	describe("head table edge cases", () => {
		test("head table has valid timestamps", () => {
			expect(font.head.created).toBeGreaterThanOrEqual(0n);
			expect(font.head.modified).toBeGreaterThanOrEqual(0n);
		});

		test("head table has valid flags", () => {
			expect(font.head.flags).toBeGreaterThanOrEqual(0);
		});

		test("head table indexToLocFormat", () => {
			expect([0, 1]).toContain(font.head.indexToLocFormat);
		});
	});

	describe("maxp table edge cases", () => {
		test("maxp has valid version", () => {
			const version = font.maxp.version;
			expect(version).toBeGreaterThanOrEqual(0);
		});

		test("maxp numGlyphs is positive", () => {
			expect(font.maxp.numGlyphs).toBeGreaterThan(0);
		});
	});

	describe("cmap table edge cases", () => {
		test("cmap has at least one subtable", () => {
			expect(font.cmap.subtables.size).toBeGreaterThan(0);
		});

		test("cmap can look up ASCII range", () => {
			for (let cp = 0x20; cp < 0x7f; cp++) {
				const glyph = font.glyphId(cp);
				expect(typeof glyph).toBe("number");
			}
		});
	});

	describe("hmtx table edge cases", () => {
		test("hmtx has metrics for all glyphs referenced by hhea", () => {
			const numLongMetrics = font.hhea.numberOfHMetrics;
			expect(font.hmtx.hMetrics.length).toBe(numLongMetrics);
		});

		test("hmtx provides widths for all glyphs", () => {
			for (let i = 0; i < Math.min(10, font.numGlyphs); i++) {
				const width = font.advanceWidth(i);
				expect(typeof width).toBe("number");
				expect(width).toBeGreaterThanOrEqual(0);
			}
		});
	});

	describe("font info getters", () => {
		test("numGlyphs matches maxp", () => {
			expect(font.numGlyphs).toBe(font.maxp.numGlyphs);
		});

		test("unitsPerEm is valid", () => {
			expect(font.unitsPerEm).toBeGreaterThan(0);
			expect(font.unitsPerEm).toBeLessThanOrEqual(16384);
		});

		test("ascender is typically positive", () => {
			expect(font.ascender).toBeGreaterThan(0);
		});

		test("descender is typically negative", () => {
			expect(font.descender).toBeLessThanOrEqual(0);
		});
	});

	describe("listTables", () => {
		test("returns array of strings", () => {
			const tables = font.listTables();
			expect(Array.isArray(tables)).toBe(true);
			for (const t of tables) {
				expect(typeof t).toBe("string");
				expect(t.length).toBe(4);
			}
		});

		test("includes required tables", () => {
			const tables = font.listTables();
			expect(tables).toContain("head");
			expect(tables).toContain("hhea");
			expect(tables).toContain("maxp");
			expect(tables).toContain("hmtx");
			expect(tables).toContain("cmap");
		});
	});

	describe("table presence edge cases", () => {
		test("hasTable with empty tag returns false", () => {
			expect(font.hasTable(0)).toBe(false);
		});

		test("multiple optional table checks", () => {
			// These may or may not exist
			const optionalTables = [
				Tags.GDEF, Tags.GSUB, Tags.GPOS,
				Tags.kern, Tags.fvar, Tags.gvar,
			];
			for (const t of optionalTables) {
				expect(typeof font.hasTable(t)).toBe("boolean");
			}
		});
	});
});

describe("Font loading edge cases", () => {
	test("Font.load with minimal valid font data throws for missing tables", () => {
		// Empty buffer should fail
		expect(() => Font.load(new ArrayBuffer(0))).toThrow();
	});

	test("Font.load with invalid data throws", () => {
		const invalidData = new ArrayBuffer(100);
		expect(() => Font.load(invalidData)).toThrow();
	});

	test("Font.fromURL rejects for invalid URL", async () => {
		await expect(Font.fromURL("http://localhost:99999/nonexistent.ttf")).rejects.toThrow();
	});
});

describe("Font static methods", () => {
	test("Font.load creates font from buffer", async () => {
		const file = Bun.file(ARIAL_PATH);
		const buffer = await file.arrayBuffer();
		const font = Font.load(buffer);
		expect(font).toBeInstanceOf(Font);
		expect(font.numGlyphs).toBeGreaterThan(0);
	});

	test("Font.fromFile works with valid path", async () => {
		const font = await Font.fromFile(ARIAL_PATH);
		expect(font).toBeInstanceOf(Font);
		expect(font.numGlyphs).toBeGreaterThan(0);
	});

	test("Font.fromFile fails with invalid path", async () => {
		await expect(Font.fromFile("/invalid/path/font.ttf")).rejects.toThrow();
	});

	test("Font.load with options", async () => {
		const file = Bun.file(ARIAL_PATH);
		const buffer = await file.arrayBuffer();
		const font = Font.load(buffer, { eagerTables: [Tags.head, Tags.maxp] });
		expect(font).toBeInstanceOf(Font);
	});
});

describe("Font table access patterns", () => {
	let font: Font;

	beforeAll(async () => {
		font = await Font.fromFile(ARIAL_PATH);
	});

	test("accessing all optional tables does not crash", () => {
		// Access all optional tables to ensure lazy loading works
		const tables = [
			font.gdef,
			font.gsub,
			font.gpos,
			font.kern,
			font.fvar,
			font.hvar,
			font.vhea,
			font.vmtx,
			font.morx,
			font.gvar,
			font.avar,
			font.kerx,
			font.trak,
			font.cff,
			font.cff2,
			font.colr,
			font.cpal,
			font.vvar,
			font.mvar,
			font.os2,
			font.name,
			font.post,
			font.base,
			font.jstf,
			font.math,
			font.loca,
			font.glyf,
			font.svg,
			font.vorg,
			font.sbix,
			font.stat,
			font.cblc,
			font.cbdt,
			font.feat,
		];

		// All should be null or defined, not throw
		for (const table of tables) {
			expect(table === null || table !== undefined).toBe(true);
		}
	});

	test("accessing same table multiple times returns same instance", () => {
		const head1 = font.head;
		const head2 = font.head;
		expect(head1).toBe(head2);

		const cmap1 = font.cmap;
		const cmap2 = font.cmap;
		expect(cmap1).toBe(cmap2);

		const gpos1 = font.gpos;
		const gpos2 = font.gpos;
		expect(gpos1).toBe(gpos2);
	});

	test("accessing required tables always succeeds", () => {
		expect(() => font.head).not.toThrow();
		expect(() => font.maxp).not.toThrow();
		expect(() => font.hhea).not.toThrow();
		expect(() => font.hmtx).not.toThrow();
		expect(() => font.cmap).not.toThrow();
	});
});

test("font loaders reject short signatures and distinguish compressed formats", async () => {
	for (let length = 0; length < 4; length++) {
		const bytes = new ArrayBuffer(length);
		expect(() => Font.load(bytes)).toThrow(RangeError);
		await expect(Font.loadAsync(bytes)).rejects.toThrow(RangeError);
	}

	const woff = new Uint8Array([0x77, 0x4f, 0x46, 0x46]).buffer;
	expect(() => Font.load(woff)).toThrow("WOFF format is not supported");
	await expect(Font.loadAsync(woff)).rejects.toThrow("WOFF format is not supported");
	const woff2 = new Uint8Array([0x77, 0x4f, 0x46, 0x32]).buffer;
	expect(() => Font.load(woff2)).toThrow("WOFF2 requires async loading");
});
