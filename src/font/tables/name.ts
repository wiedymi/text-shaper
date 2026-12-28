import type { uint16 } from "../../types.ts";
import type { Reader } from "../binary/reader.ts";
import { decodeMacRoman } from "./mac-roman.ts";

/** Name IDs */
export const NameId = {
	Copyright: 0,
	FontFamily: 1,
	FontSubfamily: 2,
	UniqueID: 3,
	FullName: 4,
	Version: 5,
	PostScriptName: 6,
	Trademark: 7,
	Manufacturer: 8,
	Designer: 9,
	Description: 10,
	ManufacturerURL: 11,
	DesignerURL: 12,
	License: 13,
	LicenseURL: 14,
	Reserved: 15,
	TypographicFamily: 16,
	TypographicSubfamily: 17,
	CompatibleFullName: 18,
	SampleText: 19,
	PostScriptCIDFindfontName: 20,
	WWSFamily: 21,
	WWSSubfamily: 22,
	LightBackgroundPalette: 23,
	DarkBackgroundPalette: 24,
	VariationsPostScriptNamePrefix: 25,
} as const;

/** Platform IDs */
export const PlatformId = {
	Unicode: 0,
	Macintosh: 1,
	Reserved: 2,
	Windows: 3,
} as const;

/** Windows encoding IDs */
export const WindowsEncodingId = {
	Symbol: 0,
	UnicodeBMP: 1,
	ShiftJIS: 2,
	PRC: 3,
	Big5: 4,
	Wansung: 5,
	Johab: 6,
	UnicodeFullRepertoire: 10,
} as const;

/** A single name record */
export interface NameRecord {
	platformId: uint16;
	encodingId: uint16;
	languageId: uint16;
	nameId: uint16;
	value: string;
}

/** Name table */
export interface NameTable {
	format: uint16;
	records: NameRecord[];
}

/**
 * Parse name table - font naming information in multiple languages
 * @param reader - Reader positioned at start of name table
 * @returns Parsed name table with decoded name records
 */
export function parseName(reader: Reader): NameTable {
	const start = reader.offset;
	const format = reader.uint16();
	const count = reader.uint16();
	const stringOffset = start + reader.uint16();

	// Validate the complete record list before decoding any string.
	if (count * 12 > reader.remaining)
		throw new RangeError("Read outside font table");
	const records: NameRecord[] = [];

	for (let i = 0; i < count; i++) {
		const platformId = reader.uint16();
		const encodingId = reader.uint16();
		const languageId = reader.uint16();
		const nameId = reader.uint16();
		const length = reader.uint16();
		const offset = reader.uint16();
		const value = decodeNameString(
			reader.sliceFrom(stringOffset + offset),
			length,
			platformId,
			encodingId,
			languageId,
		);
		if (value !== null)
			records.push({ platformId, encodingId, languageId, nameId, value });
	}

	return { format, records };
}

function isWindowsUnicode(encodingId: number): boolean {
	return (
		encodingId === WindowsEncodingId.UnicodeBMP ||
		encodingId === WindowsEncodingId.UnicodeFullRepertoire
	);
}

/** Decode name string based on platform and encoding */
function decodeNameString(
	reader: Reader,
	length: number,
	platformId: number,
	encodingId: number,
	languageId: number,
): string | null {
	// Windows Symbol, ShiftJIS, and Johab use UTF-16BE in the name table.
	if (
		platformId === PlatformId.Unicode ||
		(platformId === PlatformId.Windows &&
			(encodingId === WindowsEncodingId.Symbol ||
				encodingId === WindowsEncodingId.ShiftJIS ||
				encodingId === WindowsEncodingId.Johab ||
				isWindowsUnicode(encodingId)))
	) {
		// A partial code unit must not borrow the next string's first byte.
		if (length & 1) return null;
		return reader.utf16be(length);
	}

	if (platformId === PlatformId.Macintosh && encodingId === 0) {
		return decodeMacRoman(reader.bytes(length), languageId);
	}

	// Skip unsupported encodings
	return null;
}

/** Get a specific name by ID, preferring Windows Unicode */
export function getNameById(
	table: NameTable,
	nameId: number,
	languageId?: number,
): string | null {
	// Prefer Windows Unicode, including full-repertoire names.
	for (let i = 0; i < table.records.length; i++) {
		const record = table.records[i]!;
		if (record.nameId !== nameId) continue;
		if (
			record.platformId === PlatformId.Windows &&
			isWindowsUnicode(record.encodingId)
		) {
			if (languageId === undefined || record.languageId === languageId) {
				return record.value;
			}
		}
	}

	// Fallback to Unicode platform
	for (let i = 0; i < table.records.length; i++) {
		const record = table.records[i]!;
		if (record.nameId !== nameId) continue;
		if (record.platformId === PlatformId.Unicode) {
			if (languageId === undefined || record.languageId === languageId) {
				return record.value;
			}
		}
	}

	// Fallback to any platform
	for (let i = 0; i < table.records.length; i++) {
		const record = table.records[i]!;
		if (record.nameId !== nameId) continue;
		if (languageId === undefined || record.languageId === languageId) {
			return record.value;
		}
	}

	return null;
}

/** Get font family name */
export function getFontFamily(table: NameTable): string | null {
	// Prefer typographic family (16) over basic family (1)
	return (
		getNameById(table, NameId.TypographicFamily) ??
		getNameById(table, NameId.FontFamily)
	);
}

/** Get font subfamily (style) */
export function getFontSubfamily(table: NameTable): string | null {
	return (
		getNameById(table, NameId.TypographicSubfamily) ??
		getNameById(table, NameId.FontSubfamily)
	);
}

/** Get full font name */
export function getFullName(table: NameTable): string | null {
	return getNameById(table, NameId.FullName);
}

/** Get PostScript name */
export function getPostScriptName(table: NameTable): string | null {
	return getNameById(table, NameId.PostScriptName);
}

/** Get version string */
export function getVersion(table: NameTable): string | null {
	return getNameById(table, NameId.Version);
}
