import type { GlyphId, int16, uint16 } from "../../types.ts";
import { Reader } from "../binary/reader.ts";
import { calculateAxisScalar } from "./hvar.ts";

/**
 * Glyph Variations table (gvar)
 * Contains variation data for TrueType glyph outlines
 */
export interface GvarTable {
	majorVersion: uint16;
	minorVersion: uint16;
	axisCount: uint16;
	sharedTupleCount: uint16;
	sharedTuples: number[][]; // [tupleIndex][axisIndex]
	glyphVariationData: GlyphVariationData[];
}

/**
 * Variation data for a single glyph
 */
export interface GlyphVariationData {
	tupleVariationHeaders: TupleVariationHeader[];
}

/**
 * Tuple variation header
 */
export interface TupleVariationHeader {
	variationDataSize: uint16;
	tupleIndex: uint16;
	peakTuple: number[] | null; // null if embedded in shared tuples
	intermediateStartTuple: number[] | null;
	intermediateEndTuple: number[] | null;
	serializedData: Uint8Array;
	pointNumbers: number[] | null; // null means all points
	deltas: PointDelta[];
}

/**
 * Delta values for a point
 */
export interface PointDelta {
	x: int16;
	y: int16;
}

// Tuple flags
const EMBEDDED_PEAK_TUPLE = 0x8000;
const INTERMEDIATE_REGION = 0x4000;
const PRIVATE_POINT_NUMBERS = 0x2000;
const TUPLE_INDEX_MASK = 0x0fff;

/**
 * Parse gvar table - glyph variations for TrueType outlines in variable fonts
 * @param reader - Reader positioned at start of gvar table
 * @param _numGlyphs - Number of glyphs (currently unused)
 * @returns Parsed gvar table with per-glyph variation data
 */
export function parseGvar(
	reader: Reader,
	_numGlyphs: number,
	getGlyphPointCount?: (glyphId: GlyphId) => number,
): GvarTable {
	const tableStart = reader.offset;
	const majorVersion = reader.uint16();
	const minorVersion = reader.uint16();
	const axisCount = reader.uint16();
	const sharedTupleCount = reader.uint16();
	const sharedTuplesOffset = tableStart + reader.offset32();
	const glyphCount = reader.uint16();
	const flags = reader.uint16();
	const glyphVariationDataArrayOffset = tableStart + reader.offset32();

	const offsetSize = flags & 1 ? 4 : 2;

	// Read glyph offsets
	const offsets: number[] = [];
	for (let i = 0; i <= glyphCount; i++) {
		const offset = offsetSize === 4 ? reader.uint32() : reader.uint16() * 2;
		offsets.push(offset);
	}

	// Parse shared tuples
	const sharedTuples: number[][] = [];
	if (sharedTupleCount > 0) {
		const tupleReader = reader.sliceFrom(sharedTuplesOffset);
		for (let i = 0; i < sharedTupleCount; i++) {
			const tuple: number[] = [];
			for (let a = 0; a < axisCount; a++) {
				tuple.push(tupleReader.f2dot14());
			}
			sharedTuples.push(tuple);
		}
	}

	// Parse glyph variation data
	const glyphVariationData: GlyphVariationData[] = [];
	for (let g = 0; g < glyphCount; g++) {
		const startOffset = offsets[g];
		const endOffset = offsets[g + 1];
		if (startOffset === undefined || endOffset === undefined) {
			glyphVariationData.push({ tupleVariationHeaders: [] });
			continue;
		}

		const dataStart = glyphVariationDataArrayOffset + startOffset;
		const dataEnd = glyphVariationDataArrayOffset + endOffset;

		if (dataStart === dataEnd) {
			// No variation data for this glyph
			glyphVariationData.push({ tupleVariationHeaders: [] });
			continue;
		}

		const dataReader = reader.slice(dataStart, dataEnd - dataStart);
		const headers = parseTupleStore(dataReader, 0, axisCount, sharedTuples);
		for (const header of headers) {
			const count =
				header.pointNumbers?.length ??
				(getGlyphPointCount ? getGlyphPointCount(g) + 4 : undefined);
			if (count !== undefined) {
				header.deltas = decodeTupleDeltas(header.serializedData, count);
				header.serializedData = new Uint8Array(0);
			}
		}
		glyphVariationData.push({ tupleVariationHeaders: headers });
	}

	return {
		majorVersion,
		minorVersion,
		axisCount,
		sharedTupleCount,
		sharedTuples,
		glyphVariationData,
	};
}

// gvar offsets start at the glyph record. cvar offsets include its version.
function parseTupleStore(
	reader: Reader,
	startOffset: number,
	axisCount: number,
	sharedTuples: number[][],
): TupleVariationHeader[] {
	const tupleVariationCount = reader.uint16();
	const dataOffset = reader.offset16();

	const tupleCount = tupleVariationCount & 0x0fff;
	const hasSharedPointNumbers = (tupleVariationCount & 0x8000) !== 0;

	// Read tuple variation headers first
	const headerData: Array<{
		variationDataSize: uint16;
		tupleIndex: uint16;
		peakTuple: number[] | null;
		intermediateStartTuple: number[] | null;
		intermediateEndTuple: number[] | null;
	}> = [];

	for (let i = 0; i < tupleCount; i++) {
		const variationDataSize = reader.uint16();
		const tupleIndex = reader.uint16();

		let peakTuple: number[] | null = null;
		let intermediateStartTuple: number[] | null = null;
		let intermediateEndTuple: number[] | null = null;

		if (tupleIndex & EMBEDDED_PEAK_TUPLE) {
			peakTuple = [];
			for (let a = 0; a < axisCount; a++) {
				peakTuple.push(reader.f2dot14());
			}
		} else {
			const sharedIndex = tupleIndex & TUPLE_INDEX_MASK;
			peakTuple = sharedTuples[sharedIndex] || null;
		}

		if (tupleIndex & INTERMEDIATE_REGION) {
			intermediateStartTuple = [];
			intermediateEndTuple = [];
			for (let a = 0; a < axisCount; a++) {
				intermediateStartTuple.push(reader.f2dot14());
			}
			for (let a = 0; a < axisCount; a++) {
				intermediateEndTuple.push(reader.f2dot14());
			}
		}

		headerData.push({
			variationDataSize,
			tupleIndex,
			peakTuple,
			intermediateStartTuple,
			intermediateEndTuple,
		});
	}

	// Now parse serialized data starting at dataOffset
	const dataReader = reader.sliceFrom(startOffset + dataOffset);

	// Parse shared point numbers if present
	let sharedPoints: number[] | null = null;
	if (hasSharedPointNumbers) {
		sharedPoints = parsePackedPoints(dataReader);
	}

	// Parse each tuple's deltas
	const headers: TupleVariationHeader[] = [];
	for (let i = 0; i < headerData.length; i++) {
		const hd = headerData[i]!;
		const hasPrivatePoints = (hd.tupleIndex & PRIVATE_POINT_NUMBERS) !== 0;
		const tupleReader = dataReader.slice(
			dataReader.offset,
			hd.variationDataSize,
		);
		dataReader.skip(hd.variationDataSize);

		let pointNumbers: number[] | null;
		if (hasPrivatePoints) {
			pointNumbers = parsePackedPoints(tupleReader);
		} else {
			pointNumbers = sharedPoints;
		}

		headers.push({
			variationDataSize: hd.variationDataSize,
			tupleIndex: hd.tupleIndex,
			peakTuple: hd.peakTuple,
			intermediateStartTuple: hd.intermediateStartTuple,
			intermediateEndTuple: hd.intermediateEndTuple,
			serializedData: tupleReader.uint8Array(tupleReader.remaining),
			pointNumbers,
			deltas: [],
		});
	}

	return headers;
}

/** Control value tuples have one delta stream and always embed their peak. */
export function parseCvar(reader: Reader, axisCount: number, count: number) {
	const start = reader.offset;
	if (reader.uint32() !== 0x00010000) return [];
	return parseTupleStore(reader, start, axisCount, []).map((header) => ({
		peak: header.peakTuple,
		start: header.intermediateStartTuple,
		end: header.intermediateEndTuple,
		indices: header.pointNumbers,
		deltas: parsePackedDeltas(
			deltaReader(header.serializedData),
			header.pointNumbers?.length ?? count,
		),
	}));
}

export function applyCvar(
	tuples: ReturnType<typeof parseCvar>,
	coords: number[],
	values: Int32Array,
): void {
	const adjustments = new Float64Array(values.length);
	for (const { peak, start, end, indices, deltas } of tuples) {
		if (!peak) continue;
		const scalar = tupleScalar(peak, coords, start, end, true);
		if (!scalar) continue;
		for (let i = 0; i < deltas.length; i++) {
			const index = indices?.[i] ?? i;
			if (index < adjustments.length)
				adjustments[index]! += deltas[i]! * scalar;
		}
	}
	for (let i = 0; i < values.length; i++) {
		// FreeType accumulates deltas in 26.6 design units, then truncates
		// the combined value to whole font units before scaling the CVT.
		values[i] = Math.trunc(values[i]! + Math.round(adjustments[i]! * 64) / 64);
	}
}

/**
 * Parse packed point numbers
 */
function parsePackedPoints(reader: Reader): number[] | null {
	const count = reader.uint8();
	const totalPoints =
		count === 0
			? 0
			: count & 0x80
				? ((count & 0x7f) << 8) | reader.uint8()
				: count;

	if (totalPoints === 0) {
		return null;
	}

	const points: number[] = [];
	let pointIdx = 0;

	while (points.length < totalPoints) {
		const runHeader = reader.uint8();
		const runCount = (runHeader & 0x7f) + 1;
		const pointsAreWords = (runHeader & 0x80) !== 0;

		for (let i = 0; i < runCount && points.length < totalPoints; i++) {
			const delta = pointsAreWords ? reader.uint16() : reader.uint8();
			pointIdx += delta;
			points.push(pointIdx);
		}
	}

	return points;
}

/**
 * Parse packed deltas
 */
export function parsePackedDeltas(reader: Reader, count: number): number[] {
	const deltas: number[] = [];

	while (deltas.length < count) {
		const runHeader = reader.uint8();
		const runCount = (runHeader & 0x3f) + 1;
		const deltasAreZero = (runHeader & 0x80) !== 0;
		const deltasAreWords = (runHeader & 0x40) !== 0;

		for (let i = 0; i < runCount && deltas.length < count; i++) {
			if (deltasAreZero) {
				deltas.push(0);
			} else if (deltasAreWords) {
				deltas.push(reader.int16());
			} else {
				deltas.push(reader.int8());
			}
		}
	}

	return deltas;
}

/**
 * Calculate the scalar for a tuple given axis coordinates
 * Determines how much a variation tuple contributes based on current axis values
 * @param peakTuple - Peak coordinates for each axis where variation is at maximum
 * @param axisCoords - Current normalized axis coordinates
 * @param intermediateStart - Start of intermediate region (null if not used)
 * @param intermediateEnd - End of intermediate region (null if not used)
 * @returns Scalar value between 0 and 1 indicating variation contribution
 */
export function calculateTupleScalar(
	peakTuple: number[],
	axisCoords: number[],
	intermediateStart: number[] | null,
	intermediateEnd: number[] | null,
): number {
	return tupleScalar(
		peakTuple,
		axisCoords,
		intermediateStart,
		intermediateEnd,
		false,
	);
}

// Hinting uses a 16.16 accumulator. The public outline API keeps full precision.
export function tupleScalar(
	peakTuple: number[],
	axisCoords: number[],
	intermediateStart: number[] | null,
	intermediateEnd: number[] | null,
	fixed: boolean,
): number {
	const intermediate = !!intermediateStart && !!intermediateEnd;
	let scalar = 1;
	for (let i = 0; i < peakTuple.length; i++) {
		const peak = peakTuple[i]!;
		if (peak === 0) continue;
		// Without intermediate bounds the region runs from zero to the peak.
		const start = intermediate ? intermediateStart[i] : Math.min(peak, 0);
		const end = intermediate ? intermediateEnd[i] : Math.max(peak, 0);
		if (start === undefined || end === undefined) continue;
		const factor = calculateAxisScalar(start, peak, end, axisCoords[i] ?? 0);
		if (factor === 0) return 0;
		scalar *= factor;
		if (fixed) scalar = Math.round(scalar * 65536) / 65536;
	}
	return scalar;
}

/**
 * Get delta for a glyph point at given variation coordinates
 */
export function getGlyphDelta(
	gvar: GvarTable,
	glyphId: GlyphId,
	pointIndex: number,
	axisCoords: number[],
): PointDelta {
	const delta = getRawGlyphDelta(gvar, glyphId, pointIndex, axisCoords);
	delta.x = Math.round(delta.x);
	delta.y = Math.round(delta.y);
	return delta;
}

// Metrics need the distance between two points before either is rounded.
export function getRawGlyphDelta(
	gvar: GvarTable,
	glyphId: GlyphId,
	pointIndex: number,
	axisCoords: number[],
): PointDelta {
	const glyphData = gvar.glyphVariationData[glyphId];
	if (!glyphData) return { x: 0, y: 0 };

	let totalX = 0;
	let totalY = 0;

	for (let i = 0; i < glyphData.tupleVariationHeaders.length; i++) {
		const header = glyphData.tupleVariationHeaders[i]!;
		if (!header.peakTuple) continue;
		const deltas = getTupleDeltas(header, header.pointNumbers?.length);

		const scalar = calculateTupleScalar(
			header.peakTuple,
			axisCoords,
			header.intermediateStartTuple,
			header.intermediateEndTuple,
		);

		if (scalar === 0) continue;

		// Check if point is in the variation
		if (header.pointNumbers !== null) {
			// Packed point numbers may repeat. Each matching delta contributes.
			let pointIdx = header.pointNumbers.indexOf(pointIndex);
			if (pointIdx < 0) continue;
			while (header.pointNumbers[pointIdx] === pointIndex) {
				const delta = deltas[pointIdx++];
				if (delta) {
					totalX += delta.x * scalar;
					totalY += delta.y * scalar;
				}
			}
		} else {
			// All points
			const delta = deltas[pointIndex];
			if (delta) {
				totalX += delta.x * scalar;
				totalY += delta.y * scalar;
			}
		}
	}

	return { x: totalX, y: totalY };
}

export function getTupleDeltas(
	header: TupleVariationHeader,
	numPoints?: number,
): PointDelta[] {
	if (header.deltas.length > 0 || header.serializedData.length === 0) {
		return header.deltas;
	}

	if (numPoints === undefined) {
		// Without a glyf point count, count both packed streams before splitting
		// X and Y. The requested point need not be the last point in the tuple.
		const data = header.serializedData;
		let count = 0;
		for (let pos = 0; pos < data.length; ) {
			const run = data[pos++]!;
			const length = (run & 0x3f) + 1;
			count += length;
			if (!(run & 0x80)) pos += run & 0x40 ? 2 * length : length;
		}
		if (count & 1 || count > 2 * (65536 + 4))
			throw new RangeError("Invalid glyph delta count");
		numPoints = count / 2;
	}
	header.deltas = decodeTupleDeltas(header.serializedData, numPoints);
	header.serializedData = new Uint8Array(0);
	return header.deltas;
}

function deltaReader(serializedData: Uint8Array): Reader {
	return new Reader(
		new DataView(
			serializedData.buffer,
			serializedData.byteOffset,
			serializedData.byteLength,
		),
	);
}

function decodeTupleDeltas(
	serializedData: Uint8Array,
	numPoints: number,
): PointDelta[] {
	const reader = deltaReader(serializedData);
	const xDeltas = numPoints > 0 ? parsePackedDeltas(reader, numPoints) : [];
	const yDeltas = numPoints > 0 ? parsePackedDeltas(reader, numPoints) : [];
	const deltas = new Array<PointDelta>(numPoints);

	for (let i = 0; i < numPoints; i++) {
		deltas[i] = {
			x: xDeltas[i] ?? 0,
			y: yDeltas[i] ?? 0,
		};
	}

	return deltas;
}
