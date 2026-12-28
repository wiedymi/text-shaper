import { type Reader, uint16At, uint32At } from "../../font/binary/reader.ts";
import type { Tag, uint16 } from "../../types.ts";
import type { SequenceLookupRecord } from "./chaining.ts";
import { type Coverage, parseCoverageAt } from "./coverage.ts";
import {
	type FeatureVariations,
	parseFeature,
	parseFeatureVariations,
} from "./feature-variations.ts";

export { parseFeature };

/** Language system record */
export interface LangSysRecord {
	langSysTag: Tag;
	langSys: LangSys;
}

/** Language system table */
export interface LangSys {
	/** Required feature index (0xFFFF if none) */
	requiredFeatureIndex: uint16;
	/** Feature indices */
	featureIndices: uint16[];
}

/** Script record */
export interface ScriptRecord {
	scriptTag: Tag;
	script: Script;
}

/** Script table */
export interface Script {
	/** Default language system (may be null) */
	defaultLangSys: LangSys | null;
	/** Language system records */
	langSysRecords: LangSysRecord[];
}

/** Script list table */
export interface ScriptList {
	scripts: ScriptRecord[];
}

/** Feature record */
export interface FeatureRecord {
	featureTag: Tag;
	feature: Feature;
}

/** Feature table */
export interface Feature {
	/** Feature parameters offset (usually 0) */
	featureParamsOffset: uint16;
	/** Lookup indices */
	lookupListIndices: uint16[];
}

/** Feature list table */
export interface FeatureList {
	features: FeatureRecord[];
}

/** Lookup table header */
export interface LookupHeader {
	lookupType: uint16;
	lookupFlag: uint16;
	subtableOffsets: uint16[];
	/** Mark filtering set (if UseMarkFilteringSet flag is set) */
	markFilteringSet?: uint16;
}

/** Lookup flags */
export const LookupFlag = {
	RightToLeft: 0x0001,
	IgnoreBaseGlyphs: 0x0002,
	IgnoreLigatures: 0x0004,
	IgnoreMarks: 0x0008,
	UseMarkFilteringSet: 0x0010,
	// Bits 5-7 reserved
	MarkAttachmentTypeMask: 0xff00,
} as const;

/** Extract mark attachment type from lookup flag */
export function getMarkAttachmentType(lookupFlag: uint16): number {
	return (lookupFlag & LookupFlag.MarkAttachmentTypeMask) >> 8;
}

// Script and feature directories both contain six-byte tag/offset
// pairs. Decode just the records selected by the plan until a caller
// requests the entire editable array.
const pending = Symbol("pending");

class RecordIndex<T> {
	constructor(
		readonly records: T[],
		public reader: Reader | null,
		readonly parse: (reader: Reader) => T,
	) {}

	read(reader: Reader, index: number): T {
		const cached = this.records[index];
		if (cached) return cached;
		reader.seek(2 + index * 6);
		const record = this.parse(reader);
		this.records[index] = record;
		return record;
	}

	all(): T[] {
		const reader = this.reader;
		if (reader) {
			for (let i = 0; i < this.records.length; i++) this.read(reader, i);
			this.reader = null;
		}
		return this.records;
	}
}

function indexedList<K extends string, T>(
	key: K,
	parse: (reader: Reader) => T,
) {
	// A frozen list can still finish decoding without replacing its accessor.
	const descriptor = {
		configurable: true,
		enumerable: true,
		get(this: { [pending]: RecordIndex<T> }) {
			return this[pending].all();
		},
		set(this: { [pending]: RecordIndex<T> }, records: T[]) {
			this[pending] = new RecordIndex(records, null, parse);
		},
	};
	return {
		parse(reader: Reader) {
			const count = reader.uint16();
			reader.ensureRemaining(count * 6);
			const index = new RecordIndex<T>(new Array(count), reader, parse);
			return Object.defineProperty({ [pending]: index }, key, descriptor) as {
				[pending]: RecordIndex<T>;
			} & Record<K, T[]>;
		},
		encoded(list: object) {
			const index = (list as { [pending]?: RecordIndex<T> })[pending];
			if (!index?.reader) return;
			// Only use the encoded directory when the public field still resolves
			// to its lazy getter. A local override may hide an inherited getter.
			for (
				let owner: object | null = list;
				owner;
				owner = Object.getPrototypeOf(owner)
			) {
				const field = Object.getOwnPropertyDescriptor(owner, key);
				if (field) return field.get === descriptor.get ? index : undefined;
			}
		},
	};
}

const layoutScripts = indexedList("scripts", (reader) => {
	const scriptTag = reader.tag();
	return { scriptTag, script: parseScript(reader, reader.offset16()) };
});

const layoutFeatures = indexedList("features", (reader) => {
	const featureTag = reader.tag();
	reader.seek(reader.offset16());
	return { featureTag, feature: parseFeature(reader) };
});

/** Parse ScriptList */
export function parseScriptList(reader: Reader): ScriptList {
	const start = reader.offset;
	const scriptCount = reader.uint16();
	reader.ensureRemaining(scriptCount * 6);
	// Keep the list cursor on the next tag. All nested reads use one
	// bounded cursor with offsets relative to the start of this list.
	const records = reader.sliceFrom(start);
	const scripts: ScriptRecord[] = new Array(scriptCount);
	for (let i = 0; i < scriptCount; i++) {
		const scriptTag = reader.tag();
		const script = parseScript(records, reader.offset16());
		scripts[i] = { scriptTag, script };
	}
	return { scripts };
}

function parseScript(reader: Reader, base: number): Script {
	reader.seek(base);
	const header = reader.uint32();
	const defaultLangSysOffset = header >>> 16,
		count = header & 0xffff;
	reader.ensureRemaining(count * 6);
	const defaultLangSys = defaultLangSysOffset
		? parseLangSys(reader, base + defaultLangSysOffset)
		: null;
	const langSysRecords: LangSysRecord[] = new Array(count);
	for (let i = 0; i < count; i++) {
		// Language offsets are relative to this script, not the list.
		reader.seek(base + 4 + i * 6);
		const langSysTag = reader.tag();
		const langSys = parseLangSys(reader, base + reader.offset16());
		langSysRecords[i] = { langSysTag, langSys };
	}
	return { defaultLangSys, langSysRecords };
}

function parseLangSys(reader: Reader, offset: number): LangSys {
	// The first word is reserved for lookup order.
	reader.seek(offset + 2);
	const requiredFeatureIndex = reader.uint16();
	const featureIndexCount = reader.uint16();
	const featureIndices = reader.uint16List(featureIndexCount);

	return {
		requiredFeatureIndex,
		featureIndices,
	};
}

/** Parse FeatureList */
export function parseFeatureList(reader: Reader): FeatureList {
	const start = reader.offset;
	const featureCount = reader.uint16();
	reader.ensureRemaining(featureCount * 6);
	const records = reader.sliceFrom(start);
	const features: FeatureRecord[] = new Array(featureCount);
	for (let i = 0; i < featureCount; i++) {
		const featureTag = reader.tag();
		records.seek(reader.offset16());
		const feature = parseFeature(records);
		features[i] = { featureTag, feature };
	}
	return { features };
}

/** Parse lookup headers (does not parse subtables) */
export function parseLookupHeaders(reader: Reader): LookupHeader[] {
	const start = reader.offset;
	const lookupCount = reader.uint16();
	const lookupOffsets = reader.uint16Array(lookupCount);

	const headers: LookupHeader[] = [];
	for (let i = 0; i < lookupOffsets.length; i++) {
		const offset = lookupOffsets[i]!;
		const lookupReader = reader.sliceFrom(start + offset);
		headers.push(parseLookupHeader(lookupReader));
	}

	return headers;
}

export function parseLookupHeader(reader: Reader): LookupHeader {
	reader.ensureRemaining(6);
	const header = reader.uint32();
	const lookupType = header >>> 16,
		lookupFlag = header & 0xffff;
	const subtableCount = reader.uint16();
	const subtableOffsets =
		subtableCount === 1
			? [reader.offset16()]
			: reader.uint16List(subtableCount);

	let markFilteringSet: uint16 | undefined;
	if (lookupFlag & LookupFlag.UseMarkFilteringSet) {
		reader.ensureRemaining(2);
		markFilteringSet = reader.uint16();
	}

	return {
		lookupType,
		lookupFlag,
		subtableOffsets,
		markFilteringSet,
	};
}

/**
 * Find script in script list by tag
 * @param scriptList - The script list to search
 * @param scriptTag - The script tag to find (e.g., 'latn', 'arab')
 * @returns The script table if found, null otherwise
 */
export function findScript(
	scriptList: ScriptList,
	scriptTag: Tag,
): Script | null {
	return preferredScript(scriptList, scriptTag);
}

// Search once in file order. The first record wins within a priority,
// even if the directory contains duplicate or unsorted tags.
export function preferredScript(
	scriptList: ScriptList,
	primary: Tag,
	alternate?: Tag,
	fallback?: Tag,
	last?: Tag,
): Script | null {
	const index = layoutScripts.encoded(scriptList);
	const reader = index?.reader;
	const records = reader ? index.records : scriptList.scripts;
	let alternateIndex = -1,
		fallbackIndex = -1,
		lastIndex = -1;
	for (let i = 0; i < records.length; i++) {
		const tag = reader ? reader[uint32At](2 + i * 6) : records[i]!.scriptTag;
		if (tag === primary) {
			return (reader ? index.read(reader, i) : records[i]!).script;
		}
		if (tag === alternate && alternateIndex < 0) alternateIndex = i;
		else if (tag === fallback && fallbackIndex < 0) fallbackIndex = i;
		else if (tag === last && lastIndex < 0) lastIndex = i;
	}
	const best =
		alternateIndex >= 0
			? alternateIndex
			: fallbackIndex >= 0
				? fallbackIndex
				: lastIndex;
	if (best < 0) return null;
	return (reader ? index.read(reader, best) : records[best]!).script;
}

/**
 * Find language system in script by tag
 * @param script - The script table to search
 * @param langSysTag - The language system tag to find (e.g., 'ENG', 'ARA'), or null for default
 * @returns The language system table if found, or the default language system if langSysTag is null or not found
 */
export function findLangSys(
	script: Script,
	langSysTag: Tag | null,
): LangSys | null {
	if (langSysTag === null) {
		return script.defaultLangSys;
	}

	for (let i = 0; i < script.langSysRecords.length; i++) {
		const record = script.langSysRecords[i]!;
		if (record.langSysTag === langSysTag) {
			return record.langSys;
		}
	}

	return script.defaultLangSys;
}

// Search the tag directory without decoding unrelated lookup lists.
export function findFeatureIndex(list: FeatureList, tag: Tag): number {
	const index = layoutFeatures.encoded(list);
	const reader = index?.reader;
	const records = reader ? index.records : list.features;
	for (let i = 0; i < records.length; i++) {
		const featureTag = records[i]?.featureTag ?? reader?.[uint32At](2 + i * 6);
		if (featureTag === tag) return i;
	}
	return -1;
}

/** Check a language system's feature tags without decoding lookup lists. */
export function hasFeatureTag(
	list: FeatureList,
	indices: readonly number[],
	tag: Tag,
): boolean {
	const index = layoutFeatures.encoded(list);
	const reader = index?.reader;
	const records = reader ? index.records : list.features;
	for (const i of indices) {
		if (i < 0 || i >= records.length || !Number.isInteger(i)) continue;
		const featureTag = records[i]?.featureTag ?? reader?.[uint32At](2 + i * 6);
		if (featureTag === tag) return true;
	}
	return false;
}

/**
 * Get feature by index from feature list
 * @param featureList - The feature list to retrieve from
 * @param index - The zero-based feature index
 * @returns The feature record at the specified index, or null if index is out of bounds
 */
export function getFeature(
	featureList: FeatureList,
	index: number,
): FeatureRecord | null {
	return selectedFeature(featureList, index);
}

// A language system can reference many disabled features. Validate their
// lookup lists without copying the indices until a plan or caller needs them.
export function selectedFeature(
	featureList: FeatureList,
	index: number,
	enabled?: ReadonlySet<Tag>,
): FeatureRecord | null {
	const directory = layoutFeatures.encoded(featureList);
	if (directory?.reader) {
		if (
			index < 0 ||
			index >= directory.records.length ||
			!Number.isInteger(index)
		)
			return null;
		if (!enabled) return directory.read(directory.reader, index);
		const existing = directory.records[index];
		if (existing) return enabled.has(existing.featureTag) ? existing : null;
		const at = 2 + 6 * index;
		const reader = directory.reader;
		const featureTag = reader[uint32At](at);
		const offset = reader[uint16At](at + 4);
		reader.seek(offset);
		if (!enabled.has(featureTag)) {
			const count = reader.uint32() & 0xffff;
			reader.ensureRemaining(count * 2);
			return null;
		}
		const record = { featureTag, feature: parseFeature(reader) };
		directory.records[index] = record;
		return record;
	}
	const item = featureList.features[index];
	return item && (!enabled || enabled.has(item.featureTag)) ? item : null;
}

// OpenType feature and context records refer to the original lookup indices.
// The public array omits unsupported lookups, so keep the file indices separate.
const lookupList = Symbol("lookupList");

interface LookupList<T> {
	length: number;
	get(index: number): T | null | undefined;
}

interface IndexedLookupList<T> extends LookupList<T> {
	visible?: T[];
	readVisible: () => T[];
}

// Match a writable data property's assignment through an inherited setter.
export function defineInheritedLayoutValue(
	receiver: object,
	key: string,
	value: unknown,
): void {
	const own = Object.getOwnPropertyDescriptor(receiver, key);
	if (own && !own.writable) throw new TypeError(`Cannot replace ${key}`);
	Object.defineProperty(
		receiver,
		key,
		own
			? { value }
			: { value, writable: true, configurable: true, enumerable: true },
	);
}

export function layoutLookups<T>(table: {
	lookups: T[];
	[lookupList]?: IndexedLookupList<T>;
}): LookupList<T> {
	// Copies and derived tables can replace the public array. For a cold
	// index, find which property a read would use without decoding the list.
	const index = table[lookupList];
	if (index?.visible) {
		if (index.visible === table.lookups) return index;
	} else if (index) {
		for (
			let owner: object | null = table;
			owner;
			owner = Object.getPrototypeOf(owner)
		) {
			const field = Object.getOwnPropertyDescriptor(owner, "lookups");
			if (!field) continue;
			if (field.get === index.readVisible) return index;
			break;
		}
	}
	return {
		length: table.lookups.length,
		get: (index) => table.lookups[index],
	};
}

// A numeric slot is a validated offset. Decoded lookups replace their own
// offsets, including null for unsupported lookup types.
class LookupIndex<T extends object> {
	visible?: T[];
	readonly readVisible = () => this.all();

	constructor(
		private slots: (number | T | null)[],
		private readonly list: Reader,
		private readonly parse: (reader: Reader) => T | null,
	) {}

	get length() {
		return this.slots.length;
	}

	get(index: number) {
		const slot = this.slots[index];
		// After filtering, numeric slots refer to the live public array.
		if (this.visible && this.visible !== this.slots)
			return typeof slot === "number" ? this.visible[slot] : slot;
		if (typeof slot !== "number") return slot;
		const lookup = this.parse(this.list.sliceFrom(slot));
		this.slots[index] = lookup;
		return lookup;
	}

	all(): T[] {
		if (this.visible) return this.visible;
		// Share the decoded array unless a missing lookup would shift file
		// indices. At the first gap all preceding slots are decoded objects.
		let filtered: T[] | undefined;
		for (let i = 0; i < this.slots.length; i++) {
			const lookup = this.get(i);
			if (!lookup) filtered ??= this.slots.slice(0, i) as T[];
			else filtered?.push(lookup);
		}
		if (filtered) {
			let visibleIndex = 0;
			for (let i = 0; i < this.slots.length; i++) {
				if (this.slots[i] !== null) this.slots[i] = visibleIndex++;
			}
		}
		this.visible = filtered ?? (this.slots as T[]);
		return this.visible;
	}

	replace(values: T[]) {
		this.slots = values;
		this.visible = values;
	}
}

export function parseLayoutTable<T extends object>(
	reader: Reader,
	parse: (reader: Reader) => T | null,
) {
	const start = reader.offset;
	const major = reader.uint16();
	const minor = reader.uint16();
	const scriptOffset = reader.offset16();
	const featureOffset = reader.offset16();
	const lookupOffset = reader.offset16();
	const variationOffset = major === 1 && minor >= 1 ? reader.offset32() : 0;

	// Some fonts omit empty lists. Offset zero points at the version field,
	// which must never become a record count.
	const scriptList: ScriptList = scriptOffset
		? layoutScripts.parse(reader.sliceFrom(start + scriptOffset))
		: { scripts: [] };
	const featureList: FeatureList = featureOffset
		? layoutFeatures.parse(reader.sliceFrom(start + featureOffset))
		: { features: [] };
	const list = reader.sliceFrom(start + lookupOffset);
	const offsets = lookupOffset ? list.uint16List(list.uint16()) : [];
	for (let i = 0; i < offsets.length; i++) {
		const offset = offsets[i]!;
		// Every lookup has a type, flags and subtable count.
		if (offset + 6 > list.length)
			throw new RangeError("Truncated lookup header");
	}
	const indexed = new LookupIndex(offsets, list, parse);
	const table = {
		version: { major, minor },
		scriptList,
		featureList,
		// Keep lazy writes inside the index, even when the table is frozen.
		[lookupList]: indexed,
	};
	Object.defineProperty(table, "lookups", {
		configurable: true,
		enumerable: true,
		get: indexed.readVisible,
		set(this: object, values: T[]) {
			if (Object.isFrozen(table) || Object.isFrozen(this))
				throw new TypeError("Frozen layout table");
			if (this !== table) defineInheritedLayoutValue(this, "lookups", values);
			else indexed.replace(values);
		},
	});
	if (variationOffset >= 14 && start + variationOffset + 8 <= reader.length) {
		// A frozen table must still be readable. Cache even invalid optional
		// data without redefining the property on first access.
		let value: FeatureVariations | null | undefined;
		Object.defineProperty(table, "featureVariations", {
			enumerable: true,
			configurable: true,
			get() {
				if (value === undefined) {
					try {
						value = parseFeatureVariations(
							reader.sliceFrom(start + variationOffset),
						);
					} catch {
						value = null;
					}
				}
				return value ?? undefined;
			},
			set(replacement: FeatureVariations | undefined) {
				if (Object.isFrozen(table) || Object.isFrozen(this))
					throw new TypeError("Frozen layout table");
				if (this !== table)
					defineInheritedLayoutValue(this, "featureVariations", replacement);
				else value = replacement ?? null;
			},
		});
	}
	return table as typeof table & { lookups: T[] };
}

// Coverage offsets are relative to the subtable. Cache by position within
// this lookup so different subtables with equal local offsets stay distinct.
function readCoverages(
	reader: Reader,
	start: number,
	shared: Map<number, Coverage>,
	count = reader.uint16(),
): Coverage[] {
	reader.ensureRemaining(count * 2);
	const values = new Array<Coverage>(count);
	for (let i = 0; i < count; i++) {
		const offset = reader.offset16();
		const key = start + offset;
		let coverage = shared.get(key);
		if (!coverage) {
			coverage = parseCoverageAt(reader, offset);
			shared.set(key, coverage);
		}
		values[i] = coverage;
	}
	return values;
}

// Context format 3 inserts the lookup count between the glyph count
// and the offsets. Chaining rules prefix each list with its own count.
export function parseContextFormat3(
	reader: Reader,
	start: number,
	shared: Map<number, Coverage>,
) {
	const glyphCount = reader.uint16();
	const lookupCount = reader.uint16();
	return {
		format: 3 as const,
		coverages: readCoverages(reader, start, shared, glyphCount),
		lookupRecords: parseLookupRecords(reader, lookupCount),
	};
}

export function parseChainingFormat3(
	reader: Reader,
	start: number,
	shared = new Map<number, Coverage>(),
) {
	return {
		format: 3 as const,
		backtrackCoverages: readCoverages(reader, start, shared),
		inputCoverages: readCoverages(reader, start, shared),
		lookaheadCoverages: readCoverages(reader, start, shared),
		lookupRecords: parseLookupRecords(reader, reader.uint16()),
	};
}

export function parseLookupRecords(reader: Reader, count: number) {
	reader.ensureRemaining(count * 4);
	const records: SequenceLookupRecord[] = new Array(count);
	for (let i = 0; i < count; i++) {
		const entry = reader.uint32();
		records[i] = {
			sequenceIndex: entry >>> 16,
			lookupListIndex: entry & 0xffff,
		};
	}
	return records;
}
