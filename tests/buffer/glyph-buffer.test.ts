import { describe, expect, test } from "bun:test";
import { GlyphBuffer } from "../../src/buffer/glyph-buffer.ts";
import { Direction, type GlyphInfo, type GlyphPosition } from "../../src/types.ts";

function createInfo(glyphId: number, cluster: number, codepoint = 0): GlyphInfo {
	return { glyphId, cluster, mask: 0, codepoint };
}

function createPosition(xAdvance = 0, yAdvance = 0, xOffset = 0, yOffset = 0): GlyphPosition {
	return { xAdvance, yAdvance, xOffset, yOffset };
}

describe("GlyphBuffer", () => {
	describe("construction", () => {
		test("creates empty buffer", () => {
			const buffer = new GlyphBuffer();
			expect(buffer.length).toBe(0);
			expect(buffer.infos).toEqual([]);
			expect(buffer.positions).toEqual([]);
		});

		test("has default values", () => {
			const buffer = new GlyphBuffer();
			expect(buffer.direction).toBe(Direction.LTR);
			expect(buffer.script).toBe("Zyyy");
			expect(buffer.language).toBeNull();
		});

		test("withCapacity creates empty buffer with capacity hint", () => {
			const buffer = GlyphBuffer.withCapacity(10);
			// Lazy allocation - arrays start empty, objects created on demand
			expect(buffer.length).toBe(0);
		});
	});

	describe("initFromInfos", () => {
		test("initializes from glyph infos", () => {
			const buffer = new GlyphBuffer();
			const infos = [
				createInfo(1, 0, 0x41),
				createInfo(2, 1, 0x42),
			];
			buffer.initFromInfos(infos);

			expect(buffer.length).toBe(2);
			expect(buffer.infos).toBe(infos);
		});

		test("creates zeroed positions", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);

			expect(buffer.positions[0]).toEqual({
				xAdvance: 0,
				yAdvance: 0,
				xOffset: 0,
				yOffset: 0,
			});
		});

		test("positions array matches infos length", () => {
			const buffer = new GlyphBuffer();
			const infos = [createInfo(1, 0), createInfo(2, 1), createInfo(3, 2)];
			buffer.initFromInfos(infos);

			expect(buffer.positions.length).toBe(infos.length);
		});
	});

	describe("setAdvance", () => {
		test("sets advance width", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);
			buffer.setAdvance(0, 500);

			expect(buffer.positions[0].xAdvance).toBe(500);
			expect(buffer.positions[0].yAdvance).toBe(0);
		});

		test("sets both x and y advance", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);
			buffer.setAdvance(0, 500, 100);

			expect(buffer.positions[0].xAdvance).toBe(500);
			expect(buffer.positions[0].yAdvance).toBe(100);
		});

		test("handles out of bounds gracefully", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);
			buffer.setAdvance(10, 500); // No error thrown
		});
	});

	describe("addOffset", () => {
		test("adds to offset", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);
			buffer.addOffset(0, 10, 20);

			expect(buffer.positions[0].xOffset).toBe(10);
			expect(buffer.positions[0].yOffset).toBe(20);
		});

		test("accumulates offsets", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);
			buffer.addOffset(0, 10, 20);
			buffer.addOffset(0, 5, 10);

			expect(buffer.positions[0].xOffset).toBe(15);
			expect(buffer.positions[0].yOffset).toBe(30);
		});

		test("handles out of bounds gracefully", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);
			buffer.addOffset(10, 5, 5); // No error thrown
		});
	});

	describe("replaceGlyph", () => {
		test("replaces glyph ID", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);
			buffer.replaceGlyph(0, 100);

			expect(buffer.infos[0].glyphId).toBe(100);
		});

		test("preserves other info", () => {
			const buffer = new GlyphBuffer();
			const info = createInfo(1, 5, 0x41);
			info.mask = 0xff;
			buffer.initFromInfos([info]);
			buffer.replaceGlyph(0, 100);

			expect(buffer.infos[0].cluster).toBe(5);
			expect(buffer.infos[0].codepoint).toBe(0x41);
			expect(buffer.infos[0].mask).toBe(0xff);
		});

		test("handles out of bounds gracefully", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);
			buffer.replaceGlyph(10, 100); // No error thrown
		});
	});

	describe("insertGlyph", () => {
		test("inserts at beginning", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(2, 1)]);
			buffer.insertGlyph(0, createInfo(1, 0), createPosition(100));

			expect(buffer.length).toBe(2);
			expect(buffer.infos[0].glyphId).toBe(1);
			expect(buffer.infos[1].glyphId).toBe(2);
		});

		test("inserts at end", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);
			buffer.insertGlyph(1, createInfo(2, 1), createPosition(100));

			expect(buffer.length).toBe(2);
			expect(buffer.infos[1].glyphId).toBe(2);
		});

		test("inserts in middle", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(3, 2)]);
			buffer.insertGlyph(1, createInfo(2, 1), createPosition(100));

			expect(buffer.length).toBe(3);
			expect(buffer.infos[0].glyphId).toBe(1);
			expect(buffer.infos[1].glyphId).toBe(2);
			expect(buffer.infos[2].glyphId).toBe(3);
		});

		test("inserts position correctly", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);
			buffer.insertGlyph(0, createInfo(2, 0), createPosition(500, 0, 10, 20));

			expect(buffer.positions[0]).toEqual({
				xAdvance: 500,
				yAdvance: 0,
				xOffset: 10,
				yOffset: 20,
			});
		});
	});

	describe("removeRange", () => {
		test("removes single element", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1), createInfo(3, 2)]);
			buffer.removeRange(1, 2);

			expect(buffer.length).toBe(2);
			expect(buffer.infos[0].glyphId).toBe(1);
			expect(buffer.infos[1].glyphId).toBe(3);
		});

		test("removes multiple elements", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([
				createInfo(1, 0),
				createInfo(2, 1),
				createInfo(3, 2),
				createInfo(4, 3),
			]);
			buffer.removeRange(1, 3);

			expect(buffer.length).toBe(2);
			expect(buffer.infos[0].glyphId).toBe(1);
			expect(buffer.infos[1].glyphId).toBe(4);
		});

		test("removes from beginning", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1)]);
			buffer.removeRange(0, 1);

			expect(buffer.length).toBe(1);
			expect(buffer.infos[0].glyphId).toBe(2);
		});

		test("removes positions too", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1)]);
			buffer.setAdvance(0, 100);
			buffer.setAdvance(1, 200);
			buffer.removeRange(0, 1);

			expect(buffer.positions.length).toBe(1);
			expect(buffer.positions[0].xAdvance).toBe(200);
		});
	});

	describe("mergeClusters", () => {
		test("merges cluster values", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([
				createInfo(1, 0),
				createInfo(2, 1),
				createInfo(3, 2),
			]);
			buffer.mergeClusters(0, 2);

			expect(buffer.infos[0].cluster).toBe(0);
			expect(buffer.infos[1].cluster).toBe(0);
			expect(buffer.infos[2].cluster).toBe(0);
		});

		test("uses first cluster value", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([
				createInfo(1, 5),
				createInfo(2, 6),
				createInfo(3, 7),
			]);
			buffer.mergeClusters(0, 2);

			expect(buffer.infos[1].cluster).toBe(5);
			expect(buffer.infos[2].cluster).toBe(5);
		});

		test("handles invalid ranges", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);
			buffer.mergeClusters(5, 10); // No error
			buffer.mergeClusters(-1, 0); // No error
		});

		test("does nothing for start >= end", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1)]);
			buffer.mergeClusters(1, 0);

			expect(buffer.infos[0].cluster).toBe(0);
			expect(buffer.infos[1].cluster).toBe(1);
		});
	});

	describe("reverse", () => {
		test("reverses both arrays", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1), createInfo(3, 2)]);
			buffer.setAdvance(0, 100);
			buffer.setAdvance(1, 200);
			buffer.setAdvance(2, 300);
			buffer.reverse();

			expect(buffer.infos.map(i => i.glyphId)).toEqual([3, 2, 1]);
			expect(buffer.positions.map(p => p.xAdvance)).toEqual([300, 200, 100]);
		});

		test("handles empty buffer", () => {
			const buffer = new GlyphBuffer();
			buffer.reverse(); // No error
		});

		test("handles single element", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);
			buffer.reverse();

			expect(buffer.infos[0].glyphId).toBe(1);
		});
	});

	describe("reverseRange", () => {
		test("reverses subset of buffer", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([
				createInfo(1, 0),
				createInfo(2, 1),
				createInfo(3, 2),
				createInfo(4, 3),
			]);
			buffer.reverseRange(1, 3);

			expect(buffer.infos.map(i => i.glyphId)).toEqual([1, 3, 2, 4]);
		});

		test("reverses positions too", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1), createInfo(3, 2)]);
			buffer.setAdvance(0, 100);
			buffer.setAdvance(1, 200);
			buffer.setAdvance(2, 300);
			buffer.reverseRange(0, 3);

			expect(buffer.positions.map(p => p.xAdvance)).toEqual([300, 200, 100]);
		});
	});

	describe("getTotalAdvance", () => {
		test("sums advances", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1), createInfo(3, 2)]);
			buffer.setAdvance(0, 100);
			buffer.setAdvance(1, 200);
			buffer.setAdvance(2, 300);

			expect(buffer.getTotalAdvance()).toEqual({ x: 600, y: 0 });
		});

		test("includes y advance", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1)]);
			buffer.setAdvance(0, 100, 50);
			buffer.setAdvance(1, 200, 100);

			expect(buffer.getTotalAdvance()).toEqual({ x: 300, y: 150 });
		});

		test("returns zero for empty buffer", () => {
			const buffer = new GlyphBuffer();
			expect(buffer.getTotalAdvance()).toEqual({ x: 0, y: 0 });
		});
	});

	describe("serialize", () => {
		test("serializes basic glyphs", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1)]);
			buffer.setAdvance(0, 100);
			buffer.setAdvance(1, 200);

			const result = buffer.serialize();
			expect(result).toContain("1=0");
			expect(result).toContain("2=1");
		});

		test("includes offsets when present", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);
			buffer.setAdvance(0, 100);
			buffer.addOffset(0, 10, 20);

			const result = buffer.serialize();
			expect(result).toContain("@10,20");
		});

		test("includes advance when non-zero", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);
			buffer.setAdvance(0, 100);

			const result = buffer.serialize();
			expect(result).toContain("+100");
		});

		test("handles empty buffer", () => {
			const buffer = new GlyphBuffer();
			expect(buffer.serialize()).toBe("[]");
		});
	});

	describe("glyphIds", () => {
		test("returns array of glyph IDs", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1), createInfo(3, 2)]);

			expect(buffer.glyphIds()).toEqual([1, 2, 3]);
		});

		test("returns empty array for empty buffer", () => {
			const buffer = new GlyphBuffer();
			expect(buffer.glyphIds()).toEqual([]);
		});
	});

	describe("clusters", () => {
		test("returns array of cluster values", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 0), createInfo(3, 1)]);

			expect(buffer.clusters()).toEqual([0, 0, 1]);
		});
	});

	describe("iterator", () => {
		test("iterates over info/position pairs", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1)]);
			buffer.setAdvance(0, 100);
			buffer.setAdvance(1, 200);

			const pairs = [...buffer];
			expect(pairs.length).toBe(2);
			expect(pairs[0].info.glyphId).toBe(1);
			expect(pairs[0].position.xAdvance).toBe(100);
			expect(pairs[1].info.glyphId).toBe(2);
			expect(pairs[1].position.xAdvance).toBe(200);
		});

		test("works with for...of", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);
			buffer.setAdvance(0, 100);

			let count = 0;
			for (const { info, position } of buffer) {
				expect(info.glyphId).toBe(1);
				expect(position.xAdvance).toBe(100);
				count++;
			}
			expect(count).toBe(1);
		});
	});

	describe("properties", () => {
		test("direction can be set", () => {
			const buffer = new GlyphBuffer();
			buffer.direction = Direction.RTL;
			expect(buffer.direction).toBe(Direction.RTL);
		});

		test("script can be set", () => {
			const buffer = new GlyphBuffer();
			buffer.script = "Arab";
			expect(buffer.script).toBe("Arab");
		});

		test("language can be set", () => {
			const buffer = new GlyphBuffer();
			buffer.language = "ar";
			expect(buffer.language).toBe("ar");
		});
	});

	describe("reset", () => {
		test("clears buffer state", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1)]);
			buffer.markDeleted(0);
			buffer.reset();

			expect(buffer.length).toBe(0);
			expect(buffer.infos).toEqual([]);
			expect(buffer.positions).toEqual([]);
			expect(buffer.hasPendingDeletions()).toBe(false);
		});
	});

	describe("initFromCodepoints", () => {
		test("initializes from codepoints with custom mapper", () => {
			const buffer = new GlyphBuffer();
			const codepoints = [0x41, 0x42, 0x43]; // A, B, C
			const clusters = [0, 1, 2];
			const getGlyphId = (cp: number) => cp + 100;

			buffer.initFromCodepoints(codepoints, clusters, getGlyphId);

			expect(buffer.length).toBe(3);
			expect(buffer.infos[0].glyphId).toBe(165); // 0x41 + 100
			expect(buffer.infos[0].cluster).toBe(0);
			expect(buffer.infos[0].codepoint).toBe(0x41);
			expect(buffer.infos[0].mask).toBe(0xffffffff);
		});

		test("initializes positions to zero", () => {
			const buffer = new GlyphBuffer();
			const codepoints = [0x41];
			const clusters = [0];
			const getGlyphId = (cp: number) => cp;

			buffer.initFromCodepoints(codepoints, clusters, getGlyphId);

			expect(buffer.positions[0]).toEqual({
				xAdvance: 0,
				yAdvance: 0,
				xOffset: 0,
				yOffset: 0,
			});
		});

		test("expands pool when needed", () => {
			const buffer = new GlyphBuffer();
			const codepoints = [0x41, 0x42, 0x43, 0x44, 0x45];
			const clusters = [0, 1, 2, 3, 4];
			const getGlyphId = (cp: number) => cp;

			buffer.initFromCodepoints(codepoints, clusters, getGlyphId);

			expect(buffer.length).toBe(5);
			expect(buffer.infos.length).toBe(5);
			expect(buffer.positions.length).toBe(5);
		});

		test("reuses pool on subsequent calls", () => {
			const buffer = new GlyphBuffer();
			const getGlyphId = (cp: number) => cp;

			buffer.initFromCodepoints([0x41, 0x42], [0, 1], getGlyphId);
			const firstInfo = buffer.infos[0];

			buffer.initFromCodepoints([0x43, 0x44], [0, 1], getGlyphId);
			const secondInfo = buffer.infos[0];

			// Should reuse same object
			expect(firstInfo).toBe(secondInfo);
		});

		test("clears deletion state", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);
			buffer.markDeleted(0);

			const getGlyphId = (cp: number) => cp;
			buffer.initFromCodepoints([0x41], [0], getGlyphId);

			expect(buffer.hasPendingDeletions()).toBe(false);
		});
	});

	describe("initFromCodepointsWithFont", () => {
		test("initializes from codepoints with font", () => {
			const buffer = new GlyphBuffer();
			const codepoints = [0x41, 0x42];
			const clusters = [0, 1];
			const mockFont = {
				glyphId: (cp: number) => cp + 50,
			} as any;

			buffer.initFromCodepointsWithFont(codepoints, clusters, mockFont);

			expect(buffer.length).toBe(2);
			expect(buffer.infos[0].glyphId).toBe(115); // 0x41 + 50
			expect(buffer.infos[0].codepoint).toBe(0x41);
			expect(buffer.infos[0].cluster).toBe(0);
		});

		test("expands pool when needed", () => {
			const buffer = new GlyphBuffer();
			const codepoints = [0x41, 0x42, 0x43];
			const clusters = [0, 1, 2];
			const mockFont = {
				glyphId: (cp: number) => cp,
			} as any;

			buffer.initFromCodepointsWithFont(codepoints, clusters, mockFont);

			expect(buffer.length).toBe(3);
		});

		test("reuses pool objects", () => {
			const buffer = new GlyphBuffer();
			const mockFont = {
				glyphId: (cp: number) => cp,
			} as any;

			buffer.initFromCodepointsWithFont([0x41], [0], mockFont);
			const firstInfo = buffer.infos[0];

			buffer.initFromCodepointsWithFont([0x42], [0], mockFont);
			const secondInfo = buffer.infos[0];

			expect(firstInfo).toBe(secondInfo);
		});
	});

	describe("markDeleted and compact", () => {
		test("marks glyph for deletion", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1)]);
			buffer.markDeleted(0);

			expect(buffer.isDeleted(0)).toBe(true);
			expect(buffer.isDeleted(1)).toBe(false);
			expect(buffer.hasPendingDeletions()).toBe(true);
		});

		test("tracks deletion count", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1), createInfo(3, 2)]);
			buffer.markDeleted(0);
			buffer.markDeleted(2);

			expect(buffer.hasPendingDeletions()).toBe(true);
		});

		test("does not double-count deletions", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1)]);
			buffer.markDeleted(0);
			buffer.markDeleted(0);

			expect(buffer.hasPendingDeletions()).toBe(true);
		});

		test("compact removes marked glyphs", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([
				createInfo(1, 0),
				createInfo(2, 1),
				createInfo(3, 2),
			]);
			buffer.setAdvance(0, 100);
			buffer.setAdvance(1, 200);
			buffer.setAdvance(2, 300);
			buffer.markDeleted(1);
			buffer.compact();

			expect(buffer.length).toBe(2);
			expect(buffer.infos[0].glyphId).toBe(1);
			expect(buffer.infos[1].glyphId).toBe(3);
			expect(buffer.positions[0].xAdvance).toBe(100);
			expect(buffer.positions[1].xAdvance).toBe(300);
		});

		test("compact handles multiple deletions", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([
				createInfo(1, 0),
				createInfo(2, 1),
				createInfo(3, 2),
				createInfo(4, 3),
			]);
			buffer.markDeleted(0);
			buffer.markDeleted(2);
			buffer.compact();

			expect(buffer.length).toBe(2);
			expect(buffer.infos[0].glyphId).toBe(2);
			expect(buffer.infos[1].glyphId).toBe(4);
		});

		test("compact clears deletion state", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1)]);
			buffer.markDeleted(0);
			buffer.compact();

			expect(buffer.hasPendingDeletions()).toBe(false);
		});

		test("compact does nothing with no deletions", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1)]);
			buffer.compact();

			expect(buffer.length).toBe(2);
		});

		test("isDeleted returns false when no deletions", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0)]);

			expect(buffer.isDeleted(0)).toBe(false);
		});
	});

	describe("insertGlyph with deleted array", () => {
		test("expands deleted array on insert", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1)]);
			buffer.markDeleted(0);
			buffer.insertGlyph(1, createInfo(3, 1), createPosition(100));

			expect(buffer.length).toBe(3);
			expect(buffer.isDeleted(0)).toBe(true);
			expect(buffer.isDeleted(1)).toBe(false);
			expect(buffer.isDeleted(2)).toBe(false);
		});

		test("shifts deleted markers correctly", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([createInfo(1, 0), createInfo(2, 1), createInfo(3, 2)]);
			buffer.markDeleted(1);
			buffer.insertGlyph(1, createInfo(4, 1), createPosition(100));

			expect(buffer.isDeleted(1)).toBe(false);
			expect(buffer.isDeleted(2)).toBe(true);
		});
	});

	describe("removeRange with deleted array", () => {
		test("shrinks deleted array when needed", () => {
			const buffer = new GlyphBuffer();
			buffer.initFromInfos([
				createInfo(1, 0),
				createInfo(2, 1),
				createInfo(3, 2),
				createInfo(4, 3),
			]);
			buffer.markDeleted(0);
			buffer.removeRange(2, 4);

			expect(buffer.length).toBe(2);
		});
	});
});

describe("deferred deletion across buffer edits", () => {
	function sample() {
		const buffer = new GlyphBuffer();
		buffer.initFromInfos([1, 2, 3, 4].map((id) => createInfo(id, id - 1)));
		for (let i = 0; i < buffer.length; i++) buffer.setAdvance(i, 10 * (i + 1));
		return buffer;
	}

	test("removing a range moves later markers and clears removed ones", () => {
		const buffer = sample();
		buffer.markDeleted(1);
		buffer.markDeleted(3);
		buffer.removeRange(0, 2);
		expect(buffer.isDeleted(1)).toBe(true);
		buffer.removeRange(1, 2);
		expect(buffer.hasPendingDeletions()).toBe(false);
		buffer.compact();
		expect(buffer.infos.map((g) => g.glyphId)).toEqual([3]);
	});

	test("removing a prefix preserves the identity of a later deleted glyph", () => {
		const buffer = sample();
		buffer.markDeleted(2);
		buffer.removeRange(0, 1);
		buffer.compact();
		expect(buffer.infos.map((g) => g.glyphId)).toEqual([2, 4]);
		expect(buffer.positions.map((p) => p.xAdvance)).toEqual([20, 40]);
	});

	test("both reversals keep markers aligned with glyphs and positions", () => {
		const buffer = sample();
		buffer.markDeleted(0);
		buffer.reverseRange(0, 3);
		expect(buffer.isDeleted(2)).toBe(true);
		buffer.reverse();
		expect(buffer.isDeleted(1)).toBe(true);
		buffer.compact();
		expect(buffer.infos.map((g) => g.glyphId)).toEqual([4, 2, 3]);
		expect(buffer.positions.map((p) => p.xAdvance)).toEqual([40, 20, 30]);
	});

	test("reinitializing from infos drops old deletion markers", () => {
		const buffer = sample();
		buffer.markDeleted(0);
		buffer.initFromInfos([createInfo(5, 0)]);
		buffer.compact();
		expect(buffer.infos[0]?.glyphId).toBe(5);
	});

	test("invalid indices do not queue a deletion", () => {
		const buffer = sample();
		for (const index of [-1, 0.5, 4, NaN, Infinity]) buffer.markDeleted(index);
		expect(buffer.hasPendingDeletions()).toBe(false);
	});

	test("marker positions follow splice when inserting before the last glyph", () => {
		const buffer = sample();
		buffer.markDeleted(1);
		buffer.insertGlyph(-1, createInfo(5, 4), createPosition(50));
		buffer.compact();
		expect(buffer.infos.map((g) => g.glyphId)).toEqual([1, 3, 5, 4]);
	});
});
