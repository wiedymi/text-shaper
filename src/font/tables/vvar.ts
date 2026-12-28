import type { GlyphId } from "../../types.ts";
import type { Reader } from "../binary/reader.ts";
import {
	type DeltaSetIndexMap,
	getDeltaFromMapping,
	type ItemVariationStore,
	parseDeltaSetIndexMap,
	parseItemVariationStore,
} from "./hvar.ts";

/**
 * Vertical Metrics Variations table (VVAR)
 * Provides variations for vertical advance heights and side bearings
 */
export interface VvarTable {
	majorVersion: number;
	minorVersion: number;
	itemVariationStore: ItemVariationStore;
	advanceHeightMapping: DeltaSetIndexMap | null;
	tsbMapping: DeltaSetIndexMap | null; // Top side bearing
	bsbMapping: DeltaSetIndexMap | null; // Bottom side bearing
	vOrgMapping: DeltaSetIndexMap | null; // Vertical origin
}

/**
 * Parse VVAR table
 */
export function parseVvar(reader: Reader): VvarTable {
	const tableStart = reader.offset;
	const majorVersion = reader.uint16();
	const minorVersion = reader.uint16();
	const itemVariationStoreOffset = reader.offset32();
	const advanceHeightMappingOffset = reader.offset32();
	const tsbMappingOffset = reader.offset32();
	const bsbMappingOffset = reader.offset32();
	const vOrgMappingOffset = reader.offset32();

	// Parse item variation store
	const itemVariationStore = parseItemVariationStore(
		reader.sliceFrom(tableStart + itemVariationStoreOffset),
	);

	// Parse mappings
	const advanceHeightMapping =
		advanceHeightMappingOffset !== 0
			? parseDeltaSetIndexMap(
					reader.sliceFrom(tableStart + advanceHeightMappingOffset),
				)
			: null;

	const tsbMapping =
		tsbMappingOffset !== 0
			? parseDeltaSetIndexMap(reader.sliceFrom(tableStart + tsbMappingOffset))
			: null;

	const bsbMapping =
		bsbMappingOffset !== 0
			? parseDeltaSetIndexMap(reader.sliceFrom(tableStart + bsbMappingOffset))
			: null;

	const vOrgMapping =
		vOrgMappingOffset !== 0
			? parseDeltaSetIndexMap(reader.sliceFrom(tableStart + vOrgMappingOffset))
			: null;

	return {
		majorVersion,
		minorVersion,
		itemVariationStore,
		advanceHeightMapping,
		tsbMapping,
		bsbMapping,
		vOrgMapping,
	};
}

/**
 * Get advance height delta for a glyph at given variation coordinates
 */
export function getAdvanceHeightDelta(
	vvar: VvarTable,
	glyphId: GlyphId,
	coords: number[],
): number {
	return getDeltaFromMapping(vvar, glyphId, coords, vvar.advanceHeightMapping);
}

/**
 * Get top side bearing delta for a glyph at given variation coordinates
 */
export function getTsbDelta(
	vvar: VvarTable,
	glyphId: GlyphId,
	coords: number[],
): number {
	if (!vvar.tsbMapping) return 0;
	return getDeltaFromMapping(vvar, glyphId, coords, vvar.tsbMapping);
}

/**
 * Get bottom side bearing delta for a glyph at given variation coordinates
 */
export function getBsbDelta(
	vvar: VvarTable,
	glyphId: GlyphId,
	coords: number[],
): number {
	if (!vvar.bsbMapping) return 0;
	return getDeltaFromMapping(vvar, glyphId, coords, vvar.bsbMapping);
}

/**
 * Get vertical origin delta for a glyph at given variation coordinates
 */
export function getVorgDelta(
	vvar: VvarTable,
	glyphId: GlyphId,
	coords: number[],
): number {
	if (!vvar.vOrgMapping) return 0;
	return getDeltaFromMapping(vvar, glyphId, coords, vvar.vOrgMapping);
}
