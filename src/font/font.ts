import type { GlyphId, TableRecord, Tag } from "../types.ts";
import { Tags, tagToString } from "../types.ts";
import { Reader } from "./binary/reader.ts";
import { type AvarTable, parseAvar } from "./tables/avar.ts";
import { type BaseTable, parseBase } from "./tables/base.ts";
import {
	type CbdtTable,
	type CblcTable,
	parseCbdt,
	parseCblc,
} from "./tables/cbdt.ts";
import { type CffTable, cffFont, parseCff } from "./tables/cff.ts";
import {
	executeCff2CharString,
	executeCffCharString,
} from "./tables/cff-charstring.ts";
import { type Cff2Table, parseCff2 } from "./tables/cff2.ts";
import { type CmapTable, getGlyphId, readCmap } from "./tables/cmap.ts";
import { type ColrTable, parseColr } from "./tables/colr.ts";
import { type CpalTable, parseCpal } from "./tables/cpal.ts";
import { type FeatTable, parseFeat } from "./tables/feat.ts";
import { type FvarTable, parseFvar } from "./tables/fvar.ts";
import { type GaspTable, parseGasp } from "./tables/gasp.ts";
import { type GdefTable, parseGdef } from "./tables/gdef.ts";
import {
	type Contour,
	type GlyfTable,
	type Glyph,
	getGlyphBounds,
	getGlyphContours,
	getGlyphContoursAndBounds,
	getGlyphContoursWithVariation,
	glyphPointCount,
	hasGlyphInstructions,
	parseGlyf,
	parseGlyph,
} from "./tables/glyf.ts";
import { type GposTable, parseGpos } from "./tables/gpos.ts";
import { type GsubTable, parseGsub } from "./tables/gsub.ts";
import { type GvarTable, parseGvar } from "./tables/gvar.ts";
import { type HeadTable, parseHead } from "./tables/head.ts";
import { type HheaTable, parseHhea } from "./tables/hhea.ts";
import {
	type CvtTable,
	type FpgmTable,
	type PrepTable,
	parseCvt,
	parseFpgm,
	parsePrep,
} from "./tables/hinting.ts";
import {
	checkedHmtxLength,
	getAdvanceWidth,
	getLeftSideBearing,
	type HmtxTable,
	parseHmtx,
} from "./tables/hmtx.ts";
import { type HvarTable, parseHvar } from "./tables/hvar.ts";
import { type JstfTable, parseJstf } from "./tables/jstf.ts";
import { type KernTable, parseKern } from "./tables/kern.ts";
import { type KerxTable, parseKerx } from "./tables/kerx.ts";
import { type LocaTable, parseLoca } from "./tables/loca.ts";
import { type MathTable, parseMath } from "./tables/math.ts";
import { type MaxpTable, parseMaxp } from "./tables/maxp.ts";
import { type MorxTable, parseMorx } from "./tables/morx.ts";
import { type MvarTable, parseMvar } from "./tables/mvar.ts";
import {
	getNameById,
	NameId,
	type NameTable,
	parseName,
} from "./tables/name.ts";
import { LEGACY_OS2_LENGTH, type Os2Table, parseOs2 } from "./tables/os2.ts";
import { type PostTable, parsePost } from "./tables/post.ts";
import { parseSbix, type SbixTable } from "./tables/sbix.ts";
import {
	type FontDirectory,
	isTrueType,
	parseFontDirectory,
} from "./tables/sfnt.ts";
import { parseStat, type StatTable } from "./tables/stat.ts";
import { parseSvg, type SvgTable } from "./tables/svg.ts";
import { parseTrak, type TrakTable } from "./tables/trak.ts";
import { parseVhea, type VheaTable } from "./tables/vhea.ts";
import { parseVmtx, type VmtxTable } from "./tables/vmtx.ts";
import { parseVorg, type VorgTable } from "./tables/vorg.ts";
import { parseVvar, type VvarTable } from "./tables/vvar.ts";
import {
	checkTtcIndex,
	isTtc,
	parseTtcHeader,
	TTCF_MAGIC,
	type TtcHeader,
} from "./ttc.ts";
import { woff2ToSfnt } from "./woff2.ts";

// WOFF/WOFF2 magic numbers
const WOFF_MAGIC = 0x774f4646; // 'wOFF'
const WOFF2_MAGIC = 0x774f4632; // 'wOF2'

/** Font loading options */
export interface FontLoadOptions {
	/** Tables to parse eagerly (default: lazy) */
	eagerTables?: Tag[];
	/** Face index in an uncompressed or WOFF2 collection (default: 0) */
	collectionIndex?: number;
}

export interface CollectionFaceName {
	index: number;
	fullName?: string;
	family?: string;
	subfamily?: string;
	postScriptName?: string;
}

export class FontCollection {
	private readonly buffer: ArrayBuffer;
	private readonly header: TtcHeader;
	private readonly loadFace: (index: number, options?: FontLoadOptions) => Font;
	private namesCache: CollectionFaceName[] | null = null;

	constructor(
		buffer: ArrayBuffer,
		header: TtcHeader,
		loadFace: (index: number, options?: FontLoadOptions) => Font,
	) {
		this.buffer = buffer;
		this.header = header;
		this.loadFace = loadFace;
	}

	get count(): number {
		return this.header.numFonts;
	}

	get(index: number, options?: FontLoadOptions): Font {
		return this.loadFace(index, options);
	}

	names(): CollectionFaceName[] {
		if (this.namesCache) return this.namesCache;

		const names: CollectionFaceName[] = [];
		const reader = new Reader(this.buffer);

		for (let i = 0; i < this.header.numFonts; i++) {
			const offset = this.header.offsets[i] ?? 0;
			const entry: CollectionFaceName = { index: i };

			if (offset >= 0 && offset < this.buffer.byteLength) {
				try {
					const directory = parseFontDirectory(new Reader(this.buffer, offset));
					const record = directory.tables.get(Tags.name);
					if (record) {
						const nameReader = reader.slice(record.offset, record.length);
						const table = parseName(nameReader);
						entry.fullName = getNameById(table, NameId.FullName) ?? undefined;
						entry.family = getNameById(table, NameId.FontFamily) ?? undefined;
						entry.subfamily =
							getNameById(table, NameId.FontSubfamily) ?? undefined;
						entry.postScriptName =
							getNameById(table, NameId.PostScriptName) ?? undefined;
					}
				} catch {
					// Ignore invalid subfont entries.
				}
			}

			names.push(entry);
		}

		this.namesCache = names;
		return names;
	}
}

// Shaping reads a single metrics snapshot per run. Keep this internal to the
// font and the shaper so callers still get the writable table through hmtx.
export const packedMetrics = Symbol("packedMetrics");

interface PackedMetrics {
	data: DataView;
	count: number;
}

export function packedWidth(
	data: DataView,
	last: number,
	glyph: GlyphId,
): number {
	// The final long metric supplies the width for all remaining glyphs.
	return data.getUint16(Math.min(glyph, last) * 4);
}

/** Bounds of decoded outlines, including active variation deltas. */
export function contourBounds(contours: Contour[] | null) {
	if (!contours || contours.length === 0) return null;

	let xMin = Infinity;
	let yMin = Infinity;
	let xMax = -Infinity;
	let yMax = -Infinity;

	for (let i = 0; i < contours.length; i++) {
		const contour = contours[i]!;
		for (let j = 0; j < contour.length; j++) {
			const point = contour[j]!;
			xMin = Math.min(xMin, point.x);
			yMin = Math.min(yMin, point.y);
			xMax = Math.max(xMax, point.x);
			yMax = Math.max(yMax, point.y);
		}
	}

	if (xMin === Infinity) return null;
	return { xMin, yMin, xMax, yMax };
}

/**
 * Represents a loaded font file.
 * Tables are parsed lazily on first access.
 */
export class Font {
	private readonly reader: Reader;
	private readonly directory: FontDirectory;

	// Lazy-loaded tables
	private _head: HeadTable | null = null;
	private _maxp: MaxpTable | null = null;
	private _hhea: HheaTable | null = null;
	// Keep metrics in their compact on-disk layout until the public table is requested.
	private _packedHmtx: PackedMetrics | null = null;
	private _hmtx: HmtxTable | null = null;
	private _cmap: CmapTable | null = null;
	private _gdef: GdefTable | null | undefined = undefined;
	private _gsub: GsubTable | null | undefined = undefined;
	private _gpos: GposTable | null | undefined = undefined;
	private _kern: KernTable | null | undefined = undefined;
	private _fvar: FvarTable | null | undefined = undefined;
	private _hvar: HvarTable | null | undefined = undefined;
	private _vhea: VheaTable | null | undefined = undefined;
	private _vmtx: VmtxTable | null | undefined = undefined;
	private _morx: MorxTable | null | undefined = undefined;
	private _gvar: GvarTable | null | undefined = undefined;
	private _avar: AvarTable | null | undefined = undefined;
	private _kerx: KerxTable | null | undefined = undefined;
	private _trak: TrakTable | null | undefined = undefined;
	private _cff: CffTable | null | undefined = undefined;
	private _cff2: Cff2Table | null | undefined = undefined;
	private _colr: ColrTable | null | undefined = undefined;
	private _cpal: CpalTable | null | undefined = undefined;
	private _vvar: VvarTable | null | undefined = undefined;
	private _mvar: MvarTable | null | undefined = undefined;
	private _os2: Os2Table | null | undefined = undefined;
	private _name: NameTable | null | undefined = undefined;
	private _post: PostTable | null | undefined = undefined;
	private _base: BaseTable | null | undefined = undefined;
	private _jstf: JstfTable | null | undefined = undefined;
	private _math: MathTable | null | undefined = undefined;
	private _loca: LocaTable | null | undefined = undefined;
	private _glyf: GlyfTable | null | undefined = undefined;
	private _hasGlyphInstructions?: boolean;
	private _svg: SvgTable | null | undefined = undefined;
	private _vorg: VorgTable | null | undefined = undefined;
	private _sbix: SbixTable | null | undefined = undefined;
	private _stat: StatTable | null | undefined = undefined;
	private _cbdt: CbdtTable | null | undefined = undefined;
	private _cblc: CblcTable | null | undefined = undefined;
	private _feat: FeatTable | null | undefined = undefined;
	private _fpgm: FpgmTable | null | undefined = undefined;
	private _prep: PrepTable | null | undefined = undefined;
	private _cvt: CvtTable | null | undefined = undefined;
	private _gasp: GaspTable | null | undefined = undefined;

	private constructor(
		reader: Reader,
		directory: FontDirectory,
		options?: FontLoadOptions,
	) {
		this.reader = reader;
		this.directory = directory;
		if (options?.eagerTables?.length) {
			// Tags keys match table getters after lowercasing, except for cvt.
			for (const [name, tag] of Object.entries(Tags)) {
				if (!options.eagerTables.includes(tag)) continue;
				const key = name === "cvt" ? "cvtTable" : name.toLowerCase();
				void this[key as keyof Font];
			}
		}
	}

	/** Load font from ArrayBuffer (sync - WOFF2 requires async loading) */
	static load(buffer: ArrayBuffer, options?: FontLoadOptions): Font {
		return Font.loadFromView(new DataView(buffer), options);
	}

	/** Load font from ArrayBuffer with WOFF2 support (async) */
	static async loadAsync(
		buffer: ArrayBuffer,
		options?: FontLoadOptions,
	): Promise<Font> {
		let view = new DataView(buffer);
		if (view.getUint32(0) === WOFF2_MAGIC) {
			view = new DataView(
				await woff2ToSfnt(buffer, options?.collectionIndex ?? 0),
			);
		}
		return Font.loadFromView(view, options);
	}

	/** Load font from URL (works in browser and Bun, supports WOFF2) */
	static async fromURL(url: string, options?: FontLoadOptions): Promise<Font> {
		const response = await fetch(url);
		if (!response.ok) {
			// Release the connection without delaying or masking the HTTP error.
			void response.body?.cancel().catch(() => undefined);
			throw new Error(
				`Failed to fetch font: ${response.status} ${response.statusText}`,
			);
		}
		const buffer = await response.arrayBuffer();
		return Font.loadAsync(buffer, options);
	}

	/** Load font from file path (Bun only, supports WOFF2) */
	static async fromFile(
		path: string,
		options?: FontLoadOptions,
	): Promise<Font> {
		const file = Bun.file(path);
		const buffer = await file.arrayBuffer();
		return Font.loadAsync(buffer, options);
	}

	/** Create a TTC collection helper if buffer is a TrueType Collection */
	static collection(buffer: ArrayBuffer): FontCollection | null {
		if (!isTtc(buffer)) return null;
		const header = parseTtcHeader(buffer);
		return new FontCollection(buffer, header, (index, options) =>
			Font.loadFromTtc(buffer, options, header, index),
		);
	}

	private static loadFromView(
		view: DataView<ArrayBuffer>,
		options?: FontLoadOptions,
	): Font {
		const signature = view.getUint32(0);
		if (signature === TTCF_MAGIC) return Font.loadFromTtc(view.buffer, options);
		if (signature === WOFF2_MAGIC)
			throw new Error(
				"WOFF2 requires async loading. Use Font.loadAsync() instead.",
			);
		if (signature === WOFF_MAGIC)
			throw new Error(
				"WOFF format is not supported. Please use TTF, OTF, or WOFF2.",
			);

		const reader = new Reader(view);
		return new Font(reader, parseFontDirectory(reader), options);
	}

	private static loadFromTtc(
		buffer: ArrayBuffer,
		options?: FontLoadOptions,
		header?: TtcHeader,
		indexOverride?: number,
	): Font {
		const ttcHeader = header ?? parseTtcHeader(buffer);
		const index = indexOverride ?? options?.collectionIndex ?? 0;
		checkTtcIndex(index, ttcHeader.numFonts);
		const offset = ttcHeader.offsets[index] ?? 0;
		if (!Number.isFinite(offset) || offset < 0 || offset >= buffer.byteLength) {
			throw new Error(`Invalid TTC font offset: ${offset}`);
		}
		const reader = new Reader(buffer);
		const directory = parseFontDirectory(new Reader(buffer, offset));
		return new Font(reader, directory, options);
	}

	// Table accessors

	/** Check if font has a specific table */
	hasTable(tag: Tag): boolean {
		return this.directory.tables.has(tag);
	}

	/** Get table record */
	getTableRecord(tag: Tag): TableRecord | undefined {
		return this.directory.tables.get(tag);
	}

	/** Get reader for a table */
	getTableReader(tag: Tag): Reader | null {
		const record = this.directory.tables.get(tag);
		if (!record) return null;
		const reader = this.reader.slice(record.offset, record.length);
		if (tag === Tags.CFF) cffFont.set(reader, this);
		return reader;
	}

	// Required tables (lazy-loaded)

	get head(): HeadTable {
		if (!this._head) {
			const reader = this.getTableReader(Tags.head);
			if (!reader) throw new Error("Missing required 'head' table");
			this._head = parseHead(reader);
		}
		return this._head;
	}

	get maxp(): MaxpTable {
		if (!this._maxp) {
			const reader = this.getTableReader(Tags.maxp);
			if (!reader) throw new Error("Missing required 'maxp' table");
			this._maxp = parseMaxp(reader);
		}
		return this._maxp;
	}

	get hhea(): HheaTable {
		if (!this._hhea) {
			const reader = this.getTableReader(Tags.hhea);
			if (!reader) throw new Error("Missing required 'hhea' table");
			this._hhea = parseHhea(reader);
		}
		return this._hhea;
	}

	get hmtx(): HmtxTable {
		if (!this._hmtx) {
			const packed = this._packedHmtx;
			const reader = packed
				? new Reader(packed.data)
				: this.getTableReader(Tags.hmtx);
			if (!reader) throw new Error("Missing required 'hmtx' table");
			const count = packed?.count ?? this.hhea.numberOfHMetrics;
			// Each glyph has a bearing, but only the first count glyphs have a width.
			const total = packed
				? packed.data.byteLength / 2 - count
				: this.numGlyphs;
			this._hmtx = parseHmtx(reader, count, total);
			this._packedHmtx = null;
		}
		return this._hmtx;
	}

	get cmap(): CmapTable {
		if (!this._cmap) {
			const reader = this.getTableReader(Tags.cmap);
			if (!reader) throw new Error("Missing required 'cmap' table");
			this._cmap = readCmap(reader);
		}
		return this._cmap;
	}

	get gdef(): GdefTable | null {
		if (this._gdef === undefined) {
			const reader = this.getTableReader(Tags.GDEF);
			this._gdef = reader ? parseGdef(reader) : null;
		}
		return this._gdef;
	}

	get gsub(): GsubTable | null {
		if (this._gsub === undefined) {
			const reader = this.getTableReader(Tags.GSUB);
			this._gsub = reader ? parseGsub(reader) : null;
		}
		return this._gsub;
	}

	get gpos(): GposTable | null {
		if (this._gpos === undefined) {
			const reader = this.getTableReader(Tags.GPOS);
			this._gpos = reader ? parseGpos(reader) : null;
		}
		return this._gpos;
	}

	get kern(): KernTable | null {
		if (this._kern === undefined) {
			const reader = this.getTableReader(Tags.kern);
			this._kern = reader ? parseKern(reader) : null;
		}
		return this._kern;
	}

	get fvar(): FvarTable | null {
		if (this._fvar === undefined) {
			const reader = this.getTableReader(Tags.fvar);
			this._fvar = reader ? parseFvar(reader) : null;
		}
		return this._fvar;
	}

	get hvar(): HvarTable | null {
		if (this._hvar === undefined) {
			const reader = this.getTableReader(Tags.HVAR);
			this._hvar = reader ? parseHvar(reader) : null;
		}
		return this._hvar;
	}

	get vhea(): VheaTable | null {
		if (this._vhea === undefined) {
			const reader = this.getTableReader(Tags.vhea);
			this._vhea = reader ? parseVhea(reader) : null;
		}
		return this._vhea;
	}

	get vmtx(): VmtxTable | null {
		if (this._vmtx === undefined) {
			const vhea = this.vhea;
			if (!vhea) {
				this._vmtx = null;
			} else {
				const reader = this.getTableReader(Tags.vmtx);
				this._vmtx = reader
					? parseVmtx(reader, vhea.numberOfVMetrics, this.numGlyphs)
					: null;
			}
		}
		return this._vmtx;
	}

	get morx(): MorxTable | null {
		if (this._morx === undefined) {
			const reader = this.getTableReader(Tags.morx);
			this._morx = reader ? parseMorx(reader) : null;
		}
		return this._morx;
	}

	get gvar(): GvarTable | null {
		if (this._gvar === undefined) {
			const reader = this.getTableReader(Tags.gvar);
			const pointCountCache: Array<number | undefined> = [];
			this._gvar = reader
				? parseGvar(reader, this.numGlyphs, (glyphId) => {
						const cached = pointCountCache[glyphId];
						if (cached !== undefined) return cached;
						if (!this.glyf || !this.loca) return 0;
						const glyph = parseGlyph(this.glyf, this.loca, glyphId);
						const pointCount = glyphPointCount(glyph);
						pointCountCache[glyphId] = pointCount;
						return pointCount;
					})
				: null;
		}
		return this._gvar;
	}

	get avar(): AvarTable | null {
		if (this._avar === undefined) {
			const fvar = this.fvar;
			if (!fvar?.axes.length) {
				this._avar = null;
			} else {
				const reader = this.getTableReader(Tags.avar);
				this._avar = reader ? parseAvar(reader, fvar.axes.length) : null;
			}
		}
		return this._avar;
	}

	get kerx(): KerxTable | null {
		if (this._kerx === undefined) {
			const reader = this.getTableReader(Tags.kerx);
			this._kerx = reader ? parseKerx(reader) : null;
		}
		return this._kerx;
	}

	get trak(): TrakTable | null {
		if (this._trak === undefined) {
			const reader = this.getTableReader(Tags.trak);
			this._trak = reader ? parseTrak(reader) : null;
		}
		return this._trak;
	}

	get cff(): CffTable | null {
		if (this._cff === undefined) {
			const reader = this.getTableReader(Tags.CFF);
			this._cff = reader ? parseCff(reader) : null;
		}
		return this._cff;
	}

	get cff2(): Cff2Table | null {
		if (this._cff2 === undefined) {
			const reader = this.getTableReader(Tags.CFF2);
			this._cff2 = reader ? parseCff2(reader) : null;
		}
		return this._cff2;
	}

	get colr(): ColrTable | null {
		if (this._colr === undefined) {
			const reader = this.getTableReader(Tags.COLR);
			this._colr = reader ? parseColr(reader) : null;
		}
		return this._colr;
	}

	get cpal(): CpalTable | null {
		if (this._cpal === undefined) {
			const reader = this.getTableReader(Tags.CPAL);
			this._cpal = reader ? parseCpal(reader) : null;
		}
		return this._cpal;
	}

	get vvar(): VvarTable | null {
		if (this._vvar === undefined) {
			const reader = this.getTableReader(Tags.VVAR);
			this._vvar = reader ? parseVvar(reader) : null;
		}
		return this._vvar;
	}

	get mvar(): MvarTable | null {
		if (this._mvar === undefined) {
			const reader = this.getTableReader(Tags.MVAR);
			this._mvar = reader ? parseMvar(reader) : null;
		}
		return this._mvar;
	}

	get os2(): Os2Table | null {
		if (this._os2 === undefined) {
			const reader = this.getTableReader(Tags.OS2);
			const os2 = reader ? parseOs2(reader) : null;
			if (
				os2?.version === 0 &&
				reader?.length === LEGACY_OS2_LENGTH &&
				this.hasTable(Tags.hhea)
			) {
				const { ascender, descender, lineGap } = this.hhea;
				os2.sTypoAscender = ascender;
				os2.sTypoDescender = descender;
				os2.sTypoLineGap = lineGap;
			}
			this._os2 = os2;
		}
		return this._os2;
	}

	get name(): NameTable | null {
		if (this._name === undefined) {
			const reader = this.getTableReader(Tags.name);
			this._name = reader ? parseName(reader) : null;
		}
		return this._name;
	}

	get post(): PostTable | null {
		if (this._post === undefined) {
			const reader = this.getTableReader(Tags.post);
			this._post = reader ? parsePost(reader) : null;
		}
		return this._post;
	}

	get base(): BaseTable | null {
		if (this._base === undefined) {
			const reader = this.getTableReader(Tags.BASE);
			this._base = reader ? parseBase(reader) : null;
		}
		return this._base;
	}

	get jstf(): JstfTable | null {
		if (this._jstf === undefined) {
			const reader = this.getTableReader(Tags.JSTF);
			this._jstf = reader ? parseJstf(reader) : null;
		}
		return this._jstf;
	}

	get math(): MathTable | null {
		if (this._math === undefined) {
			const reader = this.getTableReader(Tags.MATH);
			this._math = reader ? parseMath(reader) : null;
		}
		return this._math;
	}

	get loca(): LocaTable | null {
		if (this._loca === undefined) {
			const reader = this.getTableReader(Tags.loca);
			this._loca = reader
				? parseLoca(reader, this.numGlyphs, this.head.indexToLocFormat)
				: null;
		}
		return this._loca;
	}

	get glyf(): GlyfTable | null {
		if (this._glyf === undefined) {
			const reader = this.getTableReader(Tags.glyf);
			this._glyf = reader ? parseGlyf(reader) : null;
		}
		return this._glyf;
	}

	get svg(): SvgTable | null {
		if (this._svg === undefined) {
			const reader = this.getTableReader(Tags.SVG);
			this._svg = reader ? parseSvg(reader) : null;
		}
		return this._svg;
	}

	get vorg(): VorgTable | null {
		if (this._vorg === undefined) {
			const reader = this.getTableReader(Tags.VORG);
			this._vorg = reader ? parseVorg(reader) : null;
		}
		return this._vorg;
	}

	get sbix(): SbixTable | null {
		if (this._sbix === undefined) {
			const reader = this.getTableReader(Tags.sbix);
			this._sbix = reader ? parseSbix(reader, this.numGlyphs) : null;
		}
		return this._sbix;
	}

	get stat(): StatTable | null {
		if (this._stat === undefined) {
			const reader = this.getTableReader(Tags.STAT);
			this._stat = reader ? parseStat(reader) : null;
		}
		return this._stat;
	}

	get cblc(): CblcTable | null {
		if (this._cblc === undefined) {
			const reader = this.getTableReader(Tags.CBLC);
			this._cblc = reader ? parseCblc(reader) : null;
		}
		return this._cblc;
	}

	get cbdt(): CbdtTable | null {
		if (this._cbdt === undefined) {
			const reader = this.getTableReader(Tags.CBDT);
			this._cbdt = reader ? parseCbdt(reader) : null;
		}
		return this._cbdt;
	}

	get feat(): FeatTable | null {
		if (this._feat === undefined) {
			const reader = this.getTableReader(Tags.feat);
			this._feat = reader ? parseFeat(reader) : null;
		}
		return this._feat;
	}

	get fpgm(): FpgmTable | null {
		if (this._fpgm === undefined) {
			const reader = this.getTableReader(Tags.fpgm);
			this._fpgm = reader ? parseFpgm(reader) : null;
		}
		return this._fpgm;
	}

	get prep(): PrepTable | null {
		if (this._prep === undefined) {
			const reader = this.getTableReader(Tags.prep);
			this._prep = reader ? parsePrep(reader) : null;
		}
		return this._prep;
	}

	get cvtTable(): CvtTable | null {
		if (this._cvt === undefined) {
			const reader = this.getTableReader(Tags.cvt);
			this._cvt = reader ? parseCvt(reader) : null;
		}
		return this._cvt;
	}

	get gasp(): GaspTable | null {
		if (this._gasp === undefined) {
			const reader = this.getTableReader(Tags.gasp);
			this._gasp = reader ? parseGasp(reader) : null;
		}
		return this._gasp;
	}

	// Convenience properties

	/** Number of glyphs in the font */
	get numGlyphs(): number {
		return this.maxp.numGlyphs;
	}

	/** Units per em */
	get unitsPerEm(): number {
		return this.head.unitsPerEm;
	}

	/** Ascender (from hhea) */
	get ascender(): number {
		return this.hhea.ascender;
	}

	/** Descender (from hhea) */
	get descender(): number {
		return this.hhea.descender;
	}

	/** Line gap (from hhea) */
	get lineGap(): number {
		return this.hhea.lineGap;
	}

	/** Line height (ascender - descender + lineGap for TrueType, ascender - descender for CFF) */
	get height(): number {
		const baseHeight = this.ascender - this.descender;
		return this.isCFF && !this.outlineGlyf
			? baseHeight
			: baseHeight + this.lineGap;
	}

	/**
	 * Get scale factor for converting font units to pixels
	 * @param sizePx Target size in pixels
	 * @param mode Sizing mode: "em" (default) or "height"
	 * @returns Scale factor to multiply font units by
	 */
	scaleForSize(sizePx: number, mode?: "em" | "height"): number {
		if (mode === "height") {
			const h = this.height;
			if (!Number.isFinite(h) || h <= 0) return sizePx / this.unitsPerEm;
			return sizePx / h;
		}
		return sizePx / this.unitsPerEm;
	}

	/** Is this a TrueType font (vs CFF)? */
	get isTrueType(): boolean {
		return isTrueType(this.directory);
	}

	/** Is this a CFF font? */
	get isCFF(): boolean {
		return this.hasTable(Tags.CFF) || this.hasTable(Tags.CFF2);
	}

	/** Is this a variable font? */
	get isVariable(): boolean {
		return (this.fvar?.axes.length ?? 0) > 0;
	}

	/** True if the font contains `GSUB` or `GPOS`. */
	get hasOpenTypeLayout(): boolean {
		return this.hasTable(Tags.GSUB) || this.hasTable(Tags.GPOS);
	}

	/** True if the font contains `morx` or `kerx`. */
	get hasAATLayout(): boolean {
		return this.hasTable(Tags.morx) || this.hasTable(Tags.kerx);
	}

	/** Is this a color font? */
	get isColorFont(): boolean {
		return (
			this.hasTable(Tags.COLR) ||
			this.hasTable(Tags.SVG) ||
			this.hasTable(Tags.sbix) ||
			this.hasTable(Tags.CBDT)
		);
	}

	/** Does this font have TrueType hinting? */
	get hasHinting(): boolean {
		if (!this.isTrueType) return false;
		if (this.hasTable(Tags.fpgm) || this.hasTable(Tags.prep)) return true;
		// Both global programs are optional. A glyph can carry its own program.
		if (!this.hasTable(Tags.maxp)) return false;
		const maxp = this.maxp;
		if (!("maxSizeOfInstructions" in maxp) || !maxp.maxSizeOfInstructions)
			return false;
		// Some fonts retain a positive maximum after stripping every program.
		this._hasGlyphInstructions ??=
			!!this.glyf && !!this.loca && hasGlyphInstructions(this.glyf, this.loca);
		return this._hasGlyphInstructions;
	}

	// Glyph operations

	/** Get glyph ID for a Unicode codepoint */
	glyphId(codepoint: number): GlyphId {
		return getGlyphId(this.cmap, codepoint);
	}

	/** Get glyph ID for a character */
	glyphIdForChar(char: string): GlyphId {
		const codepoint = char.codePointAt(0);
		if (codepoint === undefined) return 0;
		return this.glyphId(codepoint);
	}

	/** Get advance width for a glyph */
	advanceWidth(glyphId: GlyphId): number {
		if (glyphId >= 0 && Number.isInteger(glyphId)) {
			const packed = this[packedMetrics];
			if (packed) return packedWidth(packed.data, packed.count - 1, glyphId);
		}
		return getAdvanceWidth(this.hmtx, glyphId);
	}

	/** Snapshot all bearings as well as widths, just as parseHmtx would. */
	get [packedMetrics](): PackedMetrics | null {
		if (this._hmtx) return null;
		if (this._packedHmtx) return this._packedHmtx;
		const reader = this.getTableReader(Tags.hmtx);
		if (!reader) return null;
		const count = this.hhea.numberOfHMetrics;
		if (!count) return null;
		const length = checkedHmtxLength(reader, count, this.numGlyphs);
		const bytes = reader.uint8Array(length);
		this._packedHmtx = { data: new DataView(bytes.buffer), count };
		return this._packedHmtx;
	}

	/** Get left side bearing for a glyph */
	leftSideBearing(glyphId: GlyphId): number {
		if (glyphId >= 0 && Number.isInteger(glyphId)) {
			const packed = this[packedMetrics];
			if (packed) {
				const { data, count } = packed;
				if (glyphId < count) return data.getInt16(glyphId * 4 + 2);
				const offset = 2 * (count + glyphId);
				return offset < data.byteLength ? data.getInt16(offset) : 0;
			}
		}
		return getLeftSideBearing(this.hmtx, glyphId);
	}

	/** List all table tags in the font */
	listTables(): string[] {
		return [...this.directory.tables.keys()].map(tagToString);
	}

	// Glyph outline operations

	// Some files carry both kinds of outlines. Prefer the sfnt version
	// without hiding either table from callers requesting the raw data.
	private get outlineGlyf(): GlyfTable | null {
		return this.isTrueType || !this.isCFF ? this.glyf : null;
	}

	/** Get raw TrueType glyph data for a simple, composite, or empty glyph. */
	getGlyph(glyphId: GlyphId): Glyph | null {
		if (!this.glyf || !this.loca) return null;
		return parseGlyph(this.glyf, this.loca, glyphId);
	}

	/** Get flattened contours for a glyph (resolves composites) */
	getGlyphContours(glyphId: GlyphId): Contour[] | null {
		const glyf = this.outlineGlyf;
		if (glyf && this.loca) {
			return getGlyphContours(glyf, this.loca, glyphId);
		}
		// Try CFF
		const cff = this.cff;
		if (cff) {
			return executeCffCharString(cff, glyphId);
		}
		// Try CFF2
		if (this.cff2) {
			return executeCff2CharString(this.cff2, glyphId, null);
		}
		return null;
	}

	/** Get the glyph bounds. For TrueType, use the bounds stored in the glyph record. */
	getGlyphBounds(
		glyphId: GlyphId,
	): { xMin: number; yMin: number; xMax: number; yMax: number } | null {
		const glyf = this.outlineGlyf;
		if (glyf && this.loca) {
			return getGlyphBounds(glyf, this.loca, glyphId);
		}
		// For CFF, compute bounds from contours
		return contourBounds(this.getGlyphContours(glyphId));
	}

	/**
	 * Get contours and bounds for a glyph in a single operation.
	 * For TrueType composites, the method computes the bounds from the flattened contours.
	 * An empty composite has null bounds.
	 */
	getGlyphContoursAndBounds(glyphId: GlyphId): {
		contours: Contour[];
		bounds: { xMin: number; yMin: number; xMax: number; yMax: number } | null;
	} | null {
		// TrueType - use optimized combined function
		const glyf = this.outlineGlyf;
		if (glyf && this.loca) {
			return getGlyphContoursAndBounds(glyf, this.loca, glyphId);
		}
		// CFF - get contours and compute bounds
		const contours = this.getGlyphContours(glyphId);
		return contours ? { contours, bounds: contourBounds(contours) } : null;
	}

	/** Get contours for a glyph with variation applied */
	getGlyphContoursWithVariation(
		glyphId: GlyphId,
		axisCoords: number[],
	): Contour[] | null {
		const glyf = this.outlineGlyf;
		if (glyf && this.loca) {
			return getGlyphContoursWithVariation(
				glyf,
				this.loca,
				this.gvar,
				glyphId,
				axisCoords,
			);
		}
		// Try CFF2 with variation
		if (this.cff2) {
			return executeCff2CharString(this.cff2, glyphId, axisCoords);
		}
		// CFF doesn't support variations
		return this.getGlyphContours(glyphId);
	}
}
