import { Gunzip } from "fflate";
import type { GlyphId, uint16, uint32 } from "../../types.ts";
import type { Reader } from "../binary/reader.ts";

/**
 * SVG table
 * Contains SVG documents for color glyph rendering
 */
export interface SvgTable {
	version: uint16;
	documentRecords: SvgDocumentRecord[];
}

/**
 * SVG document record
 * Maps a range of glyphs to an SVG document
 */
export interface SvgDocumentRecord {
	startGlyphID: GlyphId;
	endGlyphID: GlyphId;
	svgDoc: string;
}

/**
 * Parse SVG table
 */
export function parseSvg(reader: Reader): SvgTable {
	const tableStart = reader.offset;
	const version = reader.uint16();

	// SVG Document List offset (from start of SVG table)
	const svgDocumentListOffset = reader.offset32();

	// Reserved
	reader.skip(4);

	// Parse document list
	const listReader = reader.sliceFrom(tableStart + svgDocumentListOffset);
	const numEntries = listReader.uint16();

	// No entries: return empty table
	if (numEntries === 0) {
		return { version, documentRecords: [] };
	}

	// Read document index entries
	const entries: {
		startGlyphID: uint16;
		endGlyphID: uint16;
		svgDocOffset: uint32;
		svgDocLength: uint32;
	}[] = [];

	for (let i = 0; i < numEntries; i++) {
		entries.push({
			startGlyphID: listReader.uint16(),
			endGlyphID: listReader.uint16(),
			svgDocOffset: listReader.offset32(),
			svgDocLength: listReader.uint32(),
		});
	}

	// Parse SVG documents
	const documentRecords: SvgDocumentRecord[] = [];
	const decoder = new TextDecoder("utf-8");

	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i]!;
		// SVG doc offset is relative to SVG Document List
		const docReader = listReader.sliceFrom(entry.svgDocOffset);
		const svgBytes = docReader.bytes(entry.svgDocLength);

		const svgDoc =
			svgBytes[0] === 0x1f && svgBytes[1] === 0x8b
				? decodeGzip(svgBytes)
				: decoder.decode(svgBytes);

		documentRecords.push({
			startGlyphID: entry.startGlyphID,
			endGlyphID: entry.endGlyphID,
			svgDoc,
		});
	}

	return { version, documentRecords };
}

/**
 * Get SVG document for a glyph
 * Returns null if no SVG exists for this glyph
 */
export function getSvgDocument(svg: SvgTable, glyphId: GlyphId): string | null {
	if ((glyphId & 0xffff) !== glyphId) return null;
	for (let i = 0; i < svg.documentRecords.length; i++) {
		const record = svg.documentRecords[i]!;
		if (glyphId >= record.startGlyphID && glyphId <= record.endGlyphID) {
			return record.svgDoc;
		}
	}
	return null;
}

/**
 * Check if a glyph has an SVG representation
 */
export function hasSvgGlyph(svg: SvgTable, glyphId: GlyphId): boolean {
	return getSvgDocument(svg, glyphId) !== null;
}

/**
 * Get all glyph IDs that have SVG representations
 */
export function getSvgGlyphIds(svg: SvgTable): GlyphId[] {
	const glyphIds: GlyphId[] = [];

	for (let i = 0; i < svg.documentRecords.length; i++) {
		const record = svg.documentRecords[i]!;
		for (let gid = record.startGlyphID; gid <= record.endGlyphID; gid++) {
			glyphIds.push(gid);
		}
	}

	return glyphIds;
}

// The lazy Font.svg getter is synchronous, including in browsers.
// Keep one decoder across gzip members, which may split a UTF-8 character.
function decodeGzip(data: Uint8Array): string {
	const decoder = new TextDecoder();
	let text = "";
	try {
		const inflater = new Gunzip((bytes, final) => {
			text += decoder.decode(bytes, { stream: !final });
		});
		inflater.push(data, true);
		return text;
	} catch {
		// Preserve the plain-text fallback for unreadable records.
		return new TextDecoder().decode(data);
	}
}

/**
 * Async version of gzip decompression
 */
export async function decompressSvgDocument(data: Uint8Array): Promise<string> {
	// Not enough bytes or no magic -> plain decode
	if (data.length < 2 || data[0] !== 0x1f || data[1] !== 0x8b) {
		return new TextDecoder().decode(data);
	}

	if (typeof DecompressionStream === "undefined") return decodeGzip(data);
	try {
		// Consume output as it is produced so backpressure cannot stall writes.
		const source = new Blob([data as Uint8Array<ArrayBuffer>]);
		const stream = source.stream().pipeThrough(new DecompressionStream("gzip"));
		return await new Response(stream).text();
	} catch {
		// Browser streams accept one gzip member. An SVG can span several.
		return decodeGzip(data);
	}
}
