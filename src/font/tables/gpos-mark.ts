import {
	lazyRows as attachmentRows,
	LazyRows,
	rowTable,
} from "../../layout/structures/lazy-rows.ts";
export { attachmentRows };

import {
	type Coverage,
	parseCoverage,
	parseCoverageAt,
} from "../../layout/structures/coverage.ts";
import type { VariationIndexTable } from "../../layout/structures/device.ts";
import type { GlyphPosition, int16, uint16 } from "../../types.ts";
import {
	type Reader,
	tableView,
	uint16At,
	uint32At,
} from "../binary/reader.ts";
import type { GposLookup, VariationDelta } from "./gpos.ts";

const xVariation = Symbol("xVariation");
const yVariation = Symbol("yVariation");

/** Anchor point for attachment */
export interface Anchor {
	[xVariation]?: VariationIndexTable;
	[yVariation]?: VariationIndexTable;
	xCoordinate: int16;
	yCoordinate: int16;
	/** Contour point index (format 2) */
	anchorPoint?: uint16;
	/** Device table offsets (format 3) */
	xDeviceOffset?: uint16;
	yDeviceOffset?: uint16;
}

/** Mark record */
export interface MarkRecord {
	markClass: uint16;
	markAnchor: Anchor;
}

/** Mark array */
export interface MarkArray {
	[attachmentRows]?: LazyRows<MarkRecord>;
	markRecords: MarkRecord[];
}

/** Base record for mark-to-base */
export interface BaseRecord {
	baseAnchors: (Anchor | null)[]; // One per mark class
}

/** Ligature attach record */
export interface LigatureAttach {
	componentRecords: ComponentRecord[];
}

/** Component record for ligature */
export interface ComponentRecord {
	ligatureAnchors: (Anchor | null)[]; // One per mark class
}

/** Mark2 record for mark-to-mark */
export interface Mark2Record {
	mark2Anchors: (Anchor | null)[]; // One per mark1 class
}

/** Cursive attachment lookup (Type 3) */
export interface CursivePosLookup extends GposLookup {
	type: 3;
	subtables: CursivePosSubtable[];
}

export interface CursivePosSubtable {
	coverage: Coverage;
	entryExitRecords: EntryExitRecord[];
}

export interface EntryExitRecord {
	entryAnchor: Anchor | null;
	exitAnchor: Anchor | null;
}

/** Mark-to-base attachment lookup (Type 4) */
export interface MarkBasePosLookup extends GposLookup {
	type: 4;
	subtables: MarkBasePosSubtable[];
}

export interface MarkBasePosSubtable {
	[attachmentRows]?: LazyRows<BaseRecord>;
	markCoverage: Coverage;
	baseCoverage: Coverage;
	markClassCount: uint16;
	markArray: MarkArray;
	baseArray: BaseRecord[];
}

/** Mark-to-ligature attachment lookup (Type 5) */
export interface MarkLigaturePosLookup extends GposLookup {
	type: 5;
	subtables: MarkLigaturePosSubtable[];
}

export interface MarkLigaturePosSubtable {
	[attachmentRows]?: LazyRows<LigatureAttach>;
	markCoverage: Coverage;
	ligatureCoverage: Coverage;
	markClassCount: uint16;
	markArray: MarkArray;
	ligatureArray: LigatureAttach[];
}

/** Mark-to-mark attachment lookup (Type 6) */
export interface MarkMarkPosLookup extends GposLookup {
	type: 6;
	subtables: MarkMarkPosSubtable[];
}

export interface MarkMarkPosSubtable {
	[attachmentRows]?: LazyRows<Mark2Record>;
	mark1Coverage: Coverage;
	mark2Coverage: Coverage;
	markClassCount: uint16;
	mark1Array: MarkArray;
	mark2Array: Mark2Record[];
}

// Parsing functions

function coordinates(xy: number): Anchor {
	// Sign-extend each design coordinate independently.
	return { xCoordinate: xy >> 16, yCoordinate: (xy << 16) >> 16 };
}

// Format 3 shares the device offsets with VariationIndex records.
// Keep the public offsets intact and resolve only variation references.
function readVariation(
	reader: Reader,
	offset: number,
	anchor: Anchor,
	key: typeof xVariation | typeof yVariation,
) {
	if (offset < 10) return;
	const start = reader.offset - 10 + offset;
	if (start + 6 > reader.length) return;
	const index = reader.sliceFrom(start);
	const deltaSetOuterIndex = index.uint16(),
		deltaSetInnerIndex = index.uint16();
	if (index.uint16() === 0x8000)
		Object.defineProperty(anchor, key, {
			value: { deltaSetOuterIndex, deltaSetInnerIndex },
		});
}

/** Apply the variation part of an attachment after its design coordinates. */
export function adjustMarkAnchor(
	pos: GlyphPosition,
	base: Anchor,
	mark: Anchor,
	delta: VariationDelta,
) {
	// Design coordinates are integers. A per-anchor resolver already
	// returns integers, while a per-attachment resolver retains fractions.
	const x =
		(base[xVariation] ? delta(base[xVariation]) : 0) -
		(mark[xVariation] ? delta(mark[xVariation]) : 0);
	pos.xOffset += Math.round(x);
	pos.yOffset += Math.round(anchorYDelta(base, mark, delta));
}

export function anchorX(anchor: Anchor, delta?: VariationDelta): number {
	return (
		anchor.xCoordinate +
		(delta && anchor[xVariation] ? delta(anchor[xVariation]) : 0)
	);
}

export function anchorY(anchor: Anchor, delta?: VariationDelta): number {
	return (
		anchor.yCoordinate +
		(delta && anchor[yVariation] ? delta(anchor[yVariation]) : 0)
	);
}

export function anchorYDelta(
	base: Anchor,
	mark: Anchor,
	delta: VariationDelta,
) {
	return (
		(base[yVariation] ? delta(base[yVariation]) : 0) -
		(mark[yVariation] ? delta(mark[yVariation]) : 0)
	);
}

export function parseAnchor(reader: Reader): Anchor {
	reader.ensureRemaining(6);
	const format = reader.uint16();
	const anchor = coordinates(reader.int32());

	if (format === 2) {
		reader.ensureRemaining(2);
		anchor.anchorPoint = reader.uint16();
	} else if (format === 3) {
		reader.ensureRemaining(4);
		anchor.xDeviceOffset = reader.uint16();
		anchor.yDeviceOffset = reader.uint16();
		readVariation(reader, anchor.xDeviceOffset, anchor, xVariation);
		readVariation(reader, anchor.yDeviceOffset, anchor, yVariation);
	}

	return anchor;
}

export function parseAnchorAt(reader: Reader, offset: number): Anchor | null {
	if (offset === 0) return null;
	return reader.readAt(offset, parseAnchor);
}

export function parseMarkArray(reader: Reader): MarkArray {
	reader.ensureRemaining(2);
	const markCount = reader.uint16();
	reader.ensureRemaining(markCount * 4);
	const data = reader[tableView]();
	const markRecords: MarkRecord[] = new Array(markCount);
	for (let i = 0; i < markCount; i++) {
		const entry = reader.uint32();
		const markClass = entry >>> 16;
		const offset = entry & 0xffff;
		// Format 1 contains only coordinates. Leave the cursor on the next
		// record and keep the full parser for extensions and short reads.
		const markAnchor =
			offset + 6 <= data.byteLength && data.getUint16(offset) === 1
				? coordinates(data.getInt32(offset + 2))
				: reader.readAt(offset, parseAnchor);
		markRecords[i] = { markClass, markAnchor };
	}
	return { markRecords };
}

// Reject a truncated offset matrix up front. Mark lookups decode the
// anchors only when both glyphs match their respective coverages.
function anchorRowCount(reader: Reader, start: number, classes: number) {
	reader.seek(start);
	reader.ensureRemaining(2);
	const count = reader.uint16();
	reader.ensureRemaining(count * classes * 2);
	return count;
}

// Format 1 stores only a signed coordinate pair. Keep the full parser
// for contour points, variation offsets and truncated anchors.
function attachmentAnchor(reader: Reader, offset: number): Anchor {
	if (offset + 6 <= reader.length && reader[uint16At](offset) === 1)
		return coordinates(reader[uint32At](offset + 2));
	reader.seek(offset);
	return parseAnchor(reader);
}

// Mark and target records share one reader. Each access starts at the
// requested row, even if a previous anchor was truncated.
function readAnchorRow(
	reader: Reader,
	start: number,
	index: number,
	classes: number,
) {
	const row = start + 2 + 2 * index * classes;
	const anchors = new Array<Anchor | null>(classes);
	for (let j = 0; j < classes; j++) {
		const offset = reader[uint16At](row + 2 * j);
		anchors[j] = offset ? attachmentAnchor(reader, start + offset) : null;
	}
	return anchors;
}

function markRows(reader: Reader, offset: number): MarkArray {
	reader.seek(offset);
	reader.ensureRemaining(2);
	const count = reader.uint16();
	reader.ensureRemaining(count * 4);
	const rows = new LazyRows(new Array<MarkRecord>(count), (index) => {
		const entry = reader[uint32At](offset + 2 + index * 4);
		return {
			markClass: entry >>> 16,
			markAnchor: attachmentAnchor(reader, offset + (entry & 0xffff)),
		};
	});
	return markRecords({}, rows);
}

export function getMarkRecord(array: MarkArray, index: number) {
	const rows = array[attachmentRows];
	return rows
		? (rows.rows[index] ?? rows.read(index))
		: array.markRecords[index];
}

function anchorMatrix<T>(
	reader: Reader,
	start: number,
	classes: number,
	record: (anchors: (Anchor | null)[]) => T,
) {
	const count = anchorRowCount(reader, start, classes);
	return new LazyRows(new Array<T>(count), (index) =>
		record(readAnchorRow(reader, start, index, classes)),
	);
}

const markRecords = rowTable("markRecords");
const baseTable = rowTable("baseArray");
const ligatureTable = rowTable("ligatureArray");
const markTable = rowTable("mark2Array");

export function parseCursivePos(
	reader: Reader,
	subtableOffsets: number[],
): CursivePosSubtable[] {
	const subtables: CursivePosSubtable[] = [];

	for (let i = 0; i < subtableOffsets.length; i++) {
		const offset = subtableOffsets[i]!;
		const r = reader.sliceFrom(offset);
		r.ensureRemaining(2);
		const format = r.uint16();

		if (format === 1) {
			r.ensureRemaining(4);
			const coverageOffset = r.offset16();
			const entryExitCount = r.uint16();

			r.ensureRemaining(entryExitCount * 4);
			const coverage = parseCoverageAt(r, coverageOffset);
			const entryExitRecords: EntryExitRecord[] = new Array(entryExitCount);
			for (let j = 0; j < entryExitCount; j++) {
				const entryAnchor = parseAnchorAt(r, r.offset16());
				const exitAnchor = parseAnchorAt(r, r.offset16());
				entryExitRecords[j] = { entryAnchor, exitAnchor };
			}
			subtables.push({ coverage, entryExitRecords });
		}
	}

	return subtables;
}

// GPOS 4, 5 and 6 share a format 1 header. The coverage and array
// offsets are relative to the subtable. Each array owns its anchor offsets.
function parseAttachments<T>(
	reader: Reader,
	offsets: number[],
	make: (
		mark: Coverage,
		target: Coverage,
		classes: number,
		marks: MarkArray,
		subtable: Reader,
		start: number,
	) => T,
): T[] {
	const subtables: T[] = [];
	for (const offset of offsets) {
		const r = reader.sliceFrom(offset);
		r.ensureRemaining(2);
		if (r.uint16() !== 1) continue;
		r.ensureRemaining(10);
		const coverages = r.uint32();
		const classes = r.uint16();
		const arrays = r.uint32();
		r.seek(coverages >>> 16);
		const mark = parseCoverage(r);
		r.seek(coverages & 0xffff);
		const target = parseCoverage(r);
		const marks = markRows(r, arrays >>> 16);
		subtables.push(make(mark, target, classes, marks, r, arrays & 0xffff));
	}
	return subtables;
}

export function parseMarkBasePos(
	reader: Reader,
	offsets: number[],
): MarkBasePosSubtable[] {
	return parseAttachments(
		reader,
		offsets,
		(
			markCoverage,
			baseCoverage,
			markClassCount,
			markArray,
			subtable,
			start,
		) => {
			const rows = anchorMatrix(
				subtable,
				start,
				markClassCount,
				(baseAnchors) => ({ baseAnchors }),
			);
			return baseTable(
				{ markCoverage, baseCoverage, markClassCount, markArray },
				rows,
			);
		},
	);
}

export function parseMarkLigaturePos(
	reader: Reader,
	offsets: number[],
): MarkLigaturePosSubtable[] {
	return parseAttachments(
		reader,
		offsets,
		(
			markCoverage,
			ligatureCoverage,
			markClassCount,
			markArray,
			subtable,
			start,
		) => {
			subtable.seek(start);
			subtable.ensureRemaining(2);
			const count = subtable.uint16();
			subtable.ensureRemaining(count * 2);
			const attachment = (index: number) =>
				start + subtable[uint16At](start + 2 + index * 2);
			// Validate all component matrices now. Read individual anchors on demand.
			for (let i = 0; i < count; i++)
				anchorRowCount(subtable, attachment(i), markClassCount);
			const rows = new LazyRows(new Array<LigatureAttach>(count), (index) => {
				const base = attachment(index);
				const components = anchorRowCount(subtable, base, markClassCount);
				const componentRecords = new Array<ComponentRecord>(components);
				for (let j = 0; j < components; j++)
					componentRecords[j] = {
						ligatureAnchors: readAnchorRow(subtable, base, j, markClassCount),
					};
				return { componentRecords };
			});
			return ligatureTable(
				{ markCoverage, ligatureCoverage, markClassCount, markArray },
				rows,
			);
		},
	);
}

export function parseMarkMarkPos(
	reader: Reader,
	offsets: number[],
): MarkMarkPosSubtable[] {
	return parseAttachments(
		reader,
		offsets,
		(
			mark1Coverage,
			mark2Coverage,
			markClassCount,
			mark1Array,
			subtable,
			start,
		) => {
			const rows = anchorMatrix(
				subtable,
				start,
				markClassCount,
				(mark2Anchors) => ({ mark2Anchors }),
			);
			return markTable(
				{ mark1Coverage, mark2Coverage, markClassCount, mark1Array },
				rows,
			);
		},
	);
}
