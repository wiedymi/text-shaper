/**
 * WOFF2 to SFNT Converter
 *
 * Converts WOFF2 compressed fonts back to raw TTF/OTF format.
 * Reference: https://www.w3.org/TR/WOFF2/
 */

import { checkTtcIndex, TTCF_MAGIC } from "./ttc.ts";

// Known table tags indexed by flag value 0-62
const KNOWN_TAGS = [
	"cmap",
	"head",
	"hhea",
	"hmtx",
	"maxp",
	"name",
	"OS/2",
	"post",
	"cvt ",
	"fpgm",
	"glyf",
	"loca",
	"prep",
	"CFF ",
	"VORG",
	"EBDT",
	"EBLC",
	"gasp",
	"hdmx",
	"kern",
	"LTSH",
	"PCLT",
	"VDMX",
	"vhea",
	"vmtx",
	"BASE",
	"GDEF",
	"GPOS",
	"GSUB",
	"EBSC",
	"JSTF",
	"MATH",
	"CBDT",
	"CBLC",
	"COLR",
	"CPAL",
	"SVG ",
	"sbix",
	"acnt",
	"avar",
	"bdat",
	"bloc",
	"bsln",
	"cvar",
	"fdsc",
	"feat",
	"fmtx",
	"fvar",
	"gvar",
	"hsty",
	"just",
	"lcar",
	"mort",
	"morx",
	"opbd",
	"prop",
	"trak",
	"Zapf",
	"Silf",
	"Glat",
	"Gloc",
	"Feat",
	"Sill",
];

interface Woff2TableEntry {
	tag: string;
	origLength: number;
	transformLength: number;
	transformVersion: number;
}

/** Read UIntBase128 variable-length integer */
function readUIntBase128(data: Uint8Array, offset: { value: number }): number {
	let result = 0;
	for (let i = 0; i < 5; i++) {
		const byte = data[offset.value++];
		if (byte === undefined) throw new Error("Truncated UIntBase128");
		if (i === 0 && byte === 0x80) {
			throw new Error("Invalid UIntBase128: leading zeros");
		}
		if (result > 0x1ffffff) {
			throw new Error("UIntBase128 overflow");
		}
		result = result * 128 + (byte & 0x7f);
		if ((byte & 0x80) === 0) {
			return result;
		}
	}
	throw new Error("UIntBase128 too long");
}

/** Read 255UInt16 */
export function read255UInt16(
	data: Uint8Array,
	offset: { value: number },
): number {
	const code = data[offset.value++];
	if (code === 253) {
		const hi = data[offset.value++];
		const lo = data[offset.value++];
		return (hi << 8) | lo;
	} else if (code === 255) {
		return data[offset.value++] + 253;
	} else if (code === 254) {
		return data[offset.value++] + 253 * 2;
	}
	return code;
}

/** Parse WOFF2 table directory entries */
function parseTableDirectory(
	data: Uint8Array,
	offset: { value: number },
	numTables: number,
): Woff2TableEntry[] {
	const tables: Woff2TableEntry[] = [];

	for (let i = 0; i < numTables; i++) {
		const flags = data[offset.value++];
		const tagIndex = flags & 0x3f;
		const transformVersion = (flags >> 6) & 0x03;

		let tag: string;
		if (tagIndex === 63) {
			tag = String.fromCharCode(
				data[offset.value++],
				data[offset.value++],
				data[offset.value++],
				data[offset.value++],
			);
		} else {
			tag = KNOWN_TAGS[tagIndex];
		}

		const origLength = readUIntBase128(data, offset);
		const outline = tag === "glyf" || tag === "loca";
		if (
			transformVersion !== 0 &&
			!(outline && transformVersion === 3) &&
			!(tag === "hmtx" && transformVersion === 1)
		)
			throw new Error("Unsupported WOFF2 table transform");

		let transformLength = origLength;
		// glyf/loca: transform version 0 = transformed, 3 = null transform
		// others: transform version 0 = null transform
		const hasTransform = outline
			? transformVersion === 0
			: transformVersion !== 0;

		if (hasTransform) {
			transformLength = readUIntBase128(data, offset);
		}

		tables.push({ tag, origLength, transformLength, transformVersion });
	}

	return tables;
}

/** Read the collection directory and retain only the requested face. */
function parseCollectionDirectory(
	data: Uint8Array,
	view: DataView,
	offset: { value: number },
	tables: Woff2TableEntry[],
	index: number,
) {
	const version = view.getUint32(offset.value);
	offset.value += 4;
	if (version !== 0x00010000 && version !== 0x00020000)
		throw new Error("Invalid WOFF2 collection version");
	const count = read255UInt16(data, offset);
	if (!count) throw new Error("Invalid WOFF2 collection count");
	checkTtcIndex(index, count);

	let flavor = 0;
	const selected = new Set<Woff2TableEntry>();
	for (let i = 0; i < count; i++) {
		const tableCount = read255UInt16(data, offset);
		const faceFlavor = view.getUint32(offset.value);
		offset.value += 4;
		if (!tableCount || tableCount > tables.length)
			throw new Error("Invalid WOFF2 collection table count");
		if (i === index) flavor = faceFlavor;

		let glyf = -1;
		let loca = -1;
		for (let j = 0; j < tableCount; j++) {
			const tableIndex = read255UInt16(data, offset);
			const table = tables[tableIndex];
			if (!table) throw new Error("Invalid WOFF2 collection table index");
			if (table.tag === "glyf") glyf = tableIndex;
			if (table.tag === "loca") loca = tableIndex;
			if (i === index) selected.add(table);
		}
		// WOFF2 §4.2 pairs each face's outline tables in stream order.
		if ((glyf >= 0 || loca >= 0) && (glyf < 0 || loca !== glyf + 1))
			throw new Error("Mismatched WOFF2 collection glyf and loca tables");
	}
	return { flavor, selected };
}

/** Decompress Brotli data */
async function decompressBrotli(data: Uint8Array): Promise<Uint8Array> {
	// Try native DecompressionStream with "brotli" (Safari 18.4+, Deno)
	if (typeof DecompressionStream !== "undefined") {
		try {
			const ds = new DecompressionStream("brotli" as CompressionFormat);
			const blob = new Blob([data.buffer as ArrayBuffer]);
			const decompressedStream = blob.stream().pipeThrough(ds);
			const result = await new Response(decompressedStream).arrayBuffer();
			return new Uint8Array(result);
		} catch {
			// "brotli" not supported in this browser
		}
	}

	// Pure TypeScript brotli decoder
	const { decompress } = await import("./brotli/decode.ts");
	return decompress(data);
}

/** Write uint16 big-endian */
function writeUint16BE(arr: Uint8Array, offset: number, value: number): void {
	arr[offset] = (value >> 8) & 0xff;
	arr[offset + 1] = value & 0xff;
}

/** Write uint32 big-endian */
function writeUint32BE(arr: Uint8Array, offset: number, value: number): void {
	arr[offset] = (value >> 24) & 0xff;
	arr[offset + 1] = (value >> 16) & 0xff;
	arr[offset + 2] = (value >> 8) & 0xff;
	arr[offset + 3] = value & 0xff;
}

/** Read uint16 big-endian */
function readUint16BE(arr: Uint8Array, offset: number): number {
	return (arr[offset] << 8) | arr[offset + 1];
}

/** Read int16 big-endian */
function readInt16BE(arr: Uint8Array, offset: number): number {
	const val = readUint16BE(arr, offset);
	return val >= 0x8000 ? val - 0x10000 : val;
}

/** Read uint32 big-endian */
function readUint32BE(arr: Uint8Array, offset: number): number {
	return (
		((arr[offset] << 24) |
			(arr[offset + 1] << 16) |
			(arr[offset + 2] << 8) |
			arr[offset + 3]) >>>
		0
	);
}

/** Calculate OpenType checksum */
function calcChecksum(
	data: Uint8Array,
	offset: number,
	length: number,
): number {
	let sum = 0;
	const nLongs = Math.ceil(length / 4);
	for (let i = 0; i < nLongs; i++) {
		const idx = offset + i * 4;
		sum =
			(sum +
				(((data[idx] || 0) << 24) |
					((data[idx + 1] || 0) << 16) |
					((data[idx + 2] || 0) << 8) |
					(data[idx + 3] || 0))) >>>
			0;
	}
	return sum;
}

/** Round up to 4-byte boundary */
function pad4(n: number): number {
	return Math.ceil(n / 4) * 4;
}

/**
 * Decode triplet-encoded coordinates from WOFF2 glyph stream.
 * Based on fonttools implementation.
 *
 * Flag byte structure:
 *   bit 7: on-curve (0) or off-curve (1) - NOTE: inverted from TrueType!
 *   bits 0-6: encoding index (0-127)
 *
 * Encoding index determines:
 *   0-9: dy only (1 byte)
 *   10-19: dx only (1 byte)
 *   20-83: dx and dy (1 byte total)
 *   84-119: dx and dy (2 bytes total)
 *   120-123: dx and dy (3 bytes total)
 *   124-127: dx and dy (4 bytes total)
 */
function decodeTriplets(
	flagStream: Uint8Array,
	glyphStream: Uint8Array,
	nPoints: number,
	flagIdx: { value: number },
	glyphIdx: { value: number },
): { x: number; y: number; onCurve: boolean }[] {
	const points: { x: number; y: number; onCurve: boolean }[] = [];
	let x = 0,
		y = 0;

	function withSign(flag: number, baseval: number): number {
		return flag & 1 ? baseval : -baseval;
	}

	for (let i = 0; i < nPoints; i++) {
		const flag = flagStream[flagIdx.value++];
		const onCurve = flag >> 7 === 0; // bit 7 clear = on curve
		const flagValue = flag & 0x7f;

		let dx = 0,
			dy = 0;

		if (flagValue < 10) {
			// dy only, 1 byte
			dx = 0;
			dy = withSign(
				flag,
				((flagValue & 14) << 7) + glyphStream[glyphIdx.value++],
			);
		} else if (flagValue < 20) {
			// dx only, 1 byte
			dx = withSign(
				flag,
				(((flagValue - 10) & 14) << 7) + glyphStream[glyphIdx.value++],
			);
			dy = 0;
		} else if (flagValue < 84) {
			// Both in 1 byte
			const b0 = flagValue - 20;
			const b1 = glyphStream[glyphIdx.value++];
			dx = withSign(flag, 1 + (b0 & 0x30) + (b1 >> 4));
			dy = withSign(flag >> 1, 1 + ((b0 & 0x0c) << 2) + (b1 & 0x0f));
		} else if (flagValue < 120) {
			// Both in 2 bytes
			const b0 = flagValue - 84;
			dx = withSign(
				flag,
				1 + (Math.floor(b0 / 12) << 8) + glyphStream[glyphIdx.value++],
			);
			dy = withSign(
				flag >> 1,
				1 + (((b0 % 12) >> 2) << 8) + glyphStream[glyphIdx.value++],
			);
		} else if (flagValue < 124) {
			// Both in 3 bytes
			const b1 = glyphStream[glyphIdx.value++];
			const b2 = glyphStream[glyphIdx.value++];
			const b3 = glyphStream[glyphIdx.value++];
			dx = withSign(flag, (b1 << 4) + (b2 >> 4));
			dy = withSign(flag >> 1, ((b2 & 0x0f) << 8) + b3);
		} else {
			// Both in 4 bytes
			dx = withSign(
				flag,
				(glyphStream[glyphIdx.value++] << 8) + glyphStream[glyphIdx.value++],
			);
			dy = withSign(
				flag >> 1,
				(glyphStream[glyphIdx.value++] << 8) + glyphStream[glyphIdx.value++],
			);
		}

		x += dx;
		y += dy;
		points.push({ x, y, onCurve });
	}

	return points;
}

/** Reconstruct glyf and loca tables from WOFF2 transformed format */
function reconstructGlyfLoca(
	glyfTransform: Uint8Array,
	numGlyphs: number,
	indexFormat: number,
): { glyf: Uint8Array; loca: Uint8Array } {
	let offset = 0;

	// Read transformed glyf header (per WOFF2 spec Table 1)
	const version = readUint16BE(glyfTransform, offset);
	offset += 2;
	if (version !== 0) {
		throw new Error(`Unsupported glyf transform version: ${version}`);
	}
	const optionFlags = readUint16BE(glyfTransform, offset);
	offset += 2;
	const numGlyphsHeader = readUint16BE(glyfTransform, offset);
	offset += 2;
	const indexFormatHeader = readUint16BE(glyfTransform, offset);
	offset += 2;

	const nContourStreamSize = readUint32BE(glyfTransform, offset);
	offset += 4;
	const nPointsStreamSize = readUint32BE(glyfTransform, offset);
	offset += 4;
	const flagStreamSize = readUint32BE(glyfTransform, offset);
	offset += 4;
	const glyphStreamSize = readUint32BE(glyfTransform, offset);
	offset += 4;
	const compositeStreamSize = readUint32BE(glyfTransform, offset);
	offset += 4;
	const bboxStreamSize = readUint32BE(glyfTransform, offset);
	offset += 4;
	const instructionStreamSize = readUint32BE(glyfTransform, offset);
	offset += 4;

	const overlapLength = optionFlags & 1 ? Math.ceil(numGlyphs / 8) : 0;
	if (
		numGlyphsHeader !== numGlyphs ||
		indexFormatHeader !== indexFormat ||
		nContourStreamSize !== 2 * numGlyphs ||
		offset +
			nContourStreamSize +
			nPointsStreamSize +
			flagStreamSize +
			glyphStreamSize +
			compositeStreamSize +
			bboxStreamSize +
			instructionStreamSize +
			overlapLength !==
			glyfTransform.length
	)
		throw new Error("Invalid WOFF2 glyph stream sizes");

	// Extract streams
	const nContourStream = glyfTransform.slice(
		offset,
		offset + nContourStreamSize,
	);
	offset += nContourStreamSize;
	const nPointsStream = glyfTransform.slice(offset, offset + nPointsStreamSize);
	offset += nPointsStreamSize;
	const flagStream = glyfTransform.slice(offset, offset + flagStreamSize);
	offset += flagStreamSize;
	const glyphStream = glyfTransform.slice(offset, offset + glyphStreamSize);
	offset += glyphStreamSize;
	const compositeStream = glyfTransform.slice(
		offset,
		offset + compositeStreamSize,
	);
	offset += compositeStreamSize;
	const bboxStream = glyfTransform.slice(offset, offset + bboxStreamSize);
	offset += bboxStreamSize;
	const instructionStream = glyfTransform.slice(
		offset,
		offset + instructionStreamSize,
	);

	const overlapBitmap = glyfTransform.subarray(offset + instructionStreamSize);
	const bboxBitmapLength = (((numGlyphs + 31) >>> 5) << 2) >>> 0;
	if (bboxBitmapLength > bboxStream.length)
		throw new Error("Truncated WOFF2 bounding box bitmap");
	const bboxBitmap = bboxStream.subarray(0, bboxBitmapLength);
	const bboxData = bboxStream.subarray(bboxBitmap.length);

	// Stream indices
	const nContourIdx = { value: 0 };
	const nPointsIdx = { value: 0 };
	const flagIdx = { value: 0 };
	const glyphIdx = { value: 0 };
	const compositeIdx = { value: 0 };
	const bboxIdx = { value: 0 };
	let instructionOffset = 0;

	// WOFF2 section 5.1 uses the same pair of streams for both glyph types.
	function readInstructions(): Uint8Array {
		const length = read255UInt16(glyphStream, glyphIdx);
		if (glyphIdx.value > glyphStream.length) {
			throw new Error("Truncated WOFF2 instruction length");
		}
		const start = instructionOffset;
		instructionOffset += length;
		if (instructionOffset > instructionStream.length) {
			throw new Error("Truncated WOFF2 instruction stream");
		}
		return instructionStream.subarray(start, instructionOffset);
	}

	// First pass: calculate glyf size
	const glyphOffsets: number[] = [0];
	const glyphParts: Uint8Array[] = [];
	let totalGlyfSize = 0;

	function appendGlyph(data: Uint8Array) {
		glyphParts.push(data);
		// Short loca stores word offsets. Extra padding can push even a
		// representable final offset beyond 0xffff words.
		totalGlyfSize +=
			indexFormat === 0 ? data.length + (data.length & 1) : pad4(data.length);
		glyphOffsets.push(totalGlyfSize);
	}

	for (let g = 0; g < numGlyphs; g++) {
		const nContours = readInt16BE(nContourStream, nContourIdx.value);
		nContourIdx.value += 2;
		const hasBbox =
			g < numGlyphs &&
			g >>> 3 < bboxBitmap.length &&
			(bboxBitmap[g >>> 3]! & (0x80 >> (g & 7))) !== 0;

		if (nContours === 0) {
			if (hasBbox)
				throw new Error("Empty WOFF2 glyph has an explicit bounding box");
			appendGlyph(new Uint8Array(0));
			continue;
		}

		if (nContours > 0) {
			// Simple glyph
			const glyphData = reconstructSimpleGlyph(
				nContours,
				nPointsStream,
				nPointsIdx,
				flagStream,
				flagIdx,
				glyphStream,
				glyphIdx,
				bboxData,
				bboxIdx,
				readInstructions,
				hasBbox,
				(overlapBitmap[g >>> 3]! & (0x80 >> (g & 7))) !== 0,
			);
			appendGlyph(glyphData);
		} else {
			// Composite glyph (nContours === -1)
			const glyphData = reconstructCompositeGlyph(
				compositeStream,
				compositeIdx,
				bboxData,
				bboxIdx,
				readInstructions,
				hasBbox,
			);
			appendGlyph(glyphData);
		}
	}

	// Build glyf table
	if (indexFormat === 0 && totalGlyfSize > 2 * 0xffff)
		throw new Error("WOFF2 short loca overflow");
	const glyf = new Uint8Array(totalGlyfSize);
	for (let i = 0; i < glyphParts.length; i++) {
		glyf.set(glyphParts[i]!, glyphOffsets[i]);
	}

	// Build loca table
	const locaSize =
		indexFormat === 0 ? (numGlyphs + 1) * 2 : (numGlyphs + 1) * 4;
	const loca = new Uint8Array(locaSize);

	for (let i = 0; i <= numGlyphs; i++) {
		if (indexFormat === 0) {
			writeUint16BE(loca, i * 2, glyphOffsets[i] / 2);
		} else {
			writeUint32BE(loca, i * 4, glyphOffsets[i]);
		}
	}

	return { glyf, loca };
}

function reconstructSimpleGlyph(
	nContours: number,
	nPointsStream: Uint8Array,
	nPointsIdx: { value: number },
	flagStream: Uint8Array,
	flagIdx: { value: number },
	glyphStream: Uint8Array,
	glyphIdx: { value: number },
	bboxStream: Uint8Array,
	bboxIdx: { value: number },
	readInstructions: () => Uint8Array,
	hasBbox: boolean,
	overlap: boolean,
): Uint8Array {
	// Read endpoints
	const endPtsOfContours: number[] = [];
	let totalPoints = 0;
	for (let c = 0; c < nContours; c++) {
		const nPoints = read255UInt16(nPointsStream, nPointsIdx);
		if (!nPoints || nPointsIdx.value > nPointsStream.length)
			throw new Error("Invalid WOFF2 contour point count");
		totalPoints += nPoints;
		endPtsOfContours.push(totalPoints - 1);
	}

	if (totalPoints > 65536 || flagIdx.value + totalPoints > flagStream.length)
		throw new Error("Invalid WOFF2 point flags");

	// Read point data using triplet encoding
	const points = decodeTriplets(
		flagStream,
		glyphStream,
		totalPoints,
		flagIdx,
		glyphIdx,
	);

	// Read/compute bbox
	let xMin: number, yMin: number, xMax: number, yMax: number;
	if (hasBbox) {
		if (bboxIdx.value + 8 > bboxStream.length)
			throw new Error("Truncated WOFF2 bounding box");
		xMin = readInt16BE(bboxStream, bboxIdx.value);
		bboxIdx.value += 2;
		yMin = readInt16BE(bboxStream, bboxIdx.value);
		bboxIdx.value += 2;
		xMax = readInt16BE(bboxStream, bboxIdx.value);
		bboxIdx.value += 2;
		yMax = readInt16BE(bboxStream, bboxIdx.value);
		bboxIdx.value += 2;
	} else {
		// Compute bbox
		xMin = yMin = 0x7fff;
		xMax = yMax = -0x8000;
		for (let i = 0; i < points.length; i++) {
			const pt = points[i]!;
			xMin = Math.min(xMin, pt.x);
			yMin = Math.min(yMin, pt.y);
			xMax = Math.max(xMax, pt.x);
			yMax = Math.max(yMax, pt.y);
		}
	}

	const instructions = readInstructions();
	const instructionLength = instructions.length;

	// Encode glyph in TrueType format
	// Convert absolute coords to deltas and encode
	const xDeltas: number[] = [];
	const yDeltas: number[] = [];
	let prevX = 0,
		prevY = 0;
	for (let i = 0; i < points.length; i++) {
		const pt = points[i]!;
		xDeltas.push(pt.x - prevX);
		yDeltas.push(pt.y - prevY);
		prevX = pt.x;
		prevY = pt.y;
	}

	// Encode flags and coordinates
	const encodedFlags: number[] = [];
	const encodedX: number[] = [];
	const encodedY: number[] = [];
	let lastFlag = -1;
	let repeats = 0;

	for (let i = 0; i < totalPoints; i++) {
		let flag = points[i].onCurve ? 1 : 0;
		if (i === 0 && overlap) flag |= 0x40;
		const dx = xDeltas[i];
		const dy = yDeltas[i];

		// X encoding
		if (dx === 0) {
			flag |= 0x10; // x-same
		} else if (dx >= -255 && dx <= 255) {
			flag |= 0x02; // x-short
			if (dx > 0) flag |= 0x10; // positive
			encodedX.push(Math.abs(dx));
		} else {
			encodedX.push((dx >> 8) & 0xff, dx & 0xff);
		}

		// Y encoding
		if (dy === 0) {
			flag |= 0x20; // y-same
		} else if (dy >= -255 && dy <= 255) {
			flag |= 0x04; // y-short
			if (dy > 0) flag |= 0x20; // positive
			encodedY.push(Math.abs(dy));
		} else {
			encodedY.push((dy >> 8) & 0xff, dy & 0xff);
		}

		// Restoring TrueType flag runs keeps large glyph sets within short
		// loca range. The count byte excludes the first point in the run.
		if (flag === lastFlag && repeats < 255) {
			if (!repeats) {
				encodedFlags[encodedFlags.length - 1] = flag | 0x08;
				encodedFlags.push(0);
			}
			encodedFlags[encodedFlags.length - 1] = ++repeats;
		} else {
			encodedFlags.push(flag);
			lastFlag = flag;
			repeats = 0;
		}
	}

	// Build glyph buffer
	const headerSize = 10 + nContours * 2 + 2 + instructionLength;
	const totalSize =
		headerSize + encodedFlags.length + encodedX.length + encodedY.length;
	const data = new Uint8Array(totalSize);
	let off = 0;

	// Header
	writeUint16BE(data, off, nContours);
	off += 2;
	writeUint16BE(data, off, xMin & 0xffff);
	off += 2;
	writeUint16BE(data, off, yMin & 0xffff);
	off += 2;
	writeUint16BE(data, off, xMax & 0xffff);
	off += 2;
	writeUint16BE(data, off, yMax & 0xffff);
	off += 2;

	// End points
	for (let i = 0; i < endPtsOfContours.length; i++) {
		const endPt = endPtsOfContours[i]!;
		writeUint16BE(data, off, endPt);
		off += 2;
	}

	// Instructions
	writeUint16BE(data, off, instructionLength);
	off += 2;
	data.set(instructions, off);
	off += instructionLength;

	// Flags
	for (let i = 0; i < encodedFlags.length; i++) {
		const f = encodedFlags[i]!;
		data[off++] = f;
	}

	// X coordinates
	for (let i = 0; i < encodedX.length; i++) {
		const x = encodedX[i]!;
		data[off++] = x;
	}

	// Y coordinates
	for (let i = 0; i < encodedY.length; i++) {
		const y = encodedY[i]!;
		data[off++] = y;
	}

	return data.slice(0, off);
}

function reconstructCompositeGlyph(
	compositeStream: Uint8Array,
	compositeIdx: { value: number },
	bboxStream: Uint8Array,
	bboxIdx: { value: number },
	readInstructions: () => Uint8Array,
	hasBbox: boolean,
): Uint8Array {
	const parts: number[] = [];

	// Read bbox
	if (!hasBbox || bboxIdx.value + 8 > bboxStream.length) {
		throw new Error("Composite glyph missing explicit bbox");
	}
	const xMin = readInt16BE(bboxStream, bboxIdx.value);
	bboxIdx.value += 2;
	const yMin = readInt16BE(bboxStream, bboxIdx.value);
	bboxIdx.value += 2;
	const xMax = readInt16BE(bboxStream, bboxIdx.value);
	bboxIdx.value += 2;
	const yMax = readInt16BE(bboxStream, bboxIdx.value);
	bboxIdx.value += 2;

	// Header
	parts.push(0xff, 0xff); // nContours = -1
	parts.push((xMin >> 8) & 0xff, xMin & 0xff);
	parts.push((yMin >> 8) & 0xff, yMin & 0xff);
	parts.push((xMax >> 8) & 0xff, xMax & 0xff);
	parts.push((yMax >> 8) & 0xff, yMax & 0xff);

	// Read components
	let hasMoreComponents = true;
	let hasInstructions = false;

	while (hasMoreComponents) {
		const flags = readUint16BE(compositeStream, compositeIdx.value);
		compositeIdx.value += 2;
		const glyphIndex = readUint16BE(compositeStream, compositeIdx.value);
		compositeIdx.value += 2;

		parts.push((flags >> 8) & 0xff, flags & 0xff);
		parts.push((glyphIndex >> 8) & 0xff, glyphIndex & 0xff);

		// Arguments
		if (flags & 0x0001) {
			// ARG_1_AND_2_ARE_WORDS
			parts.push(compositeStream[compositeIdx.value++]);
			parts.push(compositeStream[compositeIdx.value++]);
			parts.push(compositeStream[compositeIdx.value++]);
			parts.push(compositeStream[compositeIdx.value++]);
		} else {
			parts.push(compositeStream[compositeIdx.value++]);
			parts.push(compositeStream[compositeIdx.value++]);
		}

		// Transform
		if (flags & 0x0008) {
			// WE_HAVE_A_SCALE
			parts.push(compositeStream[compositeIdx.value++]);
			parts.push(compositeStream[compositeIdx.value++]);
		} else if (flags & 0x0040) {
			// WE_HAVE_AN_X_AND_Y_SCALE
			for (let i = 0; i < 4; i++)
				parts.push(compositeStream[compositeIdx.value++]);
		} else if (flags & 0x0080) {
			// WE_HAVE_A_TWO_BY_TWO
			for (let i = 0; i < 8; i++)
				parts.push(compositeStream[compositeIdx.value++]);
		}

		if (compositeIdx.value > compositeStream.length)
			throw new Error("Truncated WOFF2 component");
		hasMoreComponents = (flags & 0x0020) !== 0;
		if (flags & 0x0100) hasInstructions = true;
	}

	if (!hasInstructions) return Uint8Array.from(parts);

	const instructions = readInstructions();
	const data = new Uint8Array(parts.length + 2 + instructions.length);
	data.set(parts);
	writeUint16BE(data, parts.length, instructions.length);
	data.set(instructions, parts.length + 2);
	return data;
}

/** Restore omitted bearings from glyph bounds (WOFF2 section 5.4). */
function reconstructHmtx(
	tables: Map<string, Uint8Array>,
	numGlyphs: number,
	indexFormat: number,
): Uint8Array {
	const data = tables.get("hmtx")!;
	const hhea = tables.get("hhea");
	const glyf = tables.get("glyf");
	const loca = tables.get("loca");
	if (!hhea || hhea.length < 36 || !glyf || !loca)
		throw new Error("Missing WOFF2 metric dependencies");
	const count = readUint16BE(hhea, 34);
	const flags = data[0];
	const expected =
		1 +
		2 * (count + (flags & 1 ? 0 : count) + (flags & 2 ? 0 : numGlyphs - count));
	if (
		!count ||
		count > numGlyphs ||
		!flags ||
		flags > 3 ||
		data.length !== expected ||
		loca.length < (numGlyphs + 1) * (indexFormat ? 4 : 2)
	)
		throw new Error("Invalid WOFF2 horizontal metrics");

	const metrics = new Uint8Array(2 * (numGlyphs + count));
	let bearingOffset = 1 + count * 2;
	let out = 0;
	for (let i = 0; i < numGlyphs; i++) {
		if (i < count) {
			writeUint16BE(metrics, out, readUint16BE(data, 1 + 2 * i));
			out += 2;
		}
		let bearing: number;
		if (flags & (i < count ? 1 : 2)) {
			const start = indexFormat
				? readUint32BE(loca, i * 4)
				: 2 * readUint16BE(loca, i * 2);
			const end = indexFormat
				? readUint32BE(loca, i * 4 + 4)
				: 2 * readUint16BE(loca, i * 2 + 2);
			if (end > glyf.length || (end !== start && end < start + 10))
				throw new Error("Invalid WOFF2 glyph bounds");
			bearing = start === end ? 0 : readInt16BE(glyf, start + 2);
		} else {
			bearing = readInt16BE(data, bearingOffset);
			bearingOffset += 2;
		}
		writeUint16BE(metrics, out, bearing);
		out += 2;
	}
	return metrics;
}

/** Only zero padding to a four-byte boundary may separate WOFF2 blocks. */
function checkBlockPadding(view: DataView, end: number, next: number): void {
	if (next !== pad4(end)) throw new Error("Invalid WOFF2 block offset");
	for (let i = end; i < next; i++) {
		if (view.getUint8(i) !== 0) throw new Error("Invalid WOFF2 padding");
	}
}

function checkFileBlocks(view: DataView, end: number): void {
	if (view.getUint32(8) !== view.byteLength)
		throw new Error("Invalid WOFF2 file length");
	if (end > view.byteLength) throw new Error("Truncated WOFF2 compressed data");

	// Optional metadata, then private data. Both offsets are file-relative.
	for (const field of [28, 40]) {
		const offset = view.getUint32(field);
		const length = view.getUint32(field + 4);
		if (!offset && !length) continue;
		if (!length || offset + length > view.byteLength)
			throw new Error("Invalid WOFF2 block length");
		checkBlockPadding(view, end, offset);
		end = offset + length;
	}
	if (end === view.byteLength) return;
	if (view.getUint32(40)) throw new Error("Data after WOFF2 private block");
	checkBlockPadding(view, end, view.byteLength);
}

/** Convert a WOFF2 face to a standalone sfnt. */
export async function woff2ToSfnt(
	buffer: ArrayBuffer,
	collectionIndex = 0,
): Promise<ArrayBuffer> {
	const data = new Uint8Array(buffer);
	const view = new DataView(buffer);

	// Read header
	const signature = view.getUint32(0, false);
	if (signature !== 0x774f4632) {
		throw new Error("Not a valid WOFF2 file");
	}

	const flavor = view.getUint32(4, false);
	const numTables = view.getUint16(12, false);
	const totalCompressedSize = view.getUint32(20, false);

	// Parse table directory
	const offset = { value: 48 };
	const allTables = parseTableDirectory(data, offset, numTables);
	const collection =
		flavor === TTCF_MAGIC
			? parseCollectionDirectory(data, view, offset, allTables, collectionIndex)
			: null;

	const compressedEnd = offset.value + totalCompressedSize;
	checkFileBlocks(view, compressedEnd);

	// Decompress all table data
	const compressedData = data.slice(offset.value, compressedEnd);
	const decompressedData = await decompressBrotli(compressedData);

	if (
		allTables.reduce((sum, table) => sum + table.transformLength, 0) !==
		decompressedData.length
	)
		throw new Error("Invalid WOFF2 decompressed size");

	// Extract individual table data
	const tableData: Map<string, Uint8Array> = new Map();
	let decompOffset = 0;

	const tables = collection ? [] : allTables;
	for (const table of allTables) {
		const end = decompOffset + table.transformLength;
		if (!collection || collection.selected.has(table)) {
			tableData.set(table.tag, decompressedData.slice(decompOffset, end));
			if (collection) tables.push(table);
		}
		decompOffset = end;
	}

	// Get metadata from maxp and head
	const maxpData = tableData.get("maxp");
	const headData = tableData.get("head");
	if (!maxpData || !headData) {
		throw new Error("Missing required tables");
	}

	if (headData.length < 54 || maxpData.length < 6)
		throw new Error("Truncated WOFF2 font header");
	// The head directory checksum and whole-font adjustment both use zero here.
	writeUint32BE(headData, 8, 0);
	const numGlyphs = readUint16BE(maxpData, 4);
	const indexToLocFormat = readInt16BE(headData, 50);

	// Handle glyf/loca transform
	const glyfEntry = tables.find((t) => t.tag === "glyf");
	const locaEntry = tables.find((t) => t.tag === "loca");

	if (
		(glyfEntry?.transformVersion === 0) !==
		(locaEntry?.transformVersion === 0)
	)
		throw new Error("Mismatched WOFF2 glyf and loca transforms");

	if (glyfEntry?.transformVersion === 0 && locaEntry) {
		if (
			(indexToLocFormat !== 0 && indexToLocFormat !== 1) ||
			locaEntry.transformLength !== 0 ||
			locaEntry.origLength !== (numGlyphs + 1) * (indexToLocFormat ? 4 : 2)
		)
			throw new Error("Invalid WOFF2 loca length");
		const glyfTransformed = tableData.get("glyf");
		if (!glyfTransformed) {
			throw new Error("Missing glyf table data for transform");
		}
		const { glyf, loca } = reconstructGlyfLoca(
			glyfTransformed,
			numGlyphs,
			indexToLocFormat,
		);
		tableData.set("glyf", glyf);
		tableData.set("loca", loca);

		// Update lengths
		glyfEntry.origLength = glyf.length;
	}

	const hmtxEntry = tables.find((table) => table.tag === "hmtx");
	if (hmtxEntry?.transformVersion === 1) {
		const metrics = reconstructHmtx(tableData, numGlyphs, indexToLocFormat);
		if (hmtxEntry.origLength !== metrics.length)
			throw new Error("Invalid WOFF2 hmtx length");
		tableData.set("hmtx", metrics);
	}

	// WOFF2 entries follow the compressed stream. The sfnt directory must
	// instead use ascending tag bytes, independent of the user's locale.
	tables.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

	// Calculate SFNT size
	const headerSize = 12;
	const tableCount = tables.length;
	const directorySize = tableCount * 16;
	let tableOffset = headerSize + directorySize;

	const tableOffsets: number[] = [];
	for (let i = 0; i < tables.length; i++) {
		const table = tables[i]!;
		tableOffsets.push(tableOffset);
		tableOffset += pad4(table.origLength);
	}

	// Build output
	const output = new Uint8Array(tableOffset);

	// SFNT header
	const entrySelector = Math.floor(Math.log2(tableCount));
	const searchRange = 2 ** entrySelector * 16;
	const rangeShift = directorySize - searchRange;

	writeUint32BE(output, 0, collection?.flavor ?? flavor);
	writeUint16BE(output, 4, tableCount);
	writeUint16BE(output, 6, searchRange);
	writeUint16BE(output, 8, entrySelector);
	writeUint16BE(output, 10, rangeShift);

	// Table directory and data
	let headOffset = -1;
	for (let i = 0; i < tables.length; i++) {
		const table = tables[i];
		const tdata = tableData.get(table.tag);
		if (!tdata) {
			throw new Error(`Missing table data for ${table.tag}`);
		}
		const dirOffset = headerSize + i * 16;

		const tableOff = tableOffsets[i];
		if (table.tag === "head" && tableOff !== undefined) {
			headOffset = tableOff;
		}

		// Tag
		for (let j = 0; j < 4; j++) {
			output[dirOffset + j] = table.tag.charCodeAt(j);
		}

		// Checksum
		const checksum = calcChecksum(tdata, 0, tdata.length);
		writeUint32BE(output, dirOffset + 4, checksum);

		// Offset
		writeUint32BE(output, dirOffset + 8, tableOffsets[i]);

		// Length
		writeUint32BE(output, dirOffset + 12, table.origLength);

		// Copy table data
		output.set(tdata.slice(0, table.origLength), tableOffsets[i]);
	}

	// Fix head checksum adjustment
	if (headOffset >= 0) {
		const totalChecksum = calcChecksum(output, 0, output.length);
		const checksumAdjustment = (0xb1b0afba - totalChecksum) >>> 0;
		writeUint32BE(output, headOffset + 8, checksumAdjustment);
	}

	return output.buffer;
}
