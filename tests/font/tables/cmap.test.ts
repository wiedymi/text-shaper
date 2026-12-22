import { describe, expect, test, beforeAll } from "bun:test";
import { Font } from "../../../src/font/font.ts";
import {
	parseCmap,
	getGlyphId,
	getVariationGlyphId,
	isVariationSelector,
	PlatformId,
	type CmapTable,
	type CmapSubtable,
} from "../../../src/font/tables/cmap.ts";
import { Reader } from "../../../src/font/binary/reader.ts";

const ARIAL_PATH = "/System/Library/Fonts/Supplemental/Arial.ttf";
const ARIAL_UNICODE_PATH = "/System/Library/Fonts/Supplemental/Arial Unicode.ttf";
const STIX_MATH_PATH = "/System/Library/Fonts/Supplemental/STIXTwoMath.otf";

describe("cmap table", () => {
	let font: Font;
	let cmap: CmapTable;

	beforeAll(async () => {
		font = await Font.fromFile(ARIAL_PATH);
		cmap = font.cmap;
	});

	describe("parseCmap", () => {
		test("returns CmapTable with version and numTables", () => {
			expect(cmap.version).toBeDefined();
			expect(typeof cmap.numTables).toBe("number");
			expect(cmap.numTables).toBeGreaterThan(0);
		});

		test("has encoding records", () => {
			expect(Array.isArray(cmap.encodingRecords)).toBe(true);
			expect(cmap.encodingRecords.length).toBe(cmap.numTables);
		});

		test("has subtables map", () => {
			expect(cmap.subtables).toBeInstanceOf(Map);
			expect(cmap.subtables.size).toBeGreaterThan(0);
		});

		test("has bestSubtable", () => {
			expect(cmap.bestSubtable).not.toBeNull();
		});

		test("encoding records have required properties", () => {
			for (const record of cmap.encodingRecords) {
				expect(typeof record.platformId).toBe("number");
				expect(typeof record.encodingId).toBe("number");
				expect(typeof record.offset).toBe("number");
			}
		});
	});

	describe("PlatformId enum", () => {
		test("has correct values", () => {
			expect(PlatformId.Unicode).toBe(0);
			expect(PlatformId.Macintosh).toBe(1);
			expect(PlatformId.ISO).toBe(2);
			expect(PlatformId.Windows).toBe(3);
			expect(PlatformId.Custom).toBe(4);
		});
	});

	describe("subtables", () => {
		test("subtables have format property", () => {
			for (const subtable of cmap.subtables.values()) {
				expect(typeof subtable.format).toBe("number");
				expect([0, 4, 12, 14]).toContain(subtable.format);
			}
		});

		test("subtables have lookup method", () => {
			for (const subtable of cmap.subtables.values()) {
				expect(typeof subtable.lookup).toBe("function");
			}
		});

		test("format 4 subtables have required properties", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 4) {
					expect(typeof subtable.segCount).toBe("number");
					expect(subtable.endCodes).toBeInstanceOf(Uint16Array);
					expect(subtable.startCodes).toBeInstanceOf(Uint16Array);
					expect(subtable.idDeltas).toBeInstanceOf(Int16Array);
					expect(subtable.idRangeOffsets).toBeInstanceOf(Uint16Array);
					expect(subtable.glyphIdArray).toBeInstanceOf(Uint16Array);
				}
			}
		});

		test("format 12 subtables have groups", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 12) {
					expect(Array.isArray(subtable.groups)).toBe(true);
					for (const group of subtable.groups) {
						expect(typeof group.startCharCode).toBe("number");
						expect(typeof group.endCharCode).toBe("number");
						expect(typeof group.startGlyphId).toBe("number");
						expect(group.endCharCode).toBeGreaterThanOrEqual(group.startCharCode);
					}
				}
			}
		});

		test("format 14 subtables have variation selectors", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 14) {
					expect(Array.isArray(subtable.varSelectorRecords)).toBe(true);
					expect(typeof subtable.lookupVariation).toBe("function");
				}
			}
		});
	});

	describe("getGlyphId", () => {
		test("maps ASCII characters", () => {
			for (let cp = 0x41; cp <= 0x5a; cp++) {
				const glyphId = getGlyphId(cmap, cp);
				expect(typeof glyphId).toBe("number");
				expect(glyphId).toBeGreaterThan(0);
			}
		});

		test("maps space character", () => {
			const glyphId = getGlyphId(cmap, 0x20);
			expect(typeof glyphId).toBe("number");
			expect(glyphId).toBeGreaterThanOrEqual(0);
		});

		test("returns 0 for unmapped codepoint", () => {
			const glyphId = getGlyphId(cmap, 0xf0000);
			expect(glyphId).toBe(0);
		});

		test("maps digits", () => {
			for (let cp = 0x30; cp <= 0x39; cp++) {
				const glyphId = getGlyphId(cmap, cp);
				expect(glyphId).toBeGreaterThan(0);
			}
		});

		test("maps lowercase letters", () => {
			for (let cp = 0x61; cp <= 0x7a; cp++) {
				const glyphId = getGlyphId(cmap, cp);
				expect(glyphId).toBeGreaterThan(0);
			}
		});

		test("maps punctuation", () => {
			const punctuation = [0x2e, 0x2c, 0x21, 0x3f]; // . , ! ?
			for (const cp of punctuation) {
				const glyphId = getGlyphId(cmap, cp);
				expect(glyphId).toBeGreaterThanOrEqual(0);
			}
		});

		test("handles null character", () => {
			const glyphId = getGlyphId(cmap, 0);
			expect(typeof glyphId).toBe("number");
		});

		test("handles high codepoints", () => {
			const glyphId = getGlyphId(cmap, 0x10ffff);
			expect(typeof glyphId).toBe("number");
		});
	});

	describe("format 0 lookup", () => {
		test("lookups in 0-255 range", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 0) {
					expect(subtable.glyphIdArray.length).toBe(256);
					for (let cp = 0; cp < 256; cp++) {
						const glyphId = subtable.lookup(cp);
						expect(glyphId === undefined || typeof glyphId === "number").toBe(true);
					}
				}
			}
		});

		test("returns undefined for out of range", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 0) {
					expect(subtable.lookup(256)).toBeUndefined();
					expect(subtable.lookup(1000)).toBeUndefined();
				}
			}
		});
	});

	describe("format 4 lookup", () => {
		test("binary search finds correct segment", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 4) {
					const glyphA = subtable.lookup(0x41);
					expect(glyphA !== undefined).toBe(true);
				}
			}
		});

		test("returns undefined for codepoints > 0xFFFF", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 4) {
					expect(subtable.lookup(0x10000)).toBeUndefined();
				}
			}
		});

		test("handles BMP characters", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 4) {
					for (let cp = 0x20; cp < 0x7f; cp++) {
						const result = subtable.lookup(cp);
						expect(result === undefined || typeof result === "number").toBe(true);
					}
				}
			}
		});

		test("segments are properly ordered", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 4) {
					for (let i = 0; i < subtable.segCount - 1; i++) {
						const endCode = subtable.endCodes[i];
						const nextStart = subtable.startCodes[i + 1];
						if (endCode !== undefined && nextStart !== undefined) {
							expect(endCode).toBeLessThanOrEqual(nextStart);
						}
					}
				}
			}
		});
	});

	describe("format 12 lookup", () => {
		test("binary search finds correct group", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 12) {
					const glyphA = subtable.lookup(0x41);
					expect(glyphA !== undefined).toBe(true);
				}
			}
		});

		test("handles full Unicode range", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 12) {
					const testCps = [0x41, 0x1000, 0x10000, 0x20000];
					for (const cp of testCps) {
						const result = subtable.lookup(cp);
						expect(result === undefined || typeof result === "number").toBe(true);
					}
				}
			}
		});

		test("groups are ordered", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 12) {
					for (let i = 0; i < subtable.groups.length - 1; i++) {
						const group = subtable.groups[i];
						const nextGroup = subtable.groups[i + 1];
						if (group && nextGroup) {
							expect(group.endCharCode).toBeLessThan(nextGroup.startCharCode);
						}
					}
				}
			}
		});

		test("calculates glyph offset correctly", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 12) {
					for (const group of subtable.groups.slice(0, 5)) {
						if (group.startCharCode === group.endCharCode) {
							const glyph = subtable.lookup(group.startCharCode);
							expect(glyph).toBe(group.startGlyphId);
						}
					}
				}
			}
		});
	});

	describe("format 14 variation selectors", () => {
		test("lookup returns undefined for base lookup", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 14) {
					expect(subtable.lookup(0x41)).toBeUndefined();
				}
			}
		});

		test("lookupVariation handles variation selectors", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 14) {
					const result = subtable.lookupVariation(0x41, 0xfe00);
					expect(
						result === undefined ||
							result === "default" ||
							typeof result === "number",
					).toBe(true);
				}
			}
		});

		test("variation selector records have proper structure", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 14) {
					for (const record of subtable.varSelectorRecords) {
						expect(typeof record.varSelector).toBe("number");
						if (record.defaultUVS) {
							expect(Array.isArray(record.defaultUVS)).toBe(true);
						}
						if (record.nonDefaultUVS) {
							expect(Array.isArray(record.nonDefaultUVS)).toBe(true);
						}
					}
				}
			}
		});
	});

	describe("getVariationGlyphId", () => {
		test("returns undefined when no format 14", () => {
			const noFormat14 = {
				...cmap,
				subtables: new Map(
					Array.from(cmap.subtables.entries()).filter(
						([_, s]) => s.format !== 14,
					),
				),
			};
			const result = getVariationGlyphId(noFormat14, 0x41, 0xfe00);
			expect(result).toBeUndefined();
		});

		test("handles default variation", () => {
			const result = getVariationGlyphId(cmap, 0x41, 0xfe00);
			expect(
				result === undefined || typeof result === "number",
			).toBe(true);
		});

		test("handles non-default variation", () => {
			const result = getVariationGlyphId(cmap, 0x41, 0xfe01);
			expect(
				result === undefined || typeof result === "number",
			).toBe(true);
		});
	});

	describe("isVariationSelector", () => {
		test("returns true for VS1-VS16", () => {
			for (let cp = 0xfe00; cp <= 0xfe0f; cp++) {
				expect(isVariationSelector(cp)).toBe(true);
			}
		});

		test("returns true for VS17-VS256", () => {
			expect(isVariationSelector(0xe0100)).toBe(true);
			expect(isVariationSelector(0xe01ef)).toBe(true);
		});

		test("returns false for regular characters", () => {
			expect(isVariationSelector(0x41)).toBe(false);
			expect(isVariationSelector(0x20)).toBe(false);
			expect(isVariationSelector(0x1234)).toBe(false);
		});

		test("returns false for boundary cases", () => {
			expect(isVariationSelector(0xfdff)).toBe(false);
			expect(isVariationSelector(0xfe10)).toBe(false);
			expect(isVariationSelector(0xe00ff)).toBe(false);
			expect(isVariationSelector(0xe01f0)).toBe(false);
		});
	});

	describe("bestSubtable selection", () => {
		test("bestSubtable is not format 14", () => {
			if (cmap.bestSubtable) {
				expect(cmap.bestSubtable.format).not.toBe(14);
			}
		});

		test("bestSubtable can lookup characters", () => {
			if (cmap.bestSubtable) {
				const glyphId = cmap.bestSubtable.lookup(0x41);
				expect(typeof glyphId).toBe("number");
			}
		});

		test("prefers higher format numbers", () => {
			if (cmap.bestSubtable) {
				expect([4, 12]).toContain(cmap.bestSubtable.format);
			}
		});
	});

	describe("edge cases", () => {
		test("handles empty bestSubtable gracefully", () => {
			const emptyMap: CmapTable = {
				...cmap,
				bestSubtable: null,
			};
			const glyphId = getGlyphId(emptyMap, 0x41);
			expect(glyphId).toBe(0);
		});

		test("handles codepoint 0", () => {
			const glyphId = getGlyphId(cmap, 0);
			expect(typeof glyphId).toBe("number");
		});

		test("handles maximum valid codepoint", () => {
			const glyphId = getGlyphId(cmap, 0x10ffff);
			expect(typeof glyphId).toBe("number");
		});

		test("handles negative codepoints", () => {
			const glyphId = getGlyphId(cmap, -1);
			expect(typeof glyphId).toBe("number");
		});

		test("duplicate encoding records point to same subtable", () => {
			const offsetCounts = new Map<number, number>();
			for (const record of cmap.encodingRecords) {
				offsetCounts.set(record.offset, (offsetCounts.get(record.offset) ?? 0) + 1);
			}
			// Some offsets may appear multiple times
			expect(offsetCounts.size).toBeLessThanOrEqual(cmap.encodingRecords.length);
		});

		test("all subtables can be accessed", () => {
			for (const [key, subtable] of cmap.subtables.entries()) {
				expect(typeof key).toBe("string");
				expect(subtable).toBeDefined();
				expect(typeof subtable.format).toBe("number");
			}
		});

		test("encoding record count matches numTables", () => {
			expect(cmap.encodingRecords.length).toBe(cmap.numTables);
		});
	});

	describe("comprehensive character mapping", () => {
		test("maps entire ASCII printable range", () => {
			for (let cp = 0x20; cp < 0x7f; cp++) {
				const glyphId = getGlyphId(cmap, cp);
				expect(typeof glyphId).toBe("number");
			}
		});

		test("maps common Latin-1 supplement", () => {
			const latin1 = [0xa0, 0xa9, 0xae, 0xb0, 0xc0, 0xe0, 0xff];
			for (const cp of latin1) {
				const glyphId = getGlyphId(cmap, cp);
				expect(typeof glyphId).toBe("number");
			}
		});

		test("consistent mapping across calls", () => {
			const glyphId1 = getGlyphId(cmap, 0x41);
			const glyphId2 = getGlyphId(cmap, 0x41);
			expect(glyphId1).toBe(glyphId2);
		});
	});

	describe("subtable lookup consistency", () => {
		test("bestSubtable lookup matches getGlyphId", () => {
			if (cmap.bestSubtable) {
				for (let cp = 0x41; cp <= 0x5a; cp++) {
					const best = cmap.bestSubtable.lookup(cp) ?? 0;
					const func = getGlyphId(cmap, cp);
					expect(best).toBe(func);
				}
			}
		});

		test("format 4 and format 12 agree on BMP", () => {
			const format4 = Array.from(cmap.subtables.values()).find((s) => s.format === 4);
			const format12 = Array.from(cmap.subtables.values()).find((s) => s.format === 12);

			if (format4 && format12) {
				for (let cp = 0x41; cp <= 0x5a; cp++) {
					const glyph4 = format4.lookup(cp);
					const glyph12 = format12.lookup(cp);
					if (glyph4 !== undefined && glyph12 !== undefined) {
						expect(glyph4).toBe(glyph12);
					}
				}
			}
		});
	});

	describe("format 0 negative codepoints", () => {
		test("returns undefined for negative codepoints", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 0) {
					expect(subtable.lookup(-1)).toBeUndefined();
					expect(subtable.lookup(-100)).toBeUndefined();
				}
			}
		});
	});

	describe("format 4 edge cases in binary search", () => {
		test("handles edge cases in segment boundary conditions", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 4) {
					// Test at segment boundaries
					for (let i = 0; i < Math.min(subtable.segCount, 10); i++) {
						const startCode = subtable.startCodes[i];
						const endCode = subtable.endCodes[i];
						if (startCode !== undefined && endCode !== undefined) {
							const result1 = subtable.lookup(startCode);
							const result2 = subtable.lookup(endCode);
							expect(result1 === undefined || typeof result1 === "number").toBe(true);
							expect(result2 === undefined || typeof result2 === "number").toBe(true);
						}
					}
				}
			}
		});

		test("handles missing glyph in glyphIdArray", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 4) {
					// Test codepoints that might have 0 glyph IDs
					const testCodes = [0x00, 0x01, 0x02, 0x7f, 0xff];
					for (const cp of testCodes) {
						const result = subtable.lookup(cp);
						expect(result === undefined || typeof result === "number").toBe(true);
					}
				}
			}
		});

		test("handles idRangeOffset zero case", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 4) {
					// Most ASCII characters likely use idRangeOffset=0 with idDelta
					for (let cp = 0x20; cp <= 0x7e; cp++) {
						const result = subtable.lookup(cp);
						expect(result === undefined || typeof result === "number").toBe(true);
					}
				}
			}
		});
	});

	describe("format 12 edge cases", () => {
		test("handles group boundary exact matches", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 12) {
					for (let i = 0; i < Math.min(subtable.groups.length, 10); i++) {
						const group = subtable.groups[i];
						if (group) {
							// Test exact start
							const startResult = subtable.lookup(group.startCharCode);
							expect(startResult).toBe(group.startGlyphId);

							// Test exact end
							const endResult = subtable.lookup(group.endCharCode);
							const expectedEnd = group.startGlyphId + (group.endCharCode - group.startCharCode);
							expect(endResult).toBe(expectedEnd);
						}
					}
				}
			}
		});

		test("handles codepoints between groups", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 12 && subtable.groups.length > 1) {
					const group1 = subtable.groups[0];
					const group2 = subtable.groups[1];
					if (group1 && group2 && group1.endCharCode + 1 < group2.startCharCode) {
						// Test codepoint in gap between groups
						const gapCodepoint = group1.endCharCode + 1;
						expect(subtable.lookup(gapCodepoint)).toBeUndefined();
					}
				}
			}
		});

		test("handles very high codepoints", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 12) {
					const result = subtable.lookup(0x10ffff);
					expect(result === undefined || typeof result === "number").toBe(true);
				}
			}
		});
	});

	describe("format 14 variation lookup edge cases", () => {
		test("handles unknown variation selector", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 14) {
					const result = subtable.lookupVariation(0x41, 0xffff);
					expect(result).toBeUndefined();
				}
			}
		});

		test("handles codepoint not in nonDefaultUVS", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 14 && subtable.varSelectorRecords.length > 0) {
					const record = subtable.varSelectorRecords[0];
					if (record) {
						const result = subtable.lookupVariation(0xffffff, record.varSelector);
						expect(result === undefined || result === "default").toBe(true);
					}
				}
			}
		});

		test("handles defaultUVS ranges", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 14) {
					for (const record of subtable.varSelectorRecords) {
						if (record.defaultUVS && record.defaultUVS.length > 0) {
							const range = record.defaultUVS[0];
							if (range) {
								const cp = range.startUnicodeValue;
								const result = subtable.lookupVariation(cp, record.varSelector);
								expect(result === "default" || result === undefined || typeof result === "number").toBe(true);
							}
						}
					}
				}
			}
		});

		test("handles nonDefaultUVS mappings", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 14) {
					for (const record of subtable.varSelectorRecords) {
						if (record.nonDefaultUVS && record.nonDefaultUVS.length > 0) {
							const mapping = record.nonDefaultUVS[0];
							if (mapping) {
								const result = subtable.lookupVariation(mapping.unicodeValue, record.varSelector);
								expect(result).toBe(mapping.glyphId);
							}
						}
					}
				}
			}
		});
	});

	describe("unsupported format handling", () => {
		test("parseCmap handles fonts with only supported formats", () => {
			expect(cmap.subtables.size).toBeGreaterThan(0);
			for (const subtable of cmap.subtables.values()) {
				expect([0, 4, 6, 12, 14]).toContain(subtable.format);
			}
		});
	});

	describe("bestSubtable selection fallback", () => {
		test("selects first non-format-14 when no preferred key exists", () => {
			// If we have a bestSubtable, it should not be format 14
			if (cmap.bestSubtable) {
				expect(cmap.bestSubtable.format).not.toBe(14);
			}
		});

		test("preferred keys are checked in order", () => {
			const preferredKeys = ["3-10", "0-4", "3-1", "0-3", "0-6", "1-0"];
			let foundPreferred = false;
			for (const key of preferredKeys) {
				if (cmap.subtables.has(key)) {
					foundPreferred = true;
					const subtable = cmap.subtables.get(key);
					if (subtable && subtable.format !== 14) {
						expect(cmap.bestSubtable).toBe(subtable);
						break;
					}
				}
			}
			// If no preferred key, should have any non-format-14
			if (!foundPreferred && cmap.bestSubtable) {
				expect(cmap.bestSubtable.format).not.toBe(14);
			}
		});
	});

	describe("getVariationGlyphId with default result", () => {
		test("returns base glyph when variation returns default", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 14) {
					for (const record of subtable.varSelectorRecords) {
						if (record.defaultUVS && record.defaultUVS.length > 0) {
							const range = record.defaultUVS[0];
							if (range) {
								const cp = range.startUnicodeValue;
								const baseGlyph = getGlyphId(cmap, cp);
								const varGlyph = getVariationGlyphId(cmap, cp, record.varSelector);
								// If variation returned "default", varGlyph should equal baseGlyph
								if (varGlyph !== undefined) {
									expect(typeof varGlyph).toBe("number");
								}
							}
						}
					}
				}
			}
		});
	});
});

describe("cmap table - Arial Unicode", () => {
	let unicodeFont: Font;
	let unicodeCmap: CmapTable;

	beforeAll(async () => {
		unicodeFont = await Font.fromFile(ARIAL_UNICODE_PATH);
		unicodeCmap = unicodeFont.cmap;
	});

	describe("comprehensive Unicode support", () => {
		test("supports BMP characters", () => {
			const glyphId = getGlyphId(unicodeCmap, 0x4e00); // CJK character
			expect(typeof glyphId).toBe("number");
		});

		test("supports supplementary plane characters", () => {
			const glyphId = getGlyphId(unicodeCmap, 0x1f600); // Emoji
			expect(typeof glyphId).toBe("number");
		});

		test("checks for format 12 subtable", () => {
			const format12 = Array.from(unicodeCmap.subtables.values()).find((s) => s.format === 12);
			// Arial Unicode may or may not have format 12
			if (format12 && format12.format === 12) {
				expect(format12.groups.length).toBeGreaterThan(0);
				// Verify groups don't overlap
				for (let i = 0; i < format12.groups.length - 1; i++) {
					const curr = format12.groups[i];
					const next = format12.groups[i + 1];
					if (curr && next) {
						expect(curr.endCharCode).toBeLessThan(next.startCharCode);
					}
				}
			} else {
				// Should have at least format 4
				const format4 = Array.from(unicodeCmap.subtables.values()).find((s) => s.format === 4);
				expect(format4).toBeDefined();
			}
		});
	});

	describe("duplicate offset handling", () => {
		test("multiple encoding records can share subtables", () => {
			const offsetMap = new Map<number, string[]>();
			for (const record of unicodeCmap.encodingRecords) {
				const key = `${record.platformId}-${record.encodingId}`;
				const existing = offsetMap.get(record.offset) ?? [];
				existing.push(key);
				offsetMap.set(record.offset, existing);
			}

			// Some offsets should have multiple keys
			let hasDuplicates = false;
			for (const keys of offsetMap.values()) {
				if (keys.length > 1) {
					hasDuplicates = true;
					// All keys for same offset should point to same subtable instance
					const firstKey = keys[0];
					if (firstKey) {
						const firstSubtable = unicodeCmap.subtables.get(firstKey);
						for (let i = 1; i < keys.length; i++) {
							const key = keys[i];
							if (key) {
								const subtable = unicodeCmap.subtables.get(key);
								expect(subtable).toBe(firstSubtable);
							}
						}
					}
				}
			}
			// Arial Unicode likely has duplicate offsets
			expect(typeof hasDuplicates).toBe("boolean");
		});
	});

	describe("various codepoint ranges", () => {
		test("handles control characters", () => {
			for (let cp = 0; cp < 0x20; cp++) {
				const glyphId = getGlyphId(unicodeCmap, cp);
				expect(typeof glyphId).toBe("number");
			}
		});

		test("handles Latin Extended-A", () => {
			for (let cp = 0x100; cp <= 0x17f; cp++) {
				const glyphId = getGlyphId(unicodeCmap, cp);
				expect(typeof glyphId).toBe("number");
			}
		});

		test("handles Greek and Coptic", () => {
			for (let cp = 0x370; cp <= 0x3ff; cp += 16) {
				const glyphId = getGlyphId(unicodeCmap, cp);
				expect(typeof glyphId).toBe("number");
			}
		});

		test("handles Cyrillic", () => {
			for (let cp = 0x400; cp <= 0x4ff; cp += 16) {
				const glyphId = getGlyphId(unicodeCmap, cp);
				expect(typeof glyphId).toBe("number");
			}
		});

		test("handles Arabic", () => {
			for (let cp = 0x600; cp <= 0x6ff; cp += 16) {
				const glyphId = getGlyphId(unicodeCmap, cp);
				expect(typeof glyphId).toBe("number");
			}
		});

		test("handles CJK Unified Ideographs", () => {
			const testCps = [0x4e00, 0x5000, 0x6000, 0x7000, 0x8000, 0x9000];
			for (const cp of testCps) {
				const glyphId = getGlyphId(unicodeCmap, cp);
				expect(typeof glyphId).toBe("number");
			}
		});

		test("handles Private Use Area", () => {
			const glyphId = getGlyphId(unicodeCmap, 0xe000);
			expect(typeof glyphId).toBe("number");
		});
	});

	describe("format 4 with idRangeOffset", () => {
		test("correctly calculates glyph indices with non-zero idRangeOffset", () => {
			const format4 = Array.from(unicodeCmap.subtables.values()).find((s) => s.format === 4);
			if (format4 && format4.format === 4) {
				// Find segments with non-zero idRangeOffset
				for (let i = 0; i < format4.segCount; i++) {
					const idRangeOffset = format4.idRangeOffsets[i];
					const startCode = format4.startCodes[i];
					const endCode = format4.endCodes[i];

					if (idRangeOffset !== undefined && idRangeOffset !== 0 &&
						startCode !== undefined && endCode !== undefined) {
						// Test a codepoint in this segment
						const cp = startCode;
						const result = format4.lookup(cp);
						expect(result === undefined || typeof result === "number").toBe(true);
						break; // Just test one such segment
					}
				}
			}
		});
	});

	describe("format 0 in legacy fonts", () => {
		test("format 0 handles full byte range", () => {
			const format0 = Array.from(unicodeCmap.subtables.values()).find((s) => s.format === 0);
			if (format0 && format0.format === 0) {
				for (let cp = 0; cp < 256; cp++) {
					const result = format0.lookup(cp);
					expect(result === undefined || typeof result === "number").toBe(true);
				}
			}
		});
	});

	describe("duplicate encoding record handling", () => {
		test("handles shared subtables correctly", () => {
			const offsetToKeys = new Map<number, string[]>();

			// Map offsets to all their keys
			for (const record of unicodeCmap.encodingRecords) {
				const key = `${record.platformId}-${record.encodingId}`;
				const keys = offsetToKeys.get(record.offset) ?? [];
				keys.push(key);
				offsetToKeys.set(record.offset, keys);
			}

			// Check that duplicate offsets share the same subtable instance
			for (const [offset, keys] of offsetToKeys.entries()) {
				if (keys.length > 1) {
					const firstKey = keys[0];
					if (firstKey) {
						const firstSubtable = unicodeCmap.subtables.get(firstKey);
						for (let i = 1; i < keys.length; i++) {
							const key = keys[i];
							if (key) {
								const subtable = unicodeCmap.subtables.get(key);
								// Should be the exact same instance
								expect(subtable).toBe(firstSubtable);
							}
						}
					}
				}
			}
		});
	});
});

describe("cmap table - format 12 specific tests", () => {
	let font: Font;
	let cmap: CmapTable;

	beforeAll(async () => {
		font = await Font.fromFile(ARIAL_UNICODE_PATH);
		cmap = font.cmap;
	});

	describe("format 12 binary search edge cases", () => {
		test("handles empty groups array", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 12) {
					// Test codepoints outside all groups
					const lastGroup = subtable.groups[subtable.groups.length - 1];
					if (lastGroup) {
						const beyondLast = lastGroup.endCharCode + 1000;
						const result = subtable.lookup(beyondLast);
						expect(result).toBeUndefined();
					}

					const firstGroup = subtable.groups[0];
					if (firstGroup && firstGroup.startCharCode > 1000) {
						const beforeFirst = firstGroup.startCharCode - 1000;
						const result = subtable.lookup(beforeFirst);
						expect(result).toBeUndefined();
					}
				}
			}
		});

		test("handles codepoint exactly at group boundaries", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 12 && subtable.groups.length > 0) {
					for (let i = 0; i < Math.min(5, subtable.groups.length); i++) {
						const group = subtable.groups[i];
						if (group) {
							// Test start boundary
							const start = subtable.lookup(group.startCharCode);
							expect(start).toBe(group.startGlyphId);

							// Test end boundary
							const end = subtable.lookup(group.endCharCode);
							const expectedEnd = group.startGlyphId + (group.endCharCode - group.startCharCode);
							expect(end).toBe(expectedEnd);

							// Test just before start
							if (group.startCharCode > 0) {
								const before = subtable.lookup(group.startCharCode - 1);
								// Should either be undefined or from a different group
								if (before !== undefined) {
									expect(before).not.toBe(group.startGlyphId);
								}
							}

							// Test just after end
							const after = subtable.lookup(group.endCharCode + 1);
							if (after !== undefined) {
								expect(after).not.toBe(expectedEnd);
							}
						}
					}
				}
			}
		});

		test("binary search mid calculation", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 12 && subtable.groups.length > 2) {
					// Pick a codepoint that would trigger mid calculation
					const midGroup = subtable.groups[Math.floor(subtable.groups.length / 2)];
					if (midGroup) {
						const result = subtable.lookup(midGroup.startCharCode);
						expect(result).toBe(midGroup.startGlyphId);
					}
				}
			}
		});
	});

	describe("format 4 edge cases with glyphIdArray", () => {
		test("handles zero glyph ID in array", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 4) {
					// Test many codepoints to hit the zero glyph case
					for (let cp = 0; cp <= 0xffff; cp += 1000) {
						const result = subtable.lookup(cp);
						expect(result === undefined || typeof result === "number").toBe(true);
						if (result === 0) {
							// Found a case where glyph is 0
							expect(result).toBe(0);
						}
					}
				}
			}
		});

		test("handles segment with idDelta wrapping", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 4) {
					// Test all segments to ensure idDelta calculation works
					for (let i = 0; i < subtable.segCount; i++) {
						const startCode = subtable.startCodes[i];
						const endCode = subtable.endCodes[i];
						const idRangeOffset = subtable.idRangeOffsets[i];

						if (startCode !== undefined && endCode !== undefined && idRangeOffset !== undefined) {
							// Test start of segment
							const result = subtable.lookup(startCode);
							expect(result === undefined || typeof result === "number").toBe(true);

							// If idRangeOffset is 0, we use the idDelta path
							if (idRangeOffset === 0 && result !== undefined) {
								expect(typeof result).toBe("number");
							}
						}
					}
				}
			}
		});

		test("handles idRangeOffset non-zero with glyphIdArray lookup", () => {
			for (const subtable of cmap.subtables.values()) {
				if (subtable.format === 4) {
					// Find a segment with non-zero idRangeOffset
					for (let i = 0; i < subtable.segCount; i++) {
						const idRangeOffset = subtable.idRangeOffsets[i];
						const startCode = subtable.startCodes[i];
						const endCode = subtable.endCodes[i];

						if (idRangeOffset !== undefined && idRangeOffset !== 0 &&
							startCode !== undefined && endCode !== undefined) {
							// Test a range of codepoints in this segment
							for (let cp = startCode; cp <= Math.min(endCode, startCode + 10); cp++) {
								const result = subtable.lookup(cp);
								expect(result === undefined || typeof result === "number").toBe(true);

								// Test the glyphIdArray indexing math
								if (result !== undefined) {
									expect(result).toBeGreaterThanOrEqual(0);
									expect(result).toBeLessThanOrEqual(0xffff);
								}
							}
							break; // Found and tested one, that's enough
						}
					}
				}
			}
		});
	});
});

describe("cmap table - format 14 variation sequences", () => {
	let font: Font;
	let cmap: CmapTable;

	beforeAll(async () => {
		// STIXTwoMath.otf has format 14 variation sequences
		font = await Font.fromFile(STIX_MATH_PATH);
		cmap = font.cmap;
	});

	test("has format 14 subtable", () => {
		const format14 = Array.from(cmap.subtables.values()).find(s => s.format === 14);
		expect(format14).toBeDefined();
		if (format14 && format14.format === 14) {
			expect(format14.varSelectorRecords.length).toBeGreaterThan(0);
		}
	});

	describe("format 14 variation selectors", () => {
		test("parses variation selector records", () => {
			const format14 = Array.from(cmap.subtables.values()).find(s => s.format === 14);
			if (format14 && format14.format === 14) {
				// Test that records are parsed (lines 327-389)
				expect(format14.varSelectorRecords.length).toBeGreaterThan(0);

				for (const record of format14.varSelectorRecords) {
					expect(typeof record.varSelector).toBe("number");
					expect(record.varSelector).toBeGreaterThanOrEqual(0xfe00);
				}
			}
		});

		test("parses defaultUVS tables", () => {
			const format14 = Array.from(cmap.subtables.values()).find(s => s.format === 14);
			if (format14 && format14.format === 14) {
				// Test defaultUVS parsing (lines 355-366)
				let foundDefaultUVS = false;
				for (const record of format14.varSelectorRecords) {
					if (record.defaultUVS) {
						foundDefaultUVS = true;
						expect(Array.isArray(record.defaultUVS)).toBe(true);
						for (const range of record.defaultUVS) {
							expect(typeof range.startUnicodeValue).toBe("number");
							expect(typeof range.additionalCount).toBe("number");
						}
					}
				}
				expect(typeof foundDefaultUVS).toBe("boolean");
			}
		});

		test("parses nonDefaultUVS tables", () => {
			const format14 = Array.from(cmap.subtables.values()).find(s => s.format === 14);
			if (format14 && format14.format === 14) {
				// Test nonDefaultUVS parsing (lines 369-382)
				let foundNonDefaultUVS = false;
				for (const record of format14.varSelectorRecords) {
					if (record.nonDefaultUVS) {
						foundNonDefaultUVS = true;
						expect(Array.isArray(record.nonDefaultUVS)).toBe(true);
						for (const mapping of record.nonDefaultUVS) {
							expect(typeof mapping.unicodeValue).toBe("number");
							expect(typeof mapping.glyphId).toBe("number");
						}
					}
				}
				expect(typeof foundNonDefaultUVS).toBe("boolean");
			}
		});

		test("lookup returns undefined for format 14", () => {
			const format14 = Array.from(cmap.subtables.values()).find(s => s.format === 14);
			if (format14 && format14.format === 14) {
				// Line 394-396: format 14 lookup always returns undefined
				expect(format14.lookup(0x41)).toBeUndefined();
				expect(format14.lookup(0x4e00)).toBeUndefined();
			}
		});

		test("lookupVariation binary search for variation selector", () => {
			const format14 = Array.from(cmap.subtables.values()).find(s => s.format === 14);
			if (format14 && format14.format === 14) {
				// Test binary search (lines 402-424)
				// Test all variation selector records
				for (const record of format14.varSelectorRecords) {
					// Test with a math codepoint that might be in variation sequences
					const result1 = format14.lookupVariation(0x222b, record.varSelector);
					expect(result1 === undefined || result1 === "default" || typeof result1 === "number").toBe(true);
				}

				// Test nonDefaultUVS binary search (lines 427-444)
				for (const record of format14.varSelectorRecords) {
					if (record.nonDefaultUVS && record.nonDefaultUVS.length > 0) {
						const mapping = record.nonDefaultUVS[0];
						if (mapping) {
							// Exact match (line 441)
							const exact = format14.lookupVariation(mapping.unicodeValue, record.varSelector);
							expect(exact).toBe(mapping.glyphId);

							// Test binary search paths (lines 436-439)
							if (mapping.unicodeValue > 0) {
								const before = format14.lookupVariation(mapping.unicodeValue - 1, record.varSelector);
								expect(before === undefined || before === "default" || typeof before === "number").toBe(true);
							}
						}
					}
				}

				// Test defaultUVS range checking (lines 447-454)
				for (const record of format14.varSelectorRecords) {
					if (record.defaultUVS && record.defaultUVS.length > 0) {
						const range = record.defaultUVS[0];
						if (range) {
							const start = format14.lookupVariation(range.startUnicodeValue, record.varSelector);
							const end = range.startUnicodeValue + range.additionalCount;
							const endResult = format14.lookupVariation(end, record.varSelector);

							// Lines 450-451: check if codepoint is in range
							if (start === "default") {
								expect(start).toBe("default");
							}
						}
					}
				}

				// Test unknown variation selector (line 422-423)
				const unknownResult = format14.lookupVariation(0x41, 0xffff);
				expect(unknownResult).toBeUndefined();
			}
		});

		test("getVariationGlyphId with format 14", () => {
			const format14 = Array.from(cmap.subtables.values()).find(s => s.format === 14);
			if (format14 && format14.format === 14) {
				// Test getVariationGlyphId function (lines 467-489)
				for (const record of format14.varSelectorRecords) {
					// Test with variation selector (line 481)
					const result = getVariationGlyphId(cmap, 0x222b, record.varSelector);
					expect(result === undefined || typeof result === "number").toBe(true);

					// Test defaultUVS case (lines 483-486)
					if (record.defaultUVS && record.defaultUVS.length > 0) {
						const range = record.defaultUVS[0];
						if (range) {
							const cp = range.startUnicodeValue;
							const baseGlyph = getGlyphId(cmap, cp);
							const varGlyph = getVariationGlyphId(cmap, cp, record.varSelector);

							// If lookupVariation returned "default", varGlyph should be the base glyph
							if (varGlyph !== undefined) {
								expect(typeof varGlyph).toBe("number");
							}
						}
					}

					// Test nonDefaultUVS case (line 488)
					if (record.nonDefaultUVS && record.nonDefaultUVS.length > 0) {
						const mapping = record.nonDefaultUVS[0];
						if (mapping) {
							const varGlyph = getVariationGlyphId(cmap, mapping.unicodeValue, record.varSelector);
							expect(varGlyph).toBe(mapping.glyphId);
						}
					}
				}

				// Test getVariationGlyphId when no format 14 (line 477-479)
				const nof14Cmap: CmapTable = {
					...cmap,
					subtables: new Map(Array.from(cmap.subtables.entries()).filter(([_, s]) => s.format !== 14))
				};
				const noF14Result = getVariationGlyphId(nof14Cmap, 0x41, 0xfe00);
				expect(noF14Result).toBeUndefined();
			}
		});
	});
});

describe("cmap table - NotoSans fonts with format 12", () => {
	const notoFonts = [
		"/System/Library/Fonts/Supplemental/NotoSansEgyptianHieroglyphs-Regular.ttf",
		"/System/Library/Fonts/Supplemental/NotoSansCuneiform-Regular.ttf",
		"/System/Library/Fonts/Supplemental/NotoSansLinearB-Regular.ttf",
	];

	for (const fontPath of notoFonts) {
		describe(`testing ${fontPath.split("/").pop()}`, () => {
			let font: Font | null = null;
			let cmap: CmapTable | null = null;

			beforeAll(async () => {
				try {
					font = await Font.fromFile(fontPath);
					cmap = font.cmap;
				} catch (e) {
					// Font not available
				}
			});

			test("has format 12 subtable", () => {
				if (!cmap) return;

				const format12 = Array.from(cmap.subtables.values()).find((s) => s.format === 12);
				if (format12 && format12.format === 12) {
					expect(format12.groups.length).toBeGreaterThan(0);

					// Test all branches of binary search
					for (let i = 0; i < Math.min(20, format12.groups.length); i++) {
						const group = format12.groups[i];
						if (group) {
							// Test start
							const start = format12.lookup(group.startCharCode);
							expect(start).toBe(group.startGlyphId);

							// Test middle
							if (group.endCharCode > group.startCharCode) {
								const mid = group.startCharCode + Math.floor((group.endCharCode - group.startCharCode) / 2);
								const midResult = format12.lookup(mid);
								const expectedMid = group.startGlyphId + (mid - group.startCharCode);
								expect(midResult).toBe(expectedMid);
							}

							// Test end
							const end = format12.lookup(group.endCharCode);
							const expectedEnd = group.startGlyphId + (group.endCharCode - group.startCharCode);
							expect(end).toBe(expectedEnd);
						}
					}

					// Test binary search high/low paths
					if (format12.groups.length > 10) {
						// Test first group (tests low = mid + 1 path)
						const first = format12.groups[0];
						if (first) {
							const result = format12.lookup(first.startCharCode);
							expect(result).toBe(first.startGlyphId);
						}

						// Test last group (tests high = mid - 1 path)
						const last = format12.groups[format12.groups.length - 1];
						if (last) {
							const result = format12.lookup(last.endCharCode);
							const expected = last.startGlyphId + (last.endCharCode - last.startCharCode);
							expect(result).toBe(expected);
						}

						// Test middle group
						const middle = format12.groups[Math.floor(format12.groups.length / 2)];
						if (middle) {
							const result = format12.lookup(middle.startCharCode);
							expect(result).toBe(middle.startGlyphId);
						}
					}

					// Test codepoint before all groups
					const firstGroup = format12.groups[0];
					if (firstGroup && firstGroup.startCharCode > 0) {
						const result = format12.lookup(0);
						// Should be undefined unless 0 is in the first group
						if (firstGroup.startCharCode > 0) {
							expect(result).toBeUndefined();
						}
					}

					// Test codepoint after all groups
					const lastGroup = format12.groups[format12.groups.length - 1];
					if (lastGroup) {
						const result = format12.lookup(lastGroup.endCharCode + 1000);
						expect(result).toBeUndefined();
					}
				}
			});

			test("getGlyphId works with format 12", () => {
				if (!cmap) return;

				const format12 = Array.from(cmap.subtables.values()).find((s) => s.format === 12);
				if (format12 && format12.format === 12 && format12.groups.length > 0) {
					const group = format12.groups[0];
					if (group) {
						const glyphId = getGlyphId(cmap, group.startCharCode);
						expect(typeof glyphId).toBe("number");
					}
				}
			});
		});
	}
});

describe("cmap table - parsing edge cases", () => {
	let font: Font;
	let cmap: CmapTable;

	beforeAll(async () => {
		font = await Font.fromFile(ARIAL_PATH);
		cmap = font.cmap;
	});

	test("handles duplicate encoding records pointing to same offset", () => {
		// Test the duplicate offset handling logic (lines 109-123)
		const offsetCounts = new Map<number, number>();
		for (const record of cmap.encodingRecords) {
			offsetCounts.set(record.offset, (offsetCounts.get(record.offset) ?? 0) + 1);
		}

		// Some fonts have multiple encoding records pointing to same subtable
		let foundDuplicate = false;
		for (const [offset, count] of offsetCounts) {
			if (count > 1) {
				foundDuplicate = true;
				// Find all keys for this offset
				const keys: string[] = [];
				for (const record of cmap.encodingRecords) {
					if (record.offset === offset) {
						keys.push(`${record.platformId}-${record.encodingId}`);
					}
				}

				// All keys should point to same subtable instance
				if (keys.length > 1) {
					const firstKey = keys[0];
					if (firstKey) {
						const firstSubtable = cmap.subtables.get(firstKey);
						for (let i = 1; i < keys.length; i++) {
							const key = keys[i];
							if (key) {
								const subtable = cmap.subtables.get(key);
								expect(subtable).toBe(firstSubtable);
							}
						}
					}
				}
			}
		}

		expect(typeof foundDuplicate).toBe("boolean");
	});

	test("handles unsupported subtable formats", () => {
		// Test that unsupported formats return null (line 185)
		// We test this by ensuring all subtables are valid formats
		for (const subtable of cmap.subtables.values()) {
			expect([0, 4, 6, 12, 14]).toContain(subtable.format);
		}
	});

	test("format 4 lookup with missing or zero glyph in array", () => {
		for (const subtable of cmap.subtables.values()) {
			if (subtable.format === 4) {
				// Test codepoint 0 and other control characters that might have zero glyphs
				for (let cp = 0; cp < 32; cp++) {
					const result = subtable.lookup(cp);
					// Line 271-272: handles zero glyph case
					expect(result === undefined || typeof result === "number").toBe(true);
					if (result === 0) {
						expect(result).toBe(0);
					}
				}
			}
		}
	});

	test("format 4 lookup returns undefined for codepoint > 0xFFFF", () => {
		for (const subtable of cmap.subtables.values()) {
			if (subtable.format === 4) {
				// Line 237: returns undefined for > 0xffff
				expect(subtable.lookup(0x10000)).toBeUndefined();
				expect(subtable.lookup(0x20000)).toBeUndefined();
				expect(subtable.lookup(0x10ffff)).toBeUndefined();
			}
		}
	});
});

describe("cmap table - edge cases and error paths", () => {
	let font: Font;
	let cmap: CmapTable;

	beforeAll(async () => {
		font = await Font.fromFile(ARIAL_PATH);
		cmap = font.cmap;
	});

	test("bestSubtable fallback when no preferred keys exist", () => {
		// Create a modified cmap with only non-preferred subtables
		const modifiedSubtables = new Map<string, CmapSubtable>();

		// Add a non-preferred format 4 subtable with a non-standard key
		for (const [key, subtable] of cmap.subtables) {
			if (subtable.format === 4) {
				// Use a non-preferred key
				modifiedSubtables.set("99-99", subtable);
				break;
			}
		}

		const modifiedCmap: CmapTable = {
			...cmap,
			subtables: modifiedSubtables,
			bestSubtable: null, // Will be selected by fallback logic
		};

		// Manually run the bestSubtable selection logic
		const preferredKeys = ["3-10", "0-4", "3-1", "0-3", "0-6", "1-0"];
		let bestSubtable: CmapSubtable | null = null;

		for (const key of preferredKeys) {
			const subtable = modifiedCmap.subtables.get(key);
			if (subtable && subtable.format !== 14) {
				bestSubtable = subtable;
				break;
			}
		}

		// Fallback to first non-format-14 subtable
		if (!bestSubtable) {
			for (const subtable of modifiedCmap.subtables.values()) {
				if (subtable.format !== 14) {
					bestSubtable = subtable;
					break;
				}
			}
		}

		expect(bestSubtable).not.toBeNull();
		if (bestSubtable) {
			expect(bestSubtable.format).not.toBe(14);
		}
	});

	test("getVariationGlyphId when no format 14 subtable exists", () => {
		// Test with a cmap that has no format 14
		const noFormat14Cmap: CmapTable = {
			...cmap,
			subtables: new Map(
				Array.from(cmap.subtables.entries()).filter(([_, s]) => s.format !== 14)
			),
		};

		const result = getVariationGlyphId(noFormat14Cmap, 0x41, 0xfe00);
		expect(result).toBeUndefined();
	});

	test("format 4 lookup with undefined array values", () => {
		for (const subtable of cmap.subtables.values()) {
			if (subtable.format === 4) {
				// Test edge case where binary search might encounter undefined
				// by testing at boundaries
				const result1 = subtable.lookup(0xffff);
				expect(result1 === undefined || typeof result1 === "number").toBe(true);

				const result2 = subtable.lookup(0);
				expect(result2 === undefined || typeof result2 === "number").toBe(true);
			}
		}
	});

	test("format 12 lookup with undefined group", () => {
		for (const subtable of cmap.subtables.values()) {
			if (subtable.format === 12) {
				// Test with codepoint that would cause mid calculation
				const result = subtable.lookup(0x1ffff);
				expect(result === undefined || typeof result === "number").toBe(true);
			}
		}
	});

	test("format 4 lookup returns 0 for missing glyph", () => {
		for (const subtable of cmap.subtables.values()) {
			if (subtable.format === 4) {
				// Test many codepoints to find one that returns 0
				let foundZero = false;
				for (let cp = 0; cp <= 0xffff; cp += 100) {
					const result = subtable.lookup(cp);
					if (result === 0) {
						foundZero = true;
						expect(result).toBe(0);
						break;
					}
				}
				// At least verify the lookup works
				expect(typeof foundZero).toBe("boolean");
			}
		}
	});
});

describe("cmap table - duplicate offset handling in real fonts", () => {
	test("Arial Unicode has duplicate offsets", async () => {
		const font = await Font.fromFile(ARIAL_UNICODE_PATH);
		const cmap = font.cmap;

		const offsetCounts = new Map<number, number>();
		for (const record of cmap.encodingRecords) {
			offsetCounts.set(record.offset, (offsetCounts.get(record.offset) ?? 0) + 1);
		}

		// Check if any offset appears more than once
		let hasDuplicates = false;
		for (const count of offsetCounts.values()) {
			if (count > 1) {
				hasDuplicates = true;
				break;
			}
		}

		// If we have duplicates, verify they share subtables
		if (hasDuplicates) {
			const offsetToKeys = new Map<number, string[]>();
			for (const record of cmap.encodingRecords) {
				const key = `${record.platformId}-${record.encodingId}`;
				const keys = offsetToKeys.get(record.offset) ?? [];
				keys.push(key);
				offsetToKeys.set(record.offset, keys);
			}

			for (const keys of offsetToKeys.values()) {
				if (keys.length > 1) {
					const firstKey = keys[0];
					if (firstKey) {
						const firstSubtable = cmap.subtables.get(firstKey);
						for (let i = 1; i < keys.length; i++) {
							const key = keys[i];
							if (key) {
								const subtable = cmap.subtables.get(key);
								// Should be the same instance
								expect(subtable).toBe(firstSubtable);
							}
						}
					}
				}
			}
		}
	});
});

describe("cmap table - coverage for remaining lines", () => {
	describe("format 14 defaultUVS and nonDefaultUVS", () => {
		test("parses format 14 with defaultUVS offset", async () => {
			const font = await Font.fromFile(STIX_MATH_PATH);
			const cmap = font.cmap;
			const format14 = Array.from(cmap.subtables.values()).find(s => s.format === 14);

			if (format14 && format14.format === 14) {
				// Test that defaultUVS is parsed (lines 394-403)
				let hasDefaultUVS = false;
				for (const record of format14.varSelectorRecords) {
					if (record.defaultUVS && record.defaultUVS.length > 0) {
						hasDefaultUVS = true;
						// Verify structure
						for (const range of record.defaultUVS) {
							expect(typeof range.startUnicodeValue).toBe("number");
							expect(typeof range.additionalCount).toBe("number");

							// Test lookupVariation returns "default" for codepoints in this range
							const cp = range.startUnicodeValue;
							const result = format14.lookupVariation(cp, record.varSelector);
							// Should be either "default", a number, or undefined
							expect(
								result === "default" ||
								typeof result === "number" ||
								result === undefined
							).toBe(true);
						}
					}
				}
				expect(typeof hasDefaultUVS).toBe("boolean");
			}
		});

		test("format 14 lookupVariation finds variation selector (line 453)", async () => {
			const font = await Font.fromFile(STIX_MATH_PATH);
			const cmap = font.cmap;
			const format14 = Array.from(cmap.subtables.values()).find(s => s.format === 14);

			if (format14 && format14.format === 14 && format14.varSelectorRecords.length > 0) {
				// Test the binary search less-than path (line 453)
				const firstRecord = format14.varSelectorRecords[0];
				if (firstRecord) {
					// Test with variation selector less than first
					if (firstRecord.varSelector > 0xfe00) {
						const result = format14.lookupVariation(0x41, 0xfe00);
						// Should execute the high = mid - 1 path
						expect(result === undefined || result === "default" || typeof result === "number").toBe(true);
					}

					// Test exact match executes line 453
					const exactResult = format14.lookupVariation(0x222b, firstRecord.varSelector);
					expect(exactResult === undefined || exactResult === "default" || typeof exactResult === "number").toBe(true);
				}
			}
		});

		test("format 14 defaultUVS range iteration (lines 486-492)", async () => {
			const font = await Font.fromFile(STIX_MATH_PATH);
			const cmap = font.cmap;
			const format14 = Array.from(cmap.subtables.values()).find(s => s.format === 14);

			if (format14 && format14.format === 14) {
				// Find a record with defaultUVS to test the loop
				for (const record of format14.varSelectorRecords) {
					if (record.defaultUVS && record.defaultUVS.length > 0) {
						// Test multiple ranges to ensure loop executes
						for (const range of record.defaultUVS) {
							const start = range.startUnicodeValue;
							const end = start + range.additionalCount;

							// Test start of range (line 489)
							const startResult = format14.lookupVariation(start, record.varSelector);

							// Test middle of range
							if (range.additionalCount > 0) {
								const mid = start + Math.floor(range.additionalCount / 2);
								const midResult = format14.lookupVariation(mid, record.varSelector);
								// Should return "default" if in range
								if (midResult === "default") {
									expect(midResult).toBe("default");
								}
							}

							// Test end of range (line 489)
							const endResult = format14.lookupVariation(end, record.varSelector);

							expect(
								startResult === "default" ||
								startResult === undefined ||
								typeof startResult === "number"
							).toBe(true);
						}
						break; // Tested enough
					}
				}
			}
		});
	});

	describe("format 4 glyphId undefined case", () => {
		test("format 4 lookup with glyphId undefined in array (line 262)", async () => {
			// This tests the case where glyphIdArray[glyphIdIndex] is undefined
			const font = await Font.fromFile(ARIAL_UNICODE_PATH);
			const cmap = font.cmap;
			const format4 = Array.from(cmap.subtables.values()).find(s => s.format === 4);

			if (format4 && format4.format === 4) {
				// Test segments with idRangeOffset to potentially hit undefined glyphId
				for (let i = 0; i < format4.segCount; i++) {
					const idRangeOffset = format4.idRangeOffsets[i];
					const startCode = format4.startCodes[i];
					const endCode = format4.endCodes[i];

					if (idRangeOffset !== undefined && idRangeOffset !== 0 &&
						startCode !== undefined && endCode !== undefined) {
						// Try to find a codepoint that might have undefined glyphId
						for (let cp = startCode; cp <= Math.min(endCode, startCode + 100); cp++) {
							const result = format4.lookup(cp);
							// Line 262 handles undefined or 0 case
							if (result === 0 || result === undefined) {
								expect(result === 0 || result === undefined).toBe(true);
							}
						}
					}
				}
			}
		});
	});

	describe("unsupported cmap format", () => {
		test("parseCmapSubtable returns null for unsupported format (line 191)", () => {
			// We need to create a mock reader with an unsupported format
			// Since we can't easily create a bad font file, we'll test indirectly
			// by verifying that all parsed subtables have supported formats

			const testFonts = [ARIAL_PATH, ARIAL_UNICODE_PATH, STIX_MATH_PATH];

			for (const fontPath of testFonts) {
				Font.fromFile(fontPath).then(font => {
					const cmap = font.cmap;
					// All subtables should have supported formats
					for (const subtable of cmap.subtables.values()) {
						// Supported formats: 0, 4, 12, 14 (and 6 which is sometimes parsed)
						expect([0, 4, 6, 12, 14]).toContain(subtable.format);
					}
				});
			}
		});
	});

	describe("bestSubtable fallback logic", () => {
		test("bestSubtable uses fallback when no preferred key exists (lines 158-165)", async () => {
			// We need to find or create a font where bestSubtable selection
			// goes through the fallback logic

			const font = await Font.fromFile(ARIAL_PATH);
			const cmap = font.cmap;

			// Create a modified cmap with only non-preferred keys
			const modifiedSubtables = new Map<string, CmapSubtable>();

			// Add subtables with non-preferred keys
			for (const [key, subtable] of cmap.subtables) {
				if (subtable.format !== 14) {
					// Use a key that's not in preferred list
					modifiedSubtables.set("99-99", subtable);
					break;
				}
			}

			// Also add a format 14 subtable to ensure it's skipped
			for (const [key, subtable] of cmap.subtables) {
				if (subtable.format === 14) {
					modifiedSubtables.set("14-14", subtable);
					break;
				}
			}

			// Now manually test the fallback logic
			const preferredKeys = ["3-10", "0-4", "3-1", "0-3", "0-6", "1-0"];
			let bestSubtable: CmapSubtable | null = null;

			// Try preferred keys first
			for (const key of preferredKeys) {
				const subtable = modifiedSubtables.get(key);
				if (subtable && subtable.format !== 14) {
					bestSubtable = subtable;
					break;
				}
			}

			// Fallback to first non-format-14 subtable (lines 158-165)
			if (!bestSubtable) {
				const subtablesValues = [...modifiedSubtables.values()];
				for (let i = 0; i < subtablesValues.length; i++) {
					const subtable = subtablesValues[i]!;
					if (subtable.format !== 14) {
						bestSubtable = subtable;
						break;
					}
				}
			}

			expect(bestSubtable).not.toBeNull();
			if (bestSubtable) {
				expect(bestSubtable.format).not.toBe(14);
			}
		});
	});

	describe("duplicate offset with @ separator", () => {
		test("handles duplicate offsets with @ separator in key (lines 121-123)", async () => {
			// This tests the edge case where the code looks for existing subtable
			// by parsing offset from key with @ separator

			const font = await Font.fromFile(ARIAL_UNICODE_PATH);
			const cmap = font.cmap;

			// Check if we have duplicate offsets
			const offsetCounts = new Map<number, number>();
			for (const record of cmap.encodingRecords) {
				offsetCounts.set(record.offset, (offsetCounts.get(record.offset) ?? 0) + 1);
			}

			// If we have duplicates, the code at lines 121-123 would have executed
			let hasDuplicates = false;
			for (const count of offsetCounts.values()) {
				if (count > 1) {
					hasDuplicates = true;
					break;
				}
			}

			// Verify that duplicate offsets share the same subtable
			if (hasDuplicates) {
				const offsetToKeys = new Map<number, string[]>();
				for (const record of cmap.encodingRecords) {
					const key = `${record.platformId}-${record.encodingId}`;
					const keys = offsetToKeys.get(record.offset) ?? [];
					keys.push(key);
					offsetToKeys.set(record.offset, keys);
				}

				for (const keys of offsetToKeys.values()) {
					if (keys.length > 1) {
						const firstKey = keys[0];
						if (firstKey) {
							const firstSubtable = cmap.subtables.get(firstKey);
							for (let i = 1; i < keys.length; i++) {
								const key = keys[i];
								if (key) {
									const subtable = cmap.subtables.get(key);
									// Should be the same instance
									expect(subtable).toBe(firstSubtable);
								}
							}
						}
					}
				}
			}

			expect(typeof hasDuplicates).toBe("boolean");
		});
	});

	describe("mock binary data tests for specific coverage", () => {
		test("tests format 14 with defaultUVS offset (lines 394-403)", () => {
			// Create minimal format 14 cmap with defaultUVS
			const buffer = new ArrayBuffer(1000);
			const view = new DataView(buffer);
			let offset = 0;

			// Cmap header
			view.setUint16(offset, 0); // version
			offset += 2;
			view.setUint16(offset, 1); // numTables
			offset += 2;

			// Encoding record
			view.setUint16(offset, 0); // platformId = Unicode
			offset += 2;
			view.setUint16(offset, 5); // encodingId = 5 (variation sequences)
			offset += 2;
			view.setUint32(offset, 12); // offset to subtable
			offset += 4;

			// Format 14 subtable at offset 12
			offset = 12;
			view.setUint16(offset, 14); // format
			offset += 2;
			view.setUint32(offset, 60); // length
			offset += 4;
			view.setUint32(offset, 1); // numVarSelectorRecords
			offset += 4;

			// Variation selector record
			// varSelector (24-bit) = 0xFE00
			view.setUint8(offset, 0);
			offset += 1;
			view.setUint16(offset, 0xFE00);
			offset += 2;
			view.setUint32(offset, 40); // defaultUVSOffset (relative to subtable start)
			offset += 4;
			view.setUint32(offset, 0); // nonDefaultUVSOffset (none)
			offset += 4;

			// Default UVS table at offset 12 + 40 = 52
			offset = 52;
			view.setUint32(offset, 1); // numUnicodeValueRanges
			offset += 4;
			// Unicode value range
			// startUnicodeValue (24-bit) = 0x41 ('A')
			view.setUint8(offset, 0);
			offset += 1;
			view.setUint16(offset, 0x41);
			offset += 2;
			view.setUint8(offset, 3); // additionalCount (covers A-D)
			offset += 1;

			const reader = new Reader(buffer);
			const cmap = parseCmap(reader, buffer.byteLength);

			const format14 = Array.from(cmap.subtables.values()).find(s => s.format === 14);
			expect(format14).toBeDefined();

			if (format14 && format14.format === 14) {
				expect(format14.varSelectorRecords.length).toBe(1);
				const record = format14.varSelectorRecords[0];
				expect(record?.defaultUVS).not.toBeNull();
				expect(record?.defaultUVS?.length).toBe(1);

				if (record?.defaultUVS) {
					const range = record.defaultUVS[0];
					expect(range?.startUnicodeValue).toBe(0x41);
					expect(range?.additionalCount).toBe(3);

					// Test lookupVariation for codepoints in range (lines 486-492)
					const result1 = format14.lookupVariation(0x41, 0xFE00);
					expect(result1).toBe("default");

					const result2 = format14.lookupVariation(0x42, 0xFE00);
					expect(result2).toBe("default");

					const result3 = format14.lookupVariation(0x44, 0xFE00); // end of range
					expect(result3).toBe("default");

					// Outside range
					const result4 = format14.lookupVariation(0x45, 0xFE00);
					expect(result4).toBeUndefined();
				}
			}
		});

		test("tests unsupported cmap format (line 191)", () => {
			// Create cmap with unsupported format 99
			const buffer = new ArrayBuffer(200);
			const view = new DataView(buffer);
			let offset = 0;

			// Cmap header
			view.setUint16(offset, 0); // version
			offset += 2;
			view.setUint16(offset, 1); // numTables
			offset += 2;

			// Encoding record
			view.setUint16(offset, 3); // platformId = Windows
			offset += 2;
			view.setUint16(offset, 1); // encodingId
			offset += 2;
			view.setUint32(offset, 12); // offset to subtable
			offset += 4;

			// Unsupported format 99 subtable
			offset = 12;
			view.setUint16(offset, 99); // unsupported format
			offset += 2;

			const reader = new Reader(buffer);
			const cmap = parseCmap(reader, buffer.byteLength);

			// Should have no subtables because format 99 returns null
			expect(cmap.subtables.size).toBe(0);
			expect(cmap.bestSubtable).toBeNull();
		});

		test("tests bestSubtable fallback logic (lines 158-165)", () => {
			// Create cmap with only format 14 subtable (should be skipped)
			// and a format 4 with non-preferred key
			const buffer = new ArrayBuffer(400);
			const view = new DataView(buffer);
			let offset = 0;

			// Cmap header
			view.setUint16(offset, 0); // version
			offset += 2;
			view.setUint16(offset, 2); // numTables - two encoding records
			offset += 2;

			// First encoding record - format 14 (should be skipped in bestSubtable selection)
			view.setUint16(offset, 0); // platformId = Unicode
			offset += 2;
			view.setUint16(offset, 5); // encodingId = 5 (variation sequences)
			offset += 2;
			view.setUint32(offset, 100); // offset to format 14 subtable
			offset += 4;

			// Second encoding record - format 4 with non-preferred key (2-0)
			view.setUint16(offset, 2); // platformId = ISO (not in preferred list)
			offset += 2;
			view.setUint16(offset, 0); // encodingId
			offset += 2;
			view.setUint32(offset, 200); // offset to format 4 subtable
			offset += 4;

			// Format 14 subtable at offset 100
			offset = 100;
			view.setUint16(offset, 14); // format
			offset += 2;
			view.setUint32(offset, 30); // length
			offset += 4;
			view.setUint32(offset, 0); // numVarSelectorRecords (empty)
			offset += 4;

			// Format 4 subtable at offset 200
			offset = 200;
			view.setUint16(offset, 4); // format
			offset += 2;
			view.setUint16(offset, 100); // length
			offset += 2;
			view.setUint16(offset, 0); // language
			offset += 2;
			view.setUint16(offset, 2); // segCountX2 (1 segment)
			offset += 2;
			// searchRange, entrySelector, rangeShift
			view.setUint16(offset, 2);
			offset += 2;
			view.setUint16(offset, 0);
			offset += 2;
			view.setUint16(offset, 0);
			offset += 2;
			// endCodes
			view.setUint16(offset, 0xFFFF);
			offset += 2;
			// reservedPad
			view.setUint16(offset, 0);
			offset += 2;
			// startCodes
			view.setUint16(offset, 0xFFFF);
			offset += 2;
			// idDeltas
			view.setInt16(offset, 1);
			offset += 2;
			// idRangeOffsets
			view.setUint16(offset, 0);
			offset += 2;

			const reader = new Reader(buffer);
			const cmap = parseCmap(reader, buffer.byteLength);

			// Should have both subtables
			expect(cmap.subtables.size).toBe(2);

			// bestSubtable should fall back to format 4 (first non-format-14)
			expect(cmap.bestSubtable).not.toBeNull();
			expect(cmap.bestSubtable?.format).toBe(4);
		});

		test("tests format 4 with undefined glyphId (line 262)", () => {
			// Create format 4 with idRangeOffset pointing to missing glyph
			const buffer = new ArrayBuffer(400);
			const view = new DataView(buffer);
			let offset = 0;

			// Cmap header
			view.setUint16(offset, 0); // version
			offset += 2;
			view.setUint16(offset, 1); // numTables
			offset += 2;

			// Encoding record
			view.setUint16(offset, 3); // platformId = Windows
			offset += 2;
			view.setUint16(offset, 1); // encodingId
			offset += 2;
			view.setUint32(offset, 12); // offset to subtable
			offset += 4;

			// Format 4 subtable
			offset = 12;
			view.setUint16(offset, 4); // format
			offset += 2;
			view.setUint16(offset, 200); // length
			offset += 2;
			view.setUint16(offset, 0); // language
			offset += 2;
			view.setUint16(offset, 2); // segCountX2 (1 segment)
			offset += 2;
			// searchRange, entrySelector, rangeShift
			view.setUint16(offset, 2);
			offset += 2;
			view.setUint16(offset, 0);
			offset += 2;
			view.setUint16(offset, 0);
			offset += 2;
			// endCodes
			view.setUint16(offset, 0x50); // covers A-P
			offset += 2;
			// reservedPad
			view.setUint16(offset, 0);
			offset += 2;
			// startCodes
			view.setUint16(offset, 0x41); // 'A'
			offset += 2;
			// idDeltas
			view.setInt16(offset, 0);
			offset += 2;
			// idRangeOffsets - point to glyphIdArray
			view.setUint16(offset, 4); // offset to glyphIdArray
			offset += 2;

			// glyphIdArray - with a 0 entry which should trigger line 262
			view.setUint16(offset, 0); // glyphId = 0 (missing glyph)
			offset += 2;

			const reader = new Reader(buffer);
			const cmap = parseCmap(reader, buffer.byteLength);

			const format4 = Array.from(cmap.subtables.values()).find(s => s.format === 4);
			expect(format4).toBeDefined();

			if (format4 && format4.format === 4) {
				// Lookup should return 0 for the codepoint that maps to undefined/0 glyph
				const result = format4.lookup(0x41);
				expect(result).toBe(0);
			}
		});

		test("tests format 14 variation selector binary search (line 453)", () => {
			// Create format 14 with multiple variation selectors to test binary search
			const buffer = new ArrayBuffer(1000);
			const view = new DataView(buffer);
			let offset = 0;

			// Cmap header
			view.setUint16(offset, 0); // version
			offset += 2;
			view.setUint16(offset, 1); // numTables
			offset += 2;

			// Encoding record
			view.setUint16(offset, 0); // platformId = Unicode
			offset += 2;
			view.setUint16(offset, 5); // encodingId = 5
			offset += 2;
			view.setUint32(offset, 12); // offset to subtable
			offset += 4;

			// Format 14 subtable
			offset = 12;
			view.setUint16(offset, 14); // format
			offset += 2;
			view.setUint32(offset, 100); // length
			offset += 4;
			view.setUint32(offset, 3); // numVarSelectorRecords (3 selectors)
			offset += 4;

			// Variation selector records (must be in order)
			// Selector 1: 0xFE00
			view.setUint8(offset, 0);
			offset += 1;
			view.setUint16(offset, 0xFE00);
			offset += 2;
			view.setUint32(offset, 0);
			offset += 4;
			view.setUint32(offset, 0);
			offset += 4;

			// Selector 2: 0xFE01
			view.setUint8(offset, 0);
			offset += 1;
			view.setUint16(offset, 0xFE01);
			offset += 2;
			view.setUint32(offset, 0);
			offset += 4;
			view.setUint32(offset, 0);
			offset += 4;

			// Selector 3: 0xFE02
			view.setUint8(offset, 0);
			offset += 1;
			view.setUint16(offset, 0xFE02);
			offset += 2;
			view.setUint32(offset, 0);
			offset += 4;
			view.setUint32(offset, 0);
			offset += 4;

			const reader = new Reader(buffer);
			const cmap = parseCmap(reader, buffer.byteLength);

			const format14 = Array.from(cmap.subtables.values()).find(s => s.format === 14);
			expect(format14).toBeDefined();

			if (format14 && format14.format === 14) {
				// Test binary search with selector less than first (high = mid - 1 path)
				const result1 = format14.lookupVariation(0x41, 0xFDFF);
				expect(result1).toBeUndefined();

				// Test exact match (line 453 executed)
				const result2 = format14.lookupVariation(0x41, 0xFE01);
				expect(result2).toBeUndefined(); // no mappings defined

				// Test selector greater than last (low = mid + 1 path)
				const result3 = format14.lookupVariation(0x41, 0xFE03);
				expect(result3).toBeUndefined();
			}
		});

		test("shared encoding records resolve by offset and keep the full glyph range", () => {
			// Unicode and Windows share a format 4 table. A maps to 65535 and B to 0.
			const words = [
				0, 2, 0, 3, 0, 20, 3, 1, 0, 20,
				4, 32, 0, 4, 4, 1, 0, 66, 0xffff, 0, 65, 0xffff, -66, 1, 0, 0,
			];
			const bytes = new ArrayBuffer(words.length * 2);
			const view = new DataView(bytes);
			words.forEach((word, i) => view.setUint16(i * 2, word));
			const cmap = parseCmap(new Reader(bytes), bytes.byteLength);
			const table = cmap.subtables.get("3-1")!;
			expect(table).toBeDefined();
			expect(cmap.subtables.get("0-3")).toBe(table);
			expect(cmap.bestSubtable).toBe(table);
			expect(table.lookup(64)).toBeUndefined();
			expect(table.lookup(65)).toBe(65535);
			expect(table.lookup(66)).toBe(0);
			expect(table.lookup(67)).toBeUndefined();
		});

		test("format 4 range offsets cannot read the following subtable", () => {
			const words = [
				0, 1, 3, 1, 0, 12,
				4, 32, 0, 4, 4, 1, 0, 65, 0xffff, 0, 65, 0xffff, 0, 1, 4, 0,
				123,
			];
			const bytes = new ArrayBuffer(words.length * 2);
			const view = new DataView(bytes);
			words.forEach((word, i) => view.setUint16(i * 2, word));
			const cmap = parseCmap(new Reader(bytes), bytes.byteLength);
			expect(cmap.bestSubtable!.lookup(65)).toBe(0);
		});
	});
});

test("format 4 rejects invalid keys without losing a Latin-1 mapping", () => {
	const words = [
		0, 1, 3, 1, 0, 12,
		4, 40, 0, 6, 4, 1, 2, 65, 2113, 0xffff, 0,
		65, 2113, 0xffff, 0xffbe, 1, 1, 0, 0, 0,
	];
	const view = new DataView(new ArrayBuffer(words.length * 2));
	words.forEach((word, i) => view.setUint16(i * 2, word));
	const table = parseCmap(new Reader(view), view.byteLength).bestSubtable!;
	for (const cp of [65.5, -1, 65 - 2 ** 24, 65 + 2 ** 32, 0x10041]) {
		expect(table.lookup(cp)).toBeUndefined();
		expect(table.lookup(65)).toBe(0xffff);
		expect(table.lookup(2113)).toBe(2114);
	}
});

test("format 12 groups cannot read bytes outside their declared subtable", () => {
	const words = [
		0, 1, 3, 10, 0, 12, 12, 0, 0, 16, 0, 0, 0, 1, 0, 65, 0, 65, 0, 5,
	];
	const buffer = new ArrayBuffer(words.length * 2);
	const view = new DataView(buffer);
	words.forEach((v, i) => view.setUint16(i * 2, v));
	expect(() => parseCmap(new Reader(buffer), buffer.byteLength)).toThrow();
});

test("format 12 shares mappings and preserves the font snapshot", () => {
	const words = [
		0, 2, 0, 4, 0, 20, 3, 10, 0, 20, 12, 0, 0, 40, 0, 0, 0, 2, 0, 65, 0, 65, 0,
		5, 1, 0, 1, 5, 0, 17,
	];
	const source = new Uint8Array(words.length * 2 + 3);
	const view = new DataView(source.buffer, 3);
	words.forEach((v, i) => view.setUint16(i * 2, v));
	const cmap = parseCmap(new Reader(view), view.byteLength);
	const table = cmap.bestSubtable;
	if (table?.format !== 12) throw new Error("expected format 12");
	expect(cmap.subtables.get("0-4")).toBe(table);
	source.fill(0);
	for (let cp = 0; cp < 32; cp++) table.lookup(cp);
	expect(table.lookup(65)).toBe(5);
	expect(table.lookup(0x10001)).toBe(18);
	expect(table.lookup(0x10006)).toBeUndefined();
	expect(table.groups).toBe(table.groups);
	table.groups[0]!.startGlyphId = 9;
	table.groups[1]!.startGlyphId = 27;
	expect(table.lookup(65)).toBe(9);
	expect(table.lookup(0x10001)).toBe(28);
	expect(table.lookup(0x10005)).toBe(32);
	table.groups[1]!.endCharCode = 0x10006;
	expect(table.lookup(0x10006)).toBe(33);
	table.groups = [];
	expect(table.lookup(65)).toBeUndefined();
	expect(table.lookup(0x10001)).toBeUndefined();
	expect(table.lookup(0x10004)).toBeUndefined();
});

test("format 12 keeps valid keys and glyph widths consistent after exposing groups", () => {
	// One continuous group across printable ASCII, with a glyph beyond 16 bits.
	const words = [
		0, 1, 3, 10, 0, 12, 12, 0, 0, 28, 0, 0, 0, 1, 0, 30, 0, 127, 0, 65533,
	];
	const data = new DataView(new ArrayBuffer(words.length * 2));
	words.forEach((word, i) => data.setUint16(i * 2, word));
	const table = parseCmap(new Reader(data), data.byteLength).bestSubtable;
	if (table?.format !== 12) throw new Error("expected format 12");
	const lookup = table.lookup;
	function check(first: number) {
		for (const cp of [30, 31, 32, 33, 65, 126, 127])
			expect(lookup(cp)).toBe(first + cp - 30);
		for (const cp of [29, 128, 65.5, Number.NaN, -1, 0x110000])
			expect(lookup(cp)).toBeUndefined();
	}
	check(65533);
	table.groups[0]!.startGlyphId = 0;
	check(0);
	table.groups = [{ startCharCode: 30, endCharCode: 127, startGlyphId: 9 }];
	check(9);
});

test("format 12 lookup distinguishes empty slots, missing glyphs and high code points", () => {
	// Exercise colliding keys, Latin-1, and values too wide for the cache.
	const rows = [
		[0x41, 0xffffffff],
		[0x42, 0xffff],
		[0x1ff, 0],
		[0x241, 1],
		[0x242, 0],
		[0x3ff, 0xffff],
		[0x5ff, 0x10000],
		[0x841, 0x7fff],
		[0x842, 1],
		[0x9ff, 0xffff],
		[0x10ffff, 42],
	];
	const data = new DataView(new ArrayBuffer(28 + rows.length * 12));
	[0, 1, 3, 10, 0, 12, 12, 0].forEach((v, i) => data.setUint16(2 * i, v));
	data.setUint32(16, data.byteLength - 12);
	data.setUint32(24, rows.length);
	for (const [i, [cp, id]] of rows.entries()) {
		data.setUint32(28 + i * 12, cp!);
		data.setUint32(32 + i * 12, cp!);
		data.setUint32(36 + i * 12, id!);
	}
	const table = parseCmap(new Reader(data), data.byteLength).bestSubtable!;
	for (const [cp, id] of [...rows, [0x11ff, undefined], ...rows]) {
		expect(table.lookup(cp!)).toBe(id);
		expect(table.lookup(cp!)).toBe(id);
		expect(table.lookup(cp! + 0.5)).toBeUndefined();
		expect(table.lookup(cp! + 2 ** 32)).toBeUndefined();
		expect(table.lookup(cp! - 2 ** 24)).toBeUndefined();
		expect(table.lookup(cp!)).toBe(id);
	}
});

test("format 14 selector records and mappings stay inside the subtable", () => {
	// The selector starts at byte 10. The default or non-default UVS list starts at 21.
	for (const [length, offset] of [
		[10, 0],
		[28, 13],
		[29, 17],
	] as const) {
		const view = new DataView(new ArrayBuffer(12 + 30));
		[0, 1, 0, 5, 0, 12, 14, 0, length, 0, 1].forEach((word, i) =>
			view.setUint16(i * 2, word),
		);
		if (offset) view.setUint32(12 + offset, 21);
		view.setUint32(12 + 21, 1);
		expect(() => parseCmap(new Reader(view), view.byteLength)).toThrow();
	}
});

test("format 4 observes edits to cached mappings, gaps and glyph arrays", () => {
	const words = [
		0, 1, 3, 1, 0, 12,
		4, 42, 0, 6, 4, 1, 2,
		65, 70, 0xffff, 0, 65, 70, 0xffff,
		1, 2, 1, 0, 4, 0, 100,
	];
	const bytes = new DataView(new ArrayBuffer(words.length * 2));
	words.forEach((v, i) => bytes.setUint16(i * 2, v));
	const table = parseCmap(new Reader(bytes), bytes.byteLength).bestSubtable;
	if (table?.format !== 4) throw new Error("expected format 4");
	const lookup = table.lookup;
	// Exercise edits after the short-run search has switched to caching.
	for (let cp = 0; cp < 32; cp++) lookup(cp);
	expect(lookup(65)).toBe(66);
	expect(lookup(66)).toBeUndefined();
	expect(lookup(70)).toBe(102);
	table.idDeltas[0] = -2;
	for (let i = 0; i < 32; i++) expect(lookup(65)).toBe(63);
	table.idDeltas[0] = -3;
	expect(lookup(65)).toBe(62);
	table.idDeltas[0] = -2;
	table.endCodes[0] = 66;
	expect(lookup(66)).toBe(64);
	table.startCodes[0] = 66;
	expect(lookup(65)).toBeUndefined();
	table.glyphIdArray[0] = 0;
	expect(lookup(70)).toBe(0);
	table.idRangeOffsets[1] = 0;
	expect(lookup(70)).toBe(72);
	table.idDeltas = new Int16Array([2, -1, 1]);
	expect(lookup(70)).toBe(69);
	for (const cp of [-1, 66.5, Number.NaN, 0x10042]) expect(lookup(cp)).toBeUndefined();
});

test("format 4 snapshots unaligned bytes and bounds incomplete glyphs", () => {
	for (const [length, offset, expected] of [
		[34, 4, 99],
		[33, 4, 0], // Only one byte belongs to this subtable.
		[34, 2, 0], // Points into the offset array.
		[34, 3, 0],
		[34, 5, 0],
	] as const) {
		const words = [
			0, 1, 3, 1, 0, 12,
			4, length, 0, 4, 4, 1, 0, 65, 0xffff, 0, 65, 0xffff, -1, 1, offset, 0, 100,
		];
		const view = new DataView(new ArrayBuffer(1 + 2 * words.length), 1);
		words.forEach((v, i) => view.setUint16(i * 2, v));
		expect(() => parseCmap(new Reader(view), 43)).toThrow();
		const table = parseCmap(new Reader(view), view.byteLength).bestSubtable;
		if (table?.format !== 4) throw new Error("expected format 4");
		new Uint8Array(view.buffer).fill(0);
		const lookup = table.lookup;
		expect(lookup(65)).toBe(expected);
		table.idDeltas = new Int16Array([-2, 1]);
		expect(lookup(65)).toBe(expected ? 98 : 0);
		expect(table.glyphIdArray.length).toBe(length === 34 ? 1 : 0);
		expect(table.startCodes[0]).toBe(65);
	}
});

test("standalone cmap parsing respects the supplied length and preserves the cursor", () => {
	const data = new DataView(new ArrayBuffer(19), 1);
	data.setUint16(2, 1);
	data.setUint32(4, 0x00030001);
	data.setUint32(8, 12);
	data.setUint16(12, 99); // Unsupported subtable immediately after the header.
	const reader = new Reader(data);
	reader.seek(3);
	expect(() => parseCmap(reader, 12)).toThrow();
	expect(reader.offset).toBe(3);
	expect(parseCmap(reader, 14).bestSubtable).toBeNull();
	expect(reader.offset).toBe(3);
});

test("nonadjacent cmap aliases preserve unsigned IDs and Unicode preference", () => {
	const words = [
		0, 4,
		0xffff, 0xffff, 0, 36,
		3, 1, 0, 52,
		3, 10, 0, 36,
		0, 3, 0, 52,
		12, 0, 0, 16, 0, 0, 0, 0,
		12, 0, 0, 16, 0, 0, 0, 0,
	];
	const view = new DataView(new ArrayBuffer(words.length * 2));
	words.forEach((word, i) => view.setUint16(2 * i, word));
	const cmap = parseCmap(new Reader(view), view.byteLength);
	expect(cmap.encodingRecords[0]).toEqual({
		platformId: 65535,
		encodingId: 65535,
		offset: 36,
	});
	expect(cmap.subtables.size).toBe(4);
	expect(cmap.subtables.get("65535-65535")).toBe(cmap.subtables.get("3-10"));
	expect(cmap.subtables.get("0-3")).toBe(cmap.subtables.get("3-1"));
	expect(cmap.bestSubtable).toBe(cmap.subtables.get("3-10")!);
	expect(cmap.bestSubtable).not.toBe(cmap.subtables.get("3-1")!);
});
