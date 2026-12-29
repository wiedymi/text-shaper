import type {
	F2Dot14,
	Fixed,
	int16,
	int32,
	Offset16,
	Offset32,
	Tag,
	uint8,
	uint16,
	uint32,
} from "../../types.ts";

export function truncated(bytes: number, remaining: number): never {
	throw new Error(
		`Unexpected end of data: need ${bytes} bytes, have ${remaining}`,
	);
}

export const uint16At = Symbol("uint16At");
export const uint32At = Symbol("uint32At");
export const tableView = Symbol("tableView");

/**
 * Zero-copy binary reader for OpenType font data.
 * All multi-byte values are big-endian per OpenType spec.
 */
export class Reader {
	private readonly data: DataView;
	private readonly start: number;
	private pos: number;

	constructor(buffer: ArrayBuffer | DataView, offset = 0, length?: number) {
		// Keep positions relative to the supplied view, including odd offsets.
		const view = ArrayBuffer.isView(buffer) ? buffer : new DataView(buffer);
		if (!Number.isInteger(offset) || offset < 0 || offset > view.byteLength)
			throw new RangeError("Invalid reader offset");
		if (length === undefined) this.data = view;
		else {
			const end = offset + length;
			if (!Number.isInteger(length) || length < 0 || end > view.byteLength)
				throw new RangeError("Invalid font table length");
			// Even when the table ends at the current end of the buffer, a
			// length-tracking view could later grow beyond the declared table.
			this.data = new DataView(view.buffer, view.byteOffset, end);
		}
		this.start = offset;
		this.pos = offset;
	}

	/** Current read position relative to start */
	get offset(): number {
		return this.pos - this.start;
	}

	/** Bytes remaining to read */
	get remaining(): number {
		return this.data.byteLength - this.pos;
	}

	/** Total length of this reader's view */
	get length(): number {
		return this.data.byteLength - this.start;
	}

	// Random access from this table's origin, independent of the read cursor.
	[tableView](): DataView {
		return new DataView(
			this.data.buffer,
			this.data.byteOffset + this.start,
			this.length,
		);
	}

	// Lookup filters probe scattered table offsets. Keep probes within this
	// reader's bounds without disturbing the sequential read position.
	private absolute(offset: number, width: number): number {
		// Most offsets fit one unsigned word. Extension offsets can be
		// larger after adding the start of the wrapper.
		if (
			offset !== offset >>> 0 &&
			(!Number.isSafeInteger(offset) || offset < 0)
		)
			throw new RangeError("Invalid reader offset");
		const start = this.start + offset;
		if (start + width > this.data.byteLength)
			truncated(width, this.data.byteLength - start);
		return start;
	}

	[uint16At](offset: number) {
		return this.data.getUint16(this.absolute(offset, 2));
	}

	[uint32At](offset: number) {
		return this.data.getUint32(this.absolute(offset, 4));
	}

	/** Seek to absolute offset (relative to this reader's start) */
	seek(offset: number): void {
		if (!Number.isSafeInteger(offset) || offset < 0)
			throw new RangeError("Invalid reader offset");
		this.pos = this.start + offset;
	}

	/** Skip bytes */
	skip(bytes: number): void {
		this.seek(this.offset + bytes);
	}

	/** Create a sub-reader (zero-copy slice) */
	slice(offset: number, length: number): Reader {
		if (offset < 0) throw new RangeError("Slice outside font table");
		return new Reader(this.data, this.start + offset, length);
	}

	/** Create a sub-reader from a table-relative offset. */
	sliceFrom(offset: number): Reader {
		if (offset < 0) throw new RangeError("Slice outside font table");
		return new Reader(this.data, this.start + offset);
	}

	/** Peek at a value without advancing position */
	peek<T>(fn: () => T): T {
		const savedPos = this.pos;
		try {
			return fn();
		} finally {
			this.pos = savedPos;
		}
	}

	// Primitive readers (big-endian)

	// Check the whole value before advancing, including on failed probes.
	private take(width: number): number {
		const start = this.pos;
		if (start + width > this.data.byteLength)
			throw new RangeError("Read outside font table");
		this.pos = start + width;
		return start;
	}

	uint8(): uint8 {
		return this.data.getUint8(this.take(1));
	}

	int8(): number {
		return this.data.getInt8(this.take(1));
	}

	uint16(): uint16 {
		return this.data.getUint16(this.take(2));
	}

	int16(): int16 {
		return this.data.getInt16(this.take(2));
	}

	uint32(): uint32 {
		return this.data.getUint32(this.take(4));
	}

	int32(): int32 {
		return this.data.getInt32(this.take(4));
	}

	// OpenType-specific types

	/** 16.16 fixed-point number */
	fixed(): Fixed {
		return this.int32() / 65536;
	}

	/** 2.14 fixed-point number */
	f2dot14(): F2Dot14 {
		return this.int16() / 16384;
	}

	/** Signed 16-bit integer in font design units */
	fword(): int16 {
		return this.int16();
	}

	/** Unsigned 16-bit integer in font design units */
	ufword(): uint16 {
		return this.uint16();
	}

	/** 64-bit signed integer (seconds since 1904-01-01) */
	longDateTime(): bigint {
		return this.data.getBigInt64(this.take(8));
	}

	/** 4-byte ASCII tag as packed uint32 */
	tag(): Tag {
		return this.uint32();
	}

	/** 4-byte ASCII tag as string */
	tagString(): string {
		const t = this.uint32();
		return String.fromCharCode(
			(t >> 24) & 0xff,
			(t >> 16) & 0xff,
			(t >> 8) & 0xff,
			t & 0xff,
		);
	}

	/** 16-bit offset */
	offset16(): Offset16 {
		return this.uint16();
	}

	/** 32-bit offset */
	offset32(): Offset32 {
		return this.uint32();
	}

	/** 24-bit unsigned integer */
	uint24(): number {
		const start = this.take(3);
		return (this.data.getUint16(start) << 8) | this.data.getUint8(start + 2);
	}

	// Array readers

	private checkArrayCount(count: number, width: number): void {
		if (!Number.isSafeInteger(count) || count < 0)
			throw new RangeError("Invalid array count");
		if (count * width > this.data.byteLength - this.pos)
			truncated(count * width, this.remaining);
	}

	uint8Array(count: number): Uint8Array {
		return new Uint8Array(this.bytes(count));
	}

	// OpenType feature and lookup indices use writable number arrays.
	uint16List(count: number): number[] {
		this.checkArrayCount(count, 2);
		const values = new Array<number>(count);
		const data = this.data,
			start = this.pos;
		for (let i = 0; i < count; i++) values[i] = data.getUint16(start + 2 * i);
		this.pos += count * 2;
		return values;
	}

	uint16Array(count: number): Uint16Array {
		this.checkArrayCount(count, 2);
		const result = new Uint16Array(count);
		const data = this.data,
			start = this.pos;
		// Read big-endian pairs, including at unaligned offsets. The typed
		// array truncates each pair to its low word on the second write.
		let i = 0;
		for (; i + 7 < count; i += 8) {
			const pos = start + 2 * i;
			const a = data.getUint32(pos);
			result[i] = a >>> 16;
			result[i + 1] = a;
			const b = data.getUint32(pos + 4);
			result[i + 2] = b >>> 16;
			result[i + 3] = b;
			const c = data.getUint32(pos + 8);
			result[i + 4] = c >>> 16;
			result[i + 5] = c;
			const d = data.getUint32(pos + 12);
			result[i + 6] = d >>> 16;
			result[i + 7] = d;
		}
		for (; i < count; i++) result[i] = data.getUint16(start + 2 * i);
		this.pos += count * 2;
		return result;
	}

	int16Array(count: number): Int16Array {
		this.checkArrayCount(count, 2);
		const result = new Int16Array(count);
		const data = this.data,
			start = this.pos;
		// Keep the signed and unsigned loops separate so each writes one
		// typed array type. The low 16 bits keep their two's complement sign.
		let i = 0;
		for (; i + 7 < count; i += 8) {
			const pos = start + 2 * i;
			const a = data.getUint32(pos);
			result[i] = a >>> 16;
			result[i + 1] = a;
			const b = data.getUint32(pos + 4);
			result[i + 2] = b >>> 16;
			result[i + 3] = b;
			const c = data.getUint32(pos + 8);
			result[i + 4] = c >>> 16;
			result[i + 5] = c;
			const d = data.getUint32(pos + 12);
			result[i + 6] = d >>> 16;
			result[i + 7] = d;
		}
		for (; i < count; i++) result[i] = data.getInt16(start + 2 * i);
		this.pos += count * 2;
		return result;
	}

	uint32Array(count: number): Uint32Array {
		this.checkArrayCount(count, 4);
		const result = new Uint32Array(count);
		const data = this.data,
			start = this.pos;
		for (let i = 0; i < count; i++) result[i] = data.getUint32(start + i * 4);
		this.pos += count * 4;
		return result;
	}

	/** Read array using custom reader function */
	array<T>(count: number, readFn: (reader: Reader) => T): T[] {
		const result: T[] = new Array(count);
		for (let i = 0; i < count; i++) {
			result[i] = readFn(this);
		}
		return result;
	}

	// String readers

	private checkStringLength(length: number): void {
		if (!Number.isSafeInteger(length) || length < 0 || length > this.remaining)
			throw new RangeError("Invalid string length");
	}

	/** Read ASCII string of given length */
	ascii(length: number): string {
		this.checkStringLength(length);
		let result = "";
		for (let i = 0; i < length; i++) {
			result += String.fromCharCode(this.uint8());
		}
		return result;
	}

	/** Read UTF-16BE string (used in 'name' table) */
	utf16be(length: number): string {
		this.checkStringLength(length);
		if (length & 1) throw new RangeError("Incomplete UTF-16 code unit");
		let result = "";
		const chars: number[] = [];
		const charCount = length / 2;
		for (let i = 0; i < charCount; i++) {
			chars.push(this.uint16());
			// Bound the argument count without changing UTF-16 code units.
			if (chars.length === 8192) {
				result += String.fromCharCode(...chars);
				chars.length = 0;
			}
		}
		return result + String.fromCharCode(...chars);
	}

	// Utility methods

	/** Check if there are enough bytes remaining */
	hasRemaining(bytes: number): boolean {
		return this.remaining >= bytes;
	}

	/** Throw if not enough bytes remaining */
	ensureRemaining(bytes: number): void {
		if (this.remaining < bytes) truncated(bytes, this.remaining);
	}

	/** Get raw bytes as Uint8Array (zero-copy view) */
	bytes(length: number): Uint8Array {
		this.checkArrayCount(length, 1);
		const result = new Uint8Array(
			this.data.buffer,
			this.data.byteOffset + this.pos,
			length,
		);
		this.pos += length;
		return result;
	}

	/** Read value at specific offset without moving position */
	readAt<T>(offset: number, fn: (reader: Reader) => T): T {
		const savedPos = this.pos;
		this.seek(offset);
		try {
			return fn(this);
		} finally {
			this.pos = savedPos;
		}
	}
}
