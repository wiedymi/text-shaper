import {
	type ClassDef,
	parseClassDefAt,
} from "../../layout/structures/class-def.ts";
import {
	type Coverage,
	parseCoverage,
} from "../../layout/structures/coverage.ts";
import type { GlyphId, uint16 } from "../../types.ts";
import { GlyphClass } from "../../types.ts";
import type { Reader } from "../binary/reader.ts";
import { type ItemVariationStore, parseItemVariationStore } from "./hvar.ts";

/** Attach point for a glyph */
export interface AttachPoint {
	pointIndices: uint16[];
}

/** Ligature caret for a ligature glyph */
export interface LigatureCaret {
	caretValues: number[];
}

/** Internal access to a parsed filter for the duration of one lookup. */
export const markSetCoverage = Symbol("markSetCoverage");

/** Mark glyph sets */
export interface MarkGlyphSets {
	[markSetCoverage]?(index: number): Coverage | undefined;
	/** Check if glyph is in mark set */
	has(setIndex: number, glyphId: GlyphId): boolean;
}

/** Glyph Definition table */
export interface GdefTable {
	version: { major: number; minor: number };

	/** Glyph class definitions (Base=1, Ligature=2, Mark=3, Component=4) */
	glyphClassDef: ClassDef;

	/** Attachment point list (optional) */
	attachList: Map<GlyphId, AttachPoint> | null;

	/** Ligature caret list (optional) */
	ligCaretList: Map<GlyphId, LigatureCaret> | null;

	/** Mark attachment class definitions */
	markAttachClassDef: ClassDef;

	/** Mark glyph sets (version 1.2+) */
	markGlyphSets: MarkGlyphSets | null;
	/** Shared variation data for GPOS value records (version 1.3+). */
	readonly itemVariationStore?: ItemVariationStore | null;
}

export function parseGdef(source: Reader): GdefTable {
	const reader = source.offset ? source.sliceFrom(source.offset) : source;
	const majorVersion = reader.uint16();
	const minorVersion = reader.uint16();

	const glyphClassDefOffset = reader.offset16();
	const attachListOffset = reader.offset16();
	const ligCaretListOffset = reader.offset16();
	const markAttachClassDefOffset = reader.offset16();

	let markGlyphSetsDefOffset = 0;
	if (majorVersion === 1 && minorVersion >= 2) {
		markGlyphSetsDefOffset = reader.offset16();
	}

	const storeOffset =
		majorVersion === 1 && minorVersion >= 3 && reader.hasRemaining(4)
			? reader.offset32()
			: 0;

	// Parse glyph class definitions
	const glyphClassDef = parseClassDefAt(reader, glyphClassDefOffset);

	// Shaping uses glyph classes. Editors can request attachment points and
	// caret positions separately without decoding both lists on every load.
	let attachList: GdefTable["attachList"] | undefined;
	let ligCaretList: GdefTable["ligCaretList"] | undefined;

	// Parse mark attachment class definitions
	const markAttachClassDef = parseClassDefAt(reader, markAttachClassDefOffset);

	// A font may define many mark sets even if no active lookup filters marks.
	// Keep the public field writable and only retain a successfully parsed table.
	const markGlyphSets = markGlyphSetsDefOffset
		? deferredMarkSets(reader, markGlyphSetsDefOffset)
		: null;

	const table: GdefTable = {
		version: { major: majorVersion, minor: minorVersion },
		glyphClassDef,
		get attachList() {
			if (attachList === undefined)
				attachList = attachListOffset
					? parseAttachList(reader.sliceFrom(attachListOffset))
					: null;
			return attachList;
		},
		set attachList(value) {
			if (Object.isFrozen(table)) throw new TypeError("Frozen GDEF table");
			if (this === table) attachList = value;
			else
				Object.defineProperty(this, "attachList", {
					value,
					writable: true,
					configurable: true,
					enumerable: true,
				});
		},
		get ligCaretList() {
			if (ligCaretList === undefined)
				ligCaretList = ligCaretListOffset
					? parseLigCaretList(reader.sliceFrom(ligCaretListOffset))
					: null;
			return ligCaretList;
		},
		set ligCaretList(value) {
			if (Object.isFrozen(table)) throw new TypeError("Frozen GDEF table");
			if (this === table) ligCaretList = value;
			else
				Object.defineProperty(this, "ligCaretList", {
					value,
					writable: true,
					configurable: true,
					enumerable: true,
				});
		},
		markAttachClassDef,
		markGlyphSets,
	};
	if (storeOffset >= 18 && storeOffset + 8 <= reader.length) {
		let store: ItemVariationStore | null | undefined;
		Object.defineProperty(table, "itemVariationStore", {
			get() {
				if (store === undefined) {
					try {
						const data = reader.sliceFrom(storeOffset);
						store =
							data.peek(() => data.uint16()) === 1
								? parseItemVariationStore(data)
								: null;
					} catch {
						// Ignore malformed optional deltas and retain the base positioning.
						store = null;
					}
				}
				return store;
			},
		});
	}
	return table;
}

export function parseAttachList(reader: Reader): Map<GlyphId, AttachPoint> {
	const start = reader.offset;
	const coverageOffset = reader.offset16();
	const glyphCount = reader.uint16();

	// Read attach point offsets
	const attachPointOffsets = reader.uint16Array(glyphCount);

	// Parse coverage to get glyph IDs
	const coverageReader = reader.sliceFrom(start + coverageOffset);
	const format = coverageReader.uint16();

	const glyphIds: GlyphId[] = [];
	if (format === 1) {
		const count = coverageReader.uint16();
		for (let i = 0; i < count; i++) {
			glyphIds.push(coverageReader.uint16());
		}
	} else if (format === 2) {
		const rangeCount = coverageReader.uint16();
		for (let i = 0; i < rangeCount; i++) {
			const start = coverageReader.uint16();
			const end = coverageReader.uint16();
			coverageReader.skip(2); // startCoverageIndex
			for (let g = start; g <= end; g++) {
				glyphIds.push(g);
			}
		}
	}

	// Parse attach points
	const result = new Map<GlyphId, AttachPoint>();
	for (let i = 0; i < attachPointOffsets.length; i++) {
		const offset = attachPointOffsets[i]!;
		const glyphId = glyphIds[i];
		if (glyphId === undefined) continue;

		const pointReader = reader.sliceFrom(start + offset);
		const pointCount = pointReader.uint16();
		const typedIndices = pointReader.uint16Array(pointCount);
		const pointIndices = new Array(typedIndices.length);
		for (let j = 0; j < typedIndices.length; j++)
			pointIndices[j] = typedIndices[j];

		result.set(glyphId, { pointIndices });
	}

	return result;
}

export function parseLigCaretList(reader: Reader): Map<GlyphId, LigatureCaret> {
	const start = reader.offset;
	const coverageOffset = reader.offset16();
	const ligGlyphCount = reader.uint16();

	// Read ligature glyph offsets
	const ligGlyphOffsets = reader.uint16Array(ligGlyphCount);

	// Parse coverage to get glyph IDs
	const coverageReader = reader.sliceFrom(start + coverageOffset);
	const format = coverageReader.uint16();

	const glyphIds: GlyphId[] = [];
	if (format === 1) {
		const count = coverageReader.uint16();
		for (let i = 0; i < count; i++) {
			glyphIds.push(coverageReader.uint16());
		}
	} else if (format === 2) {
		const rangeCount = coverageReader.uint16();
		for (let i = 0; i < rangeCount; i++) {
			const start = coverageReader.uint16();
			const end = coverageReader.uint16();
			coverageReader.skip(2);
			for (let g = start; g <= end; g++) {
				glyphIds.push(g);
			}
		}
	}

	// Parse ligature glyphs
	const result = new Map<GlyphId, LigatureCaret>();
	for (let i = 0; i < ligGlyphOffsets.length; i++) {
		const offset = start + ligGlyphOffsets[i]!;
		const glyphId = glyphIds[i];
		if (glyphId === undefined) continue;

		const ligReader = reader.sliceFrom(offset);
		const caretCount = ligReader.uint16();
		const caretValueOffsets = ligReader.uint16Array(caretCount);

		const caretValues: number[] = [];
		for (let j = 0; j < caretValueOffsets.length; j++) {
			const caretOffset = caretValueOffsets[j]!;
			const caretReader = reader.sliceFrom(offset + caretOffset);
			const caretFormat = caretReader.uint16();

			if (caretFormat === 1) {
				// Design units
				caretValues.push(caretReader.int16());
			} else if (caretFormat === 2) {
				// Contour point
				caretValues.push(caretReader.uint16()); // point index
			} else if (caretFormat === 3) {
				// Design units + device table
				caretValues.push(caretReader.int16());
			}
		}

		result.set(glyphId, { caretValues });
	}

	return result;
}

function deferredMarkSets(reader: Reader, offset: number): MarkGlyphSets {
	let sets: (Coverage | undefined)[] | undefined;
	function coverage(index: number) {
		sets ??= readMarkSets(reader.sliceFrom(offset));
		return sets[index];
	}
	function has(index: number, id: GlyphId) {
		return coverage(index)?.covers(id) ?? false;
	}
	return {
		has,
		[markSetCoverage](index) {
			// A caller can override membership on a parsed font.
			return this.has === has ? coverage(index) : undefined;
		},
	};
}

function readMarkSets(reader: Reader) {
	const start = reader.offset;
	const _format = reader.uint16();
	const markSetCount = reader.uint16();

	// Keep long ranges compact. In particular, do not expand a single
	// coverage range into up to 65,536 hash set entries.
	reader.ensureRemaining(markSetCount * 4);
	const markSets = new Array<Coverage | undefined>(markSetCount);
	for (let i = 0; i < markSetCount; i++) {
		const table = reader.sliceFrom(start + reader.uint32());
		table.ensureRemaining(2);
		const format = table.peek(() => table.uint16());
		if (format === 1 || format === 2) markSets[i] = parseCoverage(table);
	}

	return markSets;
}

export function parseMarkGlyphSets(reader: Reader): MarkGlyphSets {
	const markSets = readMarkSets(reader);
	return {
		has(setIndex: number, glyphId: GlyphId): boolean {
			return markSets[setIndex]?.covers(glyphId) ?? false;
		},
	};
}

/** Get glyph class from GDEF */
export function getGlyphClass(
	gdef: GdefTable | null,
	glyphId: GlyphId,
): GlyphClass | 0 {
	if (!gdef) return 0;
	const cls = gdef.glyphClassDef.get(glyphId);
	return cls as GlyphClass | 0;
}

/** Check if glyph is a base glyph */
export function isBaseGlyph(gdef: GdefTable | null, glyphId: GlyphId): boolean {
	return getGlyphClass(gdef, glyphId) === GlyphClass.Base;
}

/** Check if glyph is a ligature */
export function isLigature(gdef: GdefTable | null, glyphId: GlyphId): boolean {
	return getGlyphClass(gdef, glyphId) === GlyphClass.Ligature;
}

/** Check if glyph is a mark */
export function isMark(gdef: GdefTable | null, glyphId: GlyphId): boolean {
	return getGlyphClass(gdef, glyphId) === GlyphClass.Mark;
}

/** Check if glyph is a component */
export function isComponent(gdef: GdefTable | null, glyphId: GlyphId): boolean {
	return getGlyphClass(gdef, glyphId) === GlyphClass.Component;
}
