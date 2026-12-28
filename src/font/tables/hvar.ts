import type { GlyphId, uint16, uint32 } from "../../types.ts";
import type { Reader } from "../binary/reader.ts";

/**
 * Horizontal Metrics Variations table (HVAR)
 * Provides variations for horizontal advance widths and LSB
 */
export interface HvarTable {
	majorVersion: number;
	minorVersion: number;
	itemVariationStore: ItemVariationStore;
	advanceWidthMapping: DeltaSetIndexMap | null;
	lsbMapping: DeltaSetIndexMap | null;
	rsbMapping: DeltaSetIndexMap | null;
}

/**
 * Item Variation Store - stores delta values for variations
 */
export interface ItemVariationStore {
	format: number;
	variationRegions: VariationRegion[];
	itemVariationData: ItemVariationData[];
}

/**
 * Variation region defines the space where deltas apply
 */
export interface VariationRegion {
	regionAxes: RegionAxisCoordinates[];
}

/**
 * Axis coordinates for a region
 */
export interface RegionAxisCoordinates {
	startCoord: number; // F2DOT14
	peakCoord: number;
	endCoord: number;
}

/**
 * Item variation data subtable
 */
export interface ItemVariationData {
	itemCount: uint16;
	regionIndexes: uint16[];
	deltaSets: number[][];
}

/**
 * Delta set index map for mapping glyphs to variation data
 */
export interface DeltaSetIndexMap {
	format: number;
	mapCount: uint32;
	entryFormat: number;
	innerIndexBitCount: number;
	mapData: { outer: number; inner: number }[];
}

/**
 * Parse HVAR table
 */
export function parseHvar(reader: Reader): HvarTable {
	const tableStart = reader.offset;
	const majorVersion = reader.uint16();
	const minorVersion = reader.uint16();
	const itemVariationStoreOffset = reader.offset32();
	const advanceWidthMappingOffset = reader.offset32();
	const lsbMappingOffset = reader.offset32();
	const rsbMappingOffset = reader.offset32();

	// Parse item variation store
	const itemVariationStore = parseItemVariationStore(
		reader.sliceFrom(tableStart + itemVariationStoreOffset),
	);

	// Parse mappings
	const advanceWidthMapping =
		advanceWidthMappingOffset !== 0
			? parseDeltaSetIndexMap(
					reader.sliceFrom(tableStart + advanceWidthMappingOffset),
				)
			: null;

	const lsbMapping =
		lsbMappingOffset !== 0
			? parseDeltaSetIndexMap(reader.sliceFrom(tableStart + lsbMappingOffset))
			: null;

	const rsbMapping =
		rsbMappingOffset !== 0
			? parseDeltaSetIndexMap(reader.sliceFrom(tableStart + rsbMappingOffset))
			: null;

	return {
		majorVersion,
		minorVersion,
		itemVariationStore,
		advanceWidthMapping,
		lsbMapping,
		rsbMapping,
	};
}

export function parseItemVariationStore(reader: Reader): ItemVariationStore {
	const storeStart = reader.offset;
	const format = reader.uint16();
	const variationRegionListOffset = reader.offset32();
	const itemVariationDataCount = reader.uint16();

	reader.ensureRemaining(itemVariationDataCount * 4);
	const itemVariationDataOffsets: uint32[] = [];
	for (let i = 0; i < itemVariationDataCount; i++) {
		itemVariationDataOffsets.push(reader.offset32());
	}

	// Parse variation regions
	const regionReader = reader.sliceFrom(storeStart + variationRegionListOffset);
	const axisCount = regionReader.uint16();
	const regionCount = regionReader.uint16();

	regionReader.ensureRemaining(axisCount * regionCount * 6);
	const variationRegions: VariationRegion[] = [];
	for (let i = 0; i < regionCount; i++) {
		const regionAxes: RegionAxisCoordinates[] = [];
		for (let j = 0; j < axisCount; j++) {
			regionAxes.push({
				startCoord: regionReader.f2dot14(),
				peakCoord: regionReader.f2dot14(),
				endCoord: regionReader.f2dot14(),
			});
		}
		variationRegions.push({ regionAxes });
	}

	// Parse item variation data
	const itemVariationData: ItemVariationData[] = [];
	const shared = new Map<number, ItemVariationData>();
	// Keep the decoded record private when offsets repeat. A font can
	// reference a large matrix many times, so copy only on first access.
	const aliases = new Set<number>();
	for (let i = 0; i < itemVariationDataOffsets.length; i++) {
		const offset = itemVariationDataOffsets[i]!;
		if (!offset) {
			// A null offset has no deltas. Preserve later outer indices.
			itemVariationData.push({
				itemCount: 0,
				regionIndexes: [],
				deltaSets: [],
			});
			continue;
		}
		const cached = shared.get(offset);
		if (cached) {
			aliases.add(offset);
			itemVariationData.push(cached);
			continue;
		}
		const dataReader = reader.sliceFrom(storeStart + offset);
		const itemCount = dataReader.uint16();
		const wordDeltaCount = dataReader.uint16();
		const regionIndexCount = dataReader.uint16();

		dataReader.ensureRemaining(regionIndexCount * 2);
		const regionIndexes: uint16[] = [];
		for (let i = 0; i < regionIndexCount; i++) {
			regionIndexes.push(dataReader.uint16());
		}

		// Parse delta sets
		const longWords = (wordDeltaCount & 0x8000) !== 0;
		const wordCount = wordDeltaCount & 0x7fff;
		const shortCount = regionIndexCount - wordCount;

		if (shortCount < 0) throw new RangeError("Invalid variation word count");
		dataReader.ensureRemaining(
			itemCount * (regionIndexCount + wordCount) * (longWords ? 2 : 1),
		);
		const deltaSets: number[][] = [];
		for (let i = 0; i < itemCount; i++) {
			const deltas: number[] = [];
			// Read word-sized deltas
			for (let j = 0; j < wordCount; j++) {
				if (longWords) {
					deltas.push(dataReader.int32());
				} else {
					deltas.push(dataReader.int16());
				}
			}
			// Read short-sized deltas
			for (let j = 0; j < shortCount; j++) {
				if (longWords) {
					deltas.push(dataReader.int16());
				} else {
					deltas.push(dataReader.int8());
				}
			}
			deltaSets.push(deltas);
		}

		const data = { itemCount, regionIndexes, deltaSets };
		shared.set(offset, data);
		itemVariationData.push(data);
	}

	if (aliases.size) {
		for (let i = 0; i < itemVariationData.length; i++) {
			if (!aliases.has(itemVariationDataOffsets[i]!)) continue;
			const data = itemVariationData[i]!;
			let value: ItemVariationData | undefined;
			Object.defineProperty(itemVariationData, i, {
				enumerable: true,
				configurable: true,
				get() {
					value ??= {
						itemCount: data.itemCount,
						regionIndexes: data.regionIndexes.slice(),
						deltaSets: data.deltaSets.map((row) => row.slice()),
					};
					return value;
				},
				set(next: ItemVariationData) {
					// V8 can report a sealed array of accessors as frozen even
					// though its length is still writable. Freezing locks both.
					if (
						Object.isFrozen(itemVariationData) &&
						!Object.getOwnPropertyDescriptor(itemVariationData, "length")!
							.writable
					)
						throw new TypeError("Frozen item variation data");
					if (this === itemVariationData) value = next;
					else
						Object.defineProperty(this, i, {
							value: next,
							writable: true,
							configurable: true,
							enumerable: true,
						});
				},
			});
		}
	}
	return { format, variationRegions, itemVariationData };
}

export function parseDeltaSetIndexMap(reader: Reader): DeltaSetIndexMap {
	const format = reader.uint8();
	const entryFormat = reader.uint8();
	const mapCount = format === 0 ? reader.uint16() : reader.uint32();

	const innerIndexBitCount = (entryFormat & 0x0f) + 1;
	const mapEntrySize = ((entryFormat >> 4) & 0x03) + 1;

	const mapData: { outer: number; inner: number }[] = [];
	for (let i = 0; i < mapCount; i++) {
		let entry = 0;
		for (let j = 0; j < mapEntrySize; j++) {
			entry = (entry << 8) | reader.uint8();
		}

		const inner = entry & ((1 << innerIndexBitCount) - 1);
		const outer = entry >>> innerIndexBitCount;
		mapData.push({ outer, inner });
	}

	return { format, mapCount, entryFormat, innerIndexBitCount, mapData };
}

/** OpenType variation interpolation ignores invalid axes and zero peaks. */
export function calculateAxisScalar(
	start: number,
	peak: number,
	end: number,
	coord: number,
): number {
	if (peak === 0 || start > peak || peak > end || (start < 0 && end > 0))
		return 1;
	if (coord < start || coord > end) return 0;
	if (coord === peak) return 1;
	return coord < peak
		? (coord - start) / (peak - start)
		: (end - coord) / (end - peak);
}

/** Calculate the scalar for a variation region, including CFF2 regions. */
export function calculateRegionScalar(
	region: VariationRegion | { axes: RegionAxisCoordinates[] },
	coords: number[],
	singlePrecision = false,
): number {
	const axes = "regionAxes" in region ? region.regionAxes : region.axes;
	let scalar = 1;
	for (let i = 0; i < axes.length; i++) {
		const axis = axes[i];
		if (!axis) continue;
		const factor = calculateAxisScalar(
			axis.startCoord,
			axis.peakCoord,
			axis.endCoord,
			coords[i] ?? 0,
		);
		if (factor === 0) return 0;
		scalar = singlePrecision
			? Math.fround(scalar * Math.fround(factor))
			: scalar * factor;
	}
	return scalar;
}

/**
 * Get a horizontal or vertical metric delta using a specific mapping
 */
export function getDeltaFromMapping(
	table: { itemVariationStore: ItemVariationStore },
	glyphId: GlyphId,
	coords: number[],
	mapping: DeltaSetIndexMap | null,
): number {
	if (!Number.isInteger(glyphId)) return 0;
	// A shortened map repeats its last entry. Only an absent map uses
	// the glyph ID directly as the inner index.
	if (!mapping)
		return variationDelta(table.itemVariationStore, 0, glyphId, coords);
	const entries = mapping.mapData;
	const entry = entries[Math.min(glyphId, entries.length - 1)];
	return entry
		? variationDelta(table.itemVariationStore, entry.outer, entry.inner, coords)
		: 0;
}

export function variationDelta(
	store: ItemVariationStore,
	outer: number,
	inner: number,
	coords: number[],
): number {
	return Math.round(rawVariationDelta(store, outer, inner, coords, true));
}

// Mark attachment can require the difference of two fractional adjustments.
export function rawVariationDelta(
	store: ItemVariationStore,
	outer: number,
	inner: number,
	coords: number[],
	singlePrecision = false,
): number {
	// Get variation data
	const varData = store.itemVariationData[outer];
	if (!varData || inner >= varData.itemCount) {
		return 0;
	}

	const deltaSet = varData.deltaSets[inner];
	if (!deltaSet) {
		return 0;
	}

	// Calculate total delta
	let delta = 0;
	for (let i = 0; i < varData.regionIndexes.length; i++) {
		const regionIndex = varData.regionIndexes[i]!;
		const region = store.variationRegions[regionIndex];
		if (!region) continue;

		const scalar = calculateRegionScalar(region, coords, singlePrecision);
		const regionDelta = deltaSet[i] ?? 0;
		// HVAR interpolates with single-precision operands. A double can land
		// exactly on a half unit when the float lies just below it.
		delta = singlePrecision
			? Math.fround(delta + Math.fround(scalar * regionDelta))
			: delta + scalar * regionDelta;
	}

	return delta;
}

/**
 * Get advance width delta for a glyph at given variation coordinates
 */
export function getAdvanceWidthDelta(
	hvar: HvarTable,
	glyphId: GlyphId,
	coords: number[],
): number {
	return getDeltaFromMapping(hvar, glyphId, coords, hvar.advanceWidthMapping);
}

/**
 * Get left side bearing delta for a glyph at given variation coordinates
 */
export function getLsbDelta(
	hvar: HvarTable,
	glyphId: GlyphId,
	coords: number[],
): number {
	if (!hvar.lsbMapping) {
		return 0; // No LSB variations in this font
	}
	return getDeltaFromMapping(hvar, glyphId, coords, hvar.lsbMapping);
}

/**
 * Get right side bearing delta for a glyph at given variation coordinates
 */
export function getRsbDelta(
	hvar: HvarTable,
	glyphId: GlyphId,
	coords: number[],
): number {
	if (!hvar.rsbMapping) {
		return 0; // No RSB variations in this font
	}
	return getDeltaFromMapping(hvar, glyphId, coords, hvar.rsbMapping);
}
