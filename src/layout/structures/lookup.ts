import type { Reader } from "../../font/binary/reader.ts";
import { type LookupHeader, parseLookupHeader } from "./layout-common.ts";
import { addCoverageRange, SetDigest } from "./set-digest.ts";

// Extension offsets are relative to each wrapper. Convert them once so
// direct and extended lookups can use the same subtable parsers.
export function readLookup(
	reader: Reader,
	extension: number,
): LookupHeader | null {
	const header = parseLookupHeader(reader);
	if (header.lookupType !== extension) return header;
	const offsets = header.subtableOffsets;
	let size = 0;
	for (let i = 0; i < offsets.length; i++) {
		const offset = offsets[i]!;
		const wrapper = reader.sliceFrom(offset);
		wrapper.ensureRemaining(2);
		if (wrapper.uint16() !== 1) continue;
		wrapper.ensureRemaining(6);
		const type = wrapper.uint16();
		if (type === extension || (size && type !== header.lookupType)) return null;
		header.lookupType = type;
		offsets[size++] = offset + wrapper.uint32();
	}
	offsets.length = size;
	return size ? header : null;
}

export enum SubtableFormats {
	One,
	OneOrTwo,
	Context,
	Chaining,
}

// For contextual format 3 the first input follows a count and either
// a lookup count or the backtrack coverage offsets. Backtrack and
// lookahead glyphs must not decide whether this lookup can start here.
function firstCoverage(
	reader: Reader,
	offset: number,
	kind: SubtableFormats,
): number | null {
	reader.seek(offset);
	reader.ensureRemaining(2);
	const format = reader.uint16();
	if (
		format === 3 &&
		(kind === SubtableFormats.Context || kind === SubtableFormats.Chaining)
	) {
		if (kind === SubtableFormats.Chaining) {
			reader.ensureRemaining(2);
			reader.skip(2 * reader.uint16());
		}
		reader.ensureRemaining(2);
		if (!reader.uint16()) return null;
		if (kind === SubtableFormats.Context) reader.skip(2);
	} else if (format !== 1 && (format !== 2 || kind === SubtableFormats.One))
		return null;
	reader.ensureRemaining(2);
	return offset + reader.offset16();
}

function addCoverage(reader: Reader, offset: number, digest: SetDigest): void {
	reader.seek(offset);
	reader.ensureRemaining(4);
	const word = reader.uint32();
	const format = word >>> 16,
		count = word & 0xffff;
	if (format === 1) {
		reader.ensureRemaining(count * 2);
		for (let i = 0; i < count; i++) digest.add(reader.uint16());
	} else if (format === 2) {
		reader.ensureRemaining(count * 6);
		// Valid ranges are ordered and disjoint. Bound work on overlapping
		// records to one glyph space and let the full coverage decide.
		let previous = -1;
		for (let i = 0; i < count; i++) {
			const ends = reader.uint32(),
				first = ends >>> 16,
				last = ends & 0xffff;
			reader.uint16(); // Start coverage index is irrelevant to membership.
			if (first <= previous || last < first) {
				digest.addRange(0, 0xffff);
				return;
			}
			previous = last;
			digest[addCoverageRange](first, last);
		}
	} else throw new Error(`Unknown Coverage format: ${format}`);
}

// Before the first match, the run must contain at least one possible
// final input. A rule with a single input or a different format makes
// this test inapplicable to the whole lookup.
export const lastInput = Symbol("lastInput");

function finalCoverage(reader: Reader, offset: number): number | null {
	reader.seek(offset);
	reader.ensureRemaining(4);
	if (reader.uint16() !== 3) return null;
	const count = reader.uint16();
	if (count < 2) return null;
	// Skip lookupCount and all but the last coverage offset.
	reader.skip(count * 2);
	reader.ensureRemaining(2);
	return offset + reader.offset16();
}

function inputDigest(
	reader: Reader,
	offsets: number[],
	kind: SubtableFormats,
	last = false,
) {
	const findCoverage = last ? finalCoverage : firstCoverage;
	// A single subtable needs no tracking of shared coverage addresses.
	if (offsets.length === 1) {
		const coverage = findCoverage(reader, offsets[0]!, kind);
		if (coverage === null) return;
		const digest = new SetDigest();
		addCoverage(reader, coverage, digest);
		return digest;
	}
	let digest: SetDigest | undefined;
	let seen: Set<number> | undefined;
	let previous = -1;
	for (let i = 0; i < offsets.length; i++) {
		const coverage = findCoverage(reader, offsets[i]!, kind);
		if (coverage === null) {
			if (last) return;
			continue;
		}
		// Keep one lookup-relative address inline. Only store older addresses
		// when a later rule could refer to them again.
		if (previous === coverage || seen?.has(coverage)) continue;
		if (previous >= 0 && i + 1 < offsets.length) {
			seen ??= new Set();
			seen.add(previous);
		}
		previous = coverage;
		digest ??= new SetDigest();
		addCoverage(reader, coverage, digest);
	}
	return digest;
}

// Share the accessor across lookups. Assigning the array discards
// the parser and its reader, including when callers replace it directly.
const lazy = Symbol("subtables");
type Slots<S> = {
	digest: SetDigest;
	[lastInput]?: SetDigest;
	[lazy]:
		| S[]
		| {
				reader: Reader | null;
				parse: (reader: Reader, offsets: number[]) => S[];
				offsets: number[] | null;
				value: S[] | null;
		  };
};
const descriptor = {
	configurable: true,
	enumerable: true,
	get<S>(this: Slots<S>) {
		const current = this[lazy];
		if (Array.isArray(current)) return current;
		if (current.value) return current.value;
		const tables = current.parse(current.reader!, current.offsets!);
		// Publish only after a successful parse so failed reads can retry.
		// A frozen lookup cannot replace its slot, but can release the reader.
		if (Object.isFrozen(this)) {
			current.reader = null;
			current.offsets = null;
			current.value = tables;
		} else this[lazy] = tables;
		return tables;
	},
	set<S>(this: Slots<S>, value: S[]) {
		// A replacement can cover entirely different glyphs. Let the new
		// subtables decide matches without reading the discarded rules.
		this.digest = new SetDigest();
		this.digest.addRange(0, 0xffff);
		this[lastInput] = undefined;
		this[lazy] = value;
	},
};

// Build the input filters without expanding the rules. Parse remaining
// records on first use and keep the normal mutable subtable array.
export function createLookup<T extends number, S>(
	reader: Reader,
	header: LookupHeader,
	type: T,
	parse: (reader: Reader, offsets: number[]) => S[],
	kind = SubtableFormats.One,
) {
	const offsets = header.subtableOffsets;
	const digest = inputDigest(reader, offsets, kind) ?? new SetDigest();
	// Initialize the fixed fields before the symbol keys. This keeps
	// record creation fast while sharing the subtable accessor.
	const lookup = {
		type,
		flag: header.lookupFlag,
		markFilteringSet: header.markFilteringSet,
		digest,
	};
	const slots = lookup as typeof lookup & Slots<S>;
	slots[lastInput] =
		kind === SubtableFormats.Context
			? inputDigest(reader, offsets, kind, true)
			: undefined;
	slots[lazy] = { reader, offsets, parse, value: null };
	return Object.defineProperty(
		lookup,
		"subtables",
		descriptor,
	) as typeof lookup & { subtables: S[] };
}
