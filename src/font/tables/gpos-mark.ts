import {
	type Coverage,
	parseCoverageAt,
} from "../../layout/structures/coverage.ts";
import type { VariationIndexTable } from "../../layout/structures/device.ts";
import type { GlyphPosition, int16, uint16 } from "../../types.ts";
import { type Reader, tableView } from "../binary/reader.ts";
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
function anchorRowCount(reader: Reader, classes: number): number {
	reader.ensureRemaining(2);
	const count = reader.uint16();
	reader.ensureRemaining(count * classes * 2);
	return count;
}

// Anchor offsets are relative to the start of this matrix.
function readAnchorRow(reader: Reader, classes: number) {
	const anchors: (Anchor | null)[] = new Array(classes);
	for (let j = 0; j < classes; j++)
		anchors[j] = parseAnchorAt(reader, reader.offset16());
	return anchors;
}

export const attachmentRows = Symbol("attachmentRows");

// Shaping needs only matching glyphs. Public array access fills the remaining
// rows, preserving the identity of records already used by the shaper.
class LazyRows<T> {
	constructor(
		readonly rows: T[],
		private decode?: (index: number) => T,
	) {}

	read(index: number): T | undefined {
		if (!this.decode) return this.rows[index];
		if (index < 0 || index >= this.rows.length) return;
		this.rows[index] ??= this.decode(index);
		return this.rows[index];
	}

	all(): T[] {
		if (this.decode) {
			for (let i = 0; i < this.rows.length; i++) this.read(i);
			this.decode = undefined;
		}
		return this.rows;
	}
}

// Mark anchors have offsets relative to the MarkArray. Keep all directory
// bounds eager, but decode only the marks that actually attach.
const markDescriptor = {
	enumerable: true,
	configurable: true,
	get(this: MarkArray) {
		return this[attachmentRows]!.all();
	},
	set(this: MarkArray, records: MarkRecord[]) {
		this[attachmentRows] = new LazyRows(records);
	},
};

function markRows(reader: Reader): MarkArray {
	reader.ensureRemaining(2);
	const count = reader.uint16();
	reader.ensureRemaining(count * 4);
	const rows = new LazyRows(new Array<MarkRecord>(count), (index) => {
		reader.seek(2 + index * 4);
		const entry = reader.uint32();
		reader.seek(entry & 0xffff);
		return { markClass: entry >>> 16, markAnchor: parseAnchor(reader) };
	});
	// A spread copy must carry only the public records. Otherwise an
	// override on the copy would still read from the original row cache.
	const array = Object.defineProperty({}, attachmentRows, {
		value: rows,
		writable: true,
	});
	return Object.defineProperty(
		array,
		"markRecords",
		markDescriptor,
	) as MarkArray;
}

export function getMarkRecord(array: MarkArray, index: number) {
	const rows = array[attachmentRows];
	return rows
		? (rows.rows[index] ?? rows.read(index))
		: array.markRecords[index];
}

function anchorMatrix<T>(
	reader: Reader,
	classes: number,
	record: (anchors: (Anchor | null)[]) => T,
) {
	return new LazyRows(
		new Array<T>(anchorRowCount(reader, classes)),
		(index) => {
			reader.seek(2 + index * classes * 2);
			return record(readAnchorRow(reader, classes));
		},
	);
}

function exposeRows(
	target: { [attachmentRows]?: unknown },
	key: string,
	value: unknown[],
) {
	target[attachmentRows] = undefined;
	Object.defineProperty(target, key, {
		value,
		writable: true,
		configurable: true,
		enumerable: true,
	});
}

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

export function parseMarkBasePos(
	reader: Reader,
	subtableOffsets: number[],
): MarkBasePosSubtable[] {
	const subtables: MarkBasePosSubtable[] = [];

	for (let i = 0; i < subtableOffsets.length; i++) {
		const offset = subtableOffsets[i]!;
		const r = reader.sliceFrom(offset);
		r.ensureRemaining(2);
		const format = r.uint16();

		if (format === 1) {
			r.ensureRemaining(10);
			const markCoverageOffset = r.offset16();
			const baseCoverageOffset = r.offset16();
			const markClassCount = r.uint16();
			const markArrayOffset = r.offset16();
			const baseArrayOffset = r.offset16();

			const markCoverage = parseCoverageAt(r, markCoverageOffset);
			const baseCoverage = parseCoverageAt(r, baseCoverageOffset);
			const markArray = markRows(r.sliceFrom(markArrayOffset));

			const rows = anchorMatrix(
				r.sliceFrom(baseArrayOffset),
				markClassCount,
				(baseAnchors) => ({ baseAnchors }),
			);
			subtables.push({
				[attachmentRows]: rows,
				markCoverage,
				baseCoverage,
				markClassCount,
				markArray,
				get baseArray() {
					const records = rows.all();
					this.baseArray = records;
					return records;
				},
				set baseArray(value: BaseRecord[]) {
					exposeRows(this, "baseArray", value);
				},
			});
		}
	}

	return subtables;
}

export function parseMarkLigaturePos(
	reader: Reader,
	subtableOffsets: number[],
): MarkLigaturePosSubtable[] {
	const subtables: MarkLigaturePosSubtable[] = [];

	for (let i = 0; i < subtableOffsets.length; i++) {
		const offset = subtableOffsets[i]!;
		const r = reader.sliceFrom(offset);
		r.ensureRemaining(2);
		const format = r.uint16();

		if (format === 1) {
			r.ensureRemaining(10);
			const markCoverageOffset = r.offset16();
			const ligatureCoverageOffset = r.offset16();
			const markClassCount = r.uint16();
			const markArrayOffset = r.offset16();
			const ligatureArrayOffset = r.offset16();

			const markCoverage = parseCoverageAt(r, markCoverageOffset);
			const ligatureCoverage = parseCoverageAt(r, ligatureCoverageOffset);
			const markArray = markRows(r.sliceFrom(markArrayOffset));

			// Parse ligature array
			const ligArrayReader = r.sliceFrom(ligatureArrayOffset);
			ligArrayReader.ensureRemaining(2);
			const ligatureCount = ligArrayReader.uint16();
			ligArrayReader.ensureRemaining(ligatureCount * 2);
			const offsets = ligArrayReader.uint16Array(ligatureCount);
			// Check all row bounds now, but only decode the anchors on a match.
			for (let i = 0; i < offsets.length; i++) {
				const offset = offsets[i]!;
				ligArrayReader.seek(offset);
				anchorRowCount(ligArrayReader, markClassCount);
			}

			const rows = new LazyRows(
				new Array<LigatureAttach>(ligatureCount),
				(index) => {
					const attachment = ligArrayReader.sliceFrom(offsets[index]!);
					const count = anchorRowCount(attachment, markClassCount);
					const componentRecords: ComponentRecord[] = new Array(count);
					for (let i = 0; i < count; i++) {
						componentRecords[i] = {
							ligatureAnchors: readAnchorRow(attachment, markClassCount),
						};
					}
					return { componentRecords };
				},
			);
			subtables.push({
				[attachmentRows]: rows,
				markCoverage,
				ligatureCoverage,
				markClassCount,
				markArray,
				get ligatureArray() {
					const records = rows.all();
					this.ligatureArray = records;
					return records;
				},
				set ligatureArray(value: LigatureAttach[]) {
					exposeRows(this, "ligatureArray", value);
				},
			});
		}
	}

	return subtables;
}

export function parseMarkMarkPos(
	reader: Reader,
	subtableOffsets: number[],
): MarkMarkPosSubtable[] {
	const subtables: MarkMarkPosSubtable[] = [];

	for (let i = 0; i < subtableOffsets.length; i++) {
		const offset = subtableOffsets[i]!;
		const r = reader.sliceFrom(offset);
		r.ensureRemaining(2);
		const format = r.uint16();

		if (format === 1) {
			r.ensureRemaining(10);
			const mark1CoverageOffset = r.offset16();
			const mark2CoverageOffset = r.offset16();
			const markClassCount = r.uint16();
			const mark1ArrayOffset = r.offset16();
			const mark2ArrayOffset = r.offset16();

			const mark1Coverage = parseCoverageAt(r, mark1CoverageOffset);
			const mark2Coverage = parseCoverageAt(r, mark2CoverageOffset);
			const mark1Array = markRows(r.sliceFrom(mark1ArrayOffset));

			const rows = anchorMatrix(
				r.sliceFrom(mark2ArrayOffset),
				markClassCount,
				(mark2Anchors) => ({ mark2Anchors }),
			);
			subtables.push({
				[attachmentRows]: rows,
				mark1Coverage,
				mark2Coverage,
				markClassCount,
				mark1Array,
				get mark2Array() {
					const records = rows.all();
					this.mark2Array = records;
					return records;
				},
				set mark2Array(value: Mark2Record[]) {
					exposeRows(this, "mark2Array", value);
				},
			});
		}
	}

	return subtables;
}
