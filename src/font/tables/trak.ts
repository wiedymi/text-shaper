import type { int16, uint16, uint32 } from "../../types.ts";
import type { Reader } from "../binary/reader.ts";

/**
 * Tracking table (trak)
 * Apple Advanced Typography tracking
 */
export interface TrakTable {
	version: number;
	format: uint16;
	horizData: TrackData | null;
	vertData: TrackData | null;
}

/**
 * Track data for one direction
 */
export interface TrackData {
	nTracks: uint16;
	nSizes: uint16;
	sizeTableOffset: uint32;
	trackTable: TrackTableEntry[];
	sizeTable: number[]; // Fixed point sizes
}

/**
 * Track table entry
 */
export interface TrackTableEntry {
	track: number; // Fixed 16.16
	nameIndex: uint16;
	offset: uint16;
	perSizeTracking: int16[];
}

/**
 * Parse trak table
 */
export function parseTrak(source: Reader): TrakTable {
	const reader = source.offset ? source.sliceFrom(source.offset) : source;
	const version = reader.uint32() / 65536; // Fixed 16.16
	const format = reader.uint16();
	const horizOffset = reader.offset16();
	const vertOffset = reader.offset16();
	reader.skip(2); // reserved

	let horizData: TrackData | null = null;
	let vertData: TrackData | null = null;

	if (horizOffset !== 0) {
		horizData = parseTrackData(reader.sliceFrom(horizOffset), reader);
	}

	if (vertOffset !== 0) {
		vertData = parseTrackData(reader.sliceFrom(vertOffset), reader);
	}

	return {
		version,
		format,
		horizData,
		vertData,
	};
}

function parseTrackData(reader: Reader, tableReader: Reader): TrackData {
	const nTracks = reader.uint16();
	const nSizes = reader.uint16();
	const sizeTableOffset = reader.offset32();

	const trackTable: TrackTableEntry[] = [];

	// Read track entries
	for (let i = 0; i < nTracks; i++) {
		const track = reader.int32() / 65536; // Fixed 16.16
		const nameIndex = reader.uint16();
		const offset = reader.uint16();

		trackTable.push({
			track,
			nameIndex,
			offset,
			perSizeTracking: [],
		});
	}

	// Read per-size tracking values for each track
	// Note: offsets are relative to table start, not trackData start
	for (let i = 0; i < trackTable.length; i++) {
		const entry = trackTable[i]!;
		const trackReader = tableReader.sliceFrom(entry.offset);
		entry.perSizeTracking = [];
		for (let j = 0; j < nSizes; j++) {
			entry.perSizeTracking.push(trackReader.int16());
		}
	}

	// Read size table (offset is relative to table start, not trackData start)
	const sizeReader = tableReader.sliceFrom(sizeTableOffset);
	const sizeTable: number[] = [];
	for (let i = 0; i < nSizes; i++) {
		sizeTable.push(sizeReader.int32() / 65536); // Fixed 16.16
	}

	return {
		nTracks,
		nSizes,
		sizeTableOffset,
		trackTable,
		sizeTable,
	};
}

/**
 * Get tracking value for a given track and point size
 */
export function getTrackingValue(
	trackData: TrackData,
	track: number,
	pointSize: number,
): number {
	// Find the track entry
	let trackEntry: TrackTableEntry | null = null;

	for (let i = 0; i < trackData.trackTable.length; i++) {
		const entry = trackData.trackTable[i]!;
		if (entry.track === track) {
			trackEntry = entry;
			break;
		}
	}

	// If exact track not found, interpolate between nearest
	if (!trackEntry) {
		let lower: TrackTableEntry | null = null;
		let upper: TrackTableEntry | null = null;

		for (let i = 0; i < trackData.trackTable.length; i++) {
			const entry = trackData.trackTable[i]!;
			if (entry.track <= track && (!lower || entry.track > lower.track)) {
				lower = entry;
			}
			if (entry.track >= track && (!upper || entry.track < upper.track)) {
				upper = entry;
			}
		}

		if (lower && upper && lower !== upper) {
			const lowerSize = getSizeInterpolation(trackData, lower, pointSize);
			const upperSize = getSizeInterpolation(trackData, upper, pointSize);
			const [lowerValue, lowerSpan] = weightedSizeValue(lowerSize, pointSize);
			const [upperValue, upperSpan] = weightedSizeValue(upperSize, pointSize);
			const sizeSpan =
				lowerSpan === upperSpan ? lowerSpan : lowerSpan * upperSpan;
			const weightedValue =
				lowerValue * (sizeSpan / lowerSpan) * (upper.track - track) +
				upperValue * (sizeSpan / upperSpan) * (track - lower.track);
			const result = weightedValue / (sizeSpan * (upper.track - lower.track));
			const twiceMidpoint = twiceNearbyMidpoint(result);
			if (twiceMidpoint !== null) {
				const low = exactSizeDifference(lowerSize, pointSize, twiceMidpoint);
				const high = exactSizeDifference(upperSize, pointSize, twiceMidpoint);
				const weights = exactWeights(lower.track, track, upper.track);
				if (low && high && weights) {
					const [lowNumerator, lowDenominator] = low;
					const [highNumerator, highDenominator] = high;
					const [lowWeight, highWeight] = weights;
					const difference =
						lowNumerator * highDenominator * lowWeight +
						highNumerator * lowDenominator * highWeight;
					return difference < 0n ? Math.floor(result) : Math.ceil(result);
				}
			}
			return Math.round(result);
		} else if (lower) {
			trackEntry = lower;
		} else if (upper) {
			trackEntry = upper;
		} else {
			return 0;
		}
	}

	if (!trackEntry) return 0;

	const size = getSizeInterpolation(trackData, trackEntry, pointSize);
	const [value, span] = weightedSizeValue(size, pointSize);
	const result = value / span;
	const twiceMidpoint = twiceNearbyMidpoint(result);
	if (twiceMidpoint !== null) {
		const exact = exactSizeDifference(size, pointSize, twiceMidpoint);
		if (exact) return exact[0] < 0n ? Math.floor(result) : Math.ceil(result);
	}
	return Math.round(result);
}

interface SizeInterval {
	start: number;
	end: number;
	startValue: number;
	endValue: number;
}

function getSizeInterpolation(
	trackData: TrackData,
	entry: TrackTableEntry,
	pointSize: number,
): number | SizeInterval {
	const sizes = trackData.sizeTable;
	const values = entry.perSizeTracking;

	if (sizes.length === 0 || values.length === 0) return 0;

	const firstSize = sizes[0];
	const firstValue = values[0];
	if (firstSize === undefined || firstValue === undefined) return 0;

	// Find size range
	if (pointSize <= firstSize) {
		return firstValue;
	}

	const lastSize = sizes[sizes.length - 1];
	const lastValue = values[values.length - 1];
	if (lastSize === undefined || lastValue === undefined) return 0;

	if (pointSize >= lastSize) {
		return lastValue;
	}

	// Interpolate
	for (let i = 0; i < sizes.length - 1; i++) {
		const size1 = sizes[i];
		const size2 = sizes[i + 1];
		const value1 = values[i];
		const value2 = values[i + 1];
		if (
			size1 === undefined ||
			size2 === undefined ||
			value1 === undefined ||
			value2 === undefined
		)
			continue;

		if (pointSize >= size1 && pointSize <= size2) {
			return { start: size1, end: size2, startValue: value1, endValue: value2 };
		}
	}

	return 0;
}

function weightedSizeValue(
	size: number | SizeInterval,
	pointSize: number,
): [numerator: number, span: number] {
	if (typeof size === "number") return [size, 1];
	const { start, end, startValue, endValue } = size;
	return [
		startValue * (end - pointSize) + endValue * (pointSize - start),
		end - start,
	];
}

function twiceNearbyMidpoint(value: number): bigint | null {
	const midpoint = Math.floor(value) + 0.5;
	// Cover the floating-point error of the weighted sum of signed 16-bit values.
	// The bound selects the exact comparison.
	return Math.abs(value - midpoint) <= 16 * Number.EPSILON * 32768 &&
		Number.isSafeInteger(2 * midpoint)
		? BigInt(2 * midpoint)
		: null;
}

function exactSizeDifference(
	size: number | SizeInterval,
	pointSize: number,
	twiceMidpoint: bigint,
): [numerator: bigint, span: bigint] | null {
	if (typeof size === "number") {
		return Number.isSafeInteger(size)
			? [2n * BigInt(size) - twiceMidpoint, 1n]
			: null;
	}
	const { start, end, startValue, endValue } = size;
	if (!Number.isSafeInteger(startValue) || !Number.isSafeInteger(endValue))
		return null;
	const weights = exactWeights(start, pointSize, end);
	if (!weights) return null;
	const [lowWeight, highWeight] = weights;
	return [
		(2n * BigInt(startValue) - twiceMidpoint) * lowWeight +
			(2n * BigInt(endValue) - twiceMidpoint) * highWeight,
		lowWeight + highWeight,
	];
}

function exactWeights(
	start: number,
	value: number,
	end: number,
): [bigint, bigint] | null {
	if (
		!Number.isFinite(start) ||
		!Number.isFinite(value) ||
		!Number.isFinite(end)
	)
		return null;
	const startBinary = binaryInteger(start);
	const valueBinary = binaryInteger(value);
	const endBinary = binaryInteger(end);
	const shift = Math.max(startBinary.shift, valueBinary.shift, endBinary.shift);
	const left = startBinary.integer << BigInt(shift - startBinary.shift);
	const middle = valueBinary.integer << BigInt(shift - valueBinary.shift);
	const right = endBinary.integer << BigInt(shift - endBinary.shift);
	return [right - middle, middle - left];
}

// Move the binary point until the finite Number is an exact integer.
function binaryInteger(value: number): { integer: bigint; shift: number } {
	let shift = 0;
	while (!Number.isInteger(value)) {
		value *= 2 ** 32;
		shift += 32;
	}
	return { integer: BigInt(value), shift };
}

/**
 * Apply tracking to advance widths
 */
export function applyTracking(
	trak: TrakTable,
	advances: number[],
	pointSize: number,
	track: number = 0,
	vertical: boolean = false,
): void {
	const trackData = vertical ? trak.vertData : trak.horizData;
	if (!trackData) return;

	const trackingValue = getTrackingValue(trackData, track, pointSize);
	if (trackingValue === 0) return;

	// Add tracking to each advance
	for (let i = 0; i < advances.length; i++) {
		const advance = advances[i];
		advances[i] = (advance ?? 0) + trackingValue;
	}
}
