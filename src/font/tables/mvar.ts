import type { Tag } from "../../types.ts";
import { tag } from "../../types.ts";
import type { Reader } from "../binary/reader.ts";
import {
	type ItemVariationStore,
	parseItemVariationStore,
	variationDelta,
} from "./hvar.ts";

/**
 * Metrics Variations table (MVAR)
 * Provides variations for global font metrics
 */
export interface MvarTable {
	majorVersion: number;
	minorVersion: number;
	itemVariationStore: ItemVariationStore;
	valueRecords: MvarValueRecord[];
}

export interface MvarValueRecord {
	valueTag: Tag;
	deltaSetOuterIndex: number;
	deltaSetInnerIndex: number;
}

/**
 * Common MVAR value tags. The gasp tags adjust the maximum ppem of
 * their numbered range.
 */
export const MvarTags = {
	// Horizontal metrics
	hasc: tag("hasc"), // OS/2 sTypoAscender
	hdsc: tag("hdsc"), // OS/2 sTypoDescender
	hlgp: tag("hlgp"), // OS/2 sTypoLineGap
	hcla: tag("hcla"), // horizontal clipping ascent
	hcld: tag("hcld"), // horizontal clipping descent
	hcof: tag("hcof"), // horizontal caret offset
	hcrn: tag("hcrn"), // horizontal caret run
	hcrs: tag("hcrs"), // horizontal caret rise

	// Vertical metrics
	vasc: tag("vasc"), // vertical ascender
	vdsc: tag("vdsc"), // vertical descender
	vlgp: tag("vlgp"), // vertical line gap
	vcof: tag("vcof"), // vertical caret offset
	vcrn: tag("vcrn"), // vertical caret run
	vcrs: tag("vcrs"), // vertical caret rise

	// OS/2 table values
	xhgt: tag("xhgt"), // x height
	cpht: tag("cpht"), // cap height
	sbxs: tag("sbxs"), // subscript x size
	sbys: tag("sbys"), // subscript y size
	sbxo: tag("sbxo"), // subscript x offset
	sbyo: tag("sbyo"), // subscript y offset
	spxs: tag("spxs"), // superscript x size
	spys: tag("spys"), // superscript y size
	spxo: tag("spxo"), // superscript x offset
	spyo: tag("spyo"), // superscript y offset
	strs: tag("strs"), // strikeout size
	stro: tag("stro"), // strikeout offset

	// PostScript table values
	undo: tag("undo"), // underline offset
	unds: tag("unds"), // underline size

	// gasp range thresholds
	gsp0: tag("gsp0"),
	gsp1: tag("gsp1"),
	gsp2: tag("gsp2"),
	gsp3: tag("gsp3"),
} as const;

/**
 * Parse MVAR table
 */
export function parseMvar(reader: Reader): MvarTable {
	const tableStart = reader.offset;
	const majorVersion = reader.uint16();
	const minorVersion = reader.uint16();
	reader.uint16(); // reserved
	const valueRecordSize = reader.uint16();
	const valueRecordCount = reader.uint16();
	const itemVariationStoreOffset = reader.offset16();
	if (valueRecordCount) {
		if (!itemVariationStoreOffset)
			throw new RangeError("Missing MVAR variation store");
		const recordsLength = valueRecordCount * valueRecordSize;
		if (
			valueRecordSize < 8 ||
			recordsLength > reader.remaining ||
			itemVariationStoreOffset < reader.offset - tableStart + recordsLength
		)
			throw new RangeError("Invalid MVAR value record size or table length");
	}

	// Parse value records
	const valueRecords: MvarValueRecord[] = [];
	for (let i = 0; i < valueRecordCount; i++) {
		valueRecords.push({
			valueTag: reader.tag(),
			deltaSetOuterIndex: reader.uint16(),
			deltaSetInnerIndex: reader.uint16(),
		});
		reader.skip(valueRecordSize - 8);
	}

	// Empty MVAR tables omit the store. Keep the public store shape intact.
	const itemVariationStore = itemVariationStoreOffset
		? parseItemVariationStore(
				reader.sliceFrom(tableStart + itemVariationStoreOffset),
			)
		: { format: 1, variationRegions: [], itemVariationData: [] };

	return {
		majorVersion,
		minorVersion,
		itemVariationStore,
		valueRecords,
	};
}

/**
 * Get metric delta by tag
 */
export function getMetricDelta(
	mvar: MvarTable,
	valueTag: Tag,
	coords: number[],
): number {
	// Find value record for this tag
	const record = mvar.valueRecords.find((r) => r.valueTag === valueTag);
	if (!record) return 0;

	return variationDelta(
		mvar.itemVariationStore,
		record.deltaSetOuterIndex,
		record.deltaSetInnerIndex,
		coords,
	);
}

/**
 * Get the delta for the OS/2 sTypoAscender field.
 */
export function getHAscenderDelta(mvar: MvarTable, coords: number[]): number {
	return getMetricDelta(mvar, MvarTags.hasc, coords);
}

/**
 * Get the delta for the OS/2 sTypoDescender field.
 */
export function getHDescenderDelta(mvar: MvarTable, coords: number[]): number {
	return getMetricDelta(mvar, MvarTags.hdsc, coords);
}

/**
 * Get the delta for the OS/2 sTypoLineGap field.
 */
export function getHLineGapDelta(mvar: MvarTable, coords: number[]): number {
	return getMetricDelta(mvar, MvarTags.hlgp, coords);
}

/**
 * Get x-height delta
 */
export function getXHeightDelta(mvar: MvarTable, coords: number[]): number {
	return getMetricDelta(mvar, MvarTags.xhgt, coords);
}

/**
 * Get cap height delta
 */
export function getCapHeightDelta(mvar: MvarTable, coords: number[]): number {
	return getMetricDelta(mvar, MvarTags.cpht, coords);
}

/**
 * Get underline offset delta
 */
export function getUnderlineOffsetDelta(
	mvar: MvarTable,
	coords: number[],
): number {
	return getMetricDelta(mvar, MvarTags.undo, coords);
}

/**
 * Get underline size delta
 */
export function getUnderlineSizeDelta(
	mvar: MvarTable,
	coords: number[],
): number {
	return getMetricDelta(mvar, MvarTags.unds, coords);
}

/**
 * Get strikeout offset delta
 */
export function getStrikeoutOffsetDelta(
	mvar: MvarTable,
	coords: number[],
): number {
	return getMetricDelta(mvar, MvarTags.stro, coords);
}

/**
 * Get strikeout size delta
 */
export function getStrikeoutSizeDelta(
	mvar: MvarTable,
	coords: number[],
): number {
	return getMetricDelta(mvar, MvarTags.strs, coords);
}
