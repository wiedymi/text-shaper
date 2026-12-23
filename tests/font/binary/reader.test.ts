import { describe, expect, test } from "bun:test";
import { Reader, uint16At, uint32At } from "../../../src/font/binary/reader.ts";

function createBuffer(...bytes: number[]): ArrayBuffer {
	return new Uint8Array(bytes).buffer;
}

describe("Reader", () => {
	test("absolute reads honor nested view bounds and preserve position", () => {
		const view = new DataView(new ArrayBuffer(12), 1, 10);
		view.setUint32(2, 0x12345678);
		const reader = new Reader(view, 2, 4);
		reader.seek(1);
		expect(reader[uint32At](0)).toBe(0x12345678);
		expect(reader[uint16At](2)).toBe(0x5678);
		for (const offset of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
			expect(() => reader[uint16At](offset)).toThrow(RangeError);
			expect(() => reader[uint32At](offset)).toThrow(RangeError);
		}
		expect(() => reader[uint16At](3)).toThrow("need 2 bytes, have 1");
		expect(() => reader[uint32At](1)).toThrow("need 4 bytes, have 3");
		expect(() => reader[uint32At](0x100000000)).toThrow();
		expect(reader.offset).toBe(1);
	});

	test("absolute reads retain offsets beyond 16 bits", () => {
		const view = new DataView(new ArrayBuffer(0x10005));
		view.setUint32(0x10001, 0xfffe8001);
		const reader = new Reader(view);
		expect(reader[uint32At](0x10001)).toBe(0xfffe8001);
		expect(reader[uint16At](0x10003)).toBe(0x8001);
		expect(() => reader[uint16At](0x10004)).toThrow();
	});

	describe("constructor", () => {
		test("creates reader from ArrayBuffer", () => {
			const buffer = createBuffer(0x00, 0x01, 0x02, 0x03);
			const reader = new Reader(buffer);
			expect(reader.length).toBe(4);
			expect(reader.remaining).toBe(4);
			expect(reader.offset).toBe(0);
		});

		test("creates reader with offset", () => {
			const buffer = createBuffer(0x00, 0x01, 0x02, 0x03);
			const reader = new Reader(buffer, 2);
			expect(reader.length).toBe(2);
			expect(reader.offset).toBe(0);
		});

		test("creates reader with offset and length", () => {
			const buffer = createBuffer(0x00, 0x01, 0x02, 0x03, 0x04, 0x05);
			const reader = new Reader(buffer, 1, 3);
			expect(reader.length).toBe(3);
		});

		test("creates reader from DataView", () => {
			const buffer = createBuffer(0x00, 0x01, 0x02, 0x03);
			const dataView = new DataView(buffer);
			const reader = new Reader(dataView);
			expect(reader.length).toBe(4);
		});
	});

	describe("primitive reads (big-endian)", () => {
		test("uint8", () => {
			const reader = new Reader(createBuffer(0x00, 0x7f, 0x80, 0xff));
			expect(reader.uint8()).toBe(0);
			expect(reader.uint8()).toBe(127);
			expect(reader.uint8()).toBe(128);
			expect(reader.uint8()).toBe(255);
		});

		test("int8", () => {
			const reader = new Reader(createBuffer(0x00, 0x7f, 0x80, 0xff));
			expect(reader.int8()).toBe(0);
			expect(reader.int8()).toBe(127);
			expect(reader.int8()).toBe(-128);
			expect(reader.int8()).toBe(-1);
		});

		test("uint16 big-endian", () => {
			const reader = new Reader(createBuffer(0x00, 0x01, 0x12, 0x34, 0xff, 0xff));
			expect(reader.uint16()).toBe(1);
			expect(reader.uint16()).toBe(0x1234);
			expect(reader.uint16()).toBe(0xffff);
		});

		test("int16 big-endian", () => {
			const reader = new Reader(createBuffer(0x00, 0x01, 0x7f, 0xff, 0x80, 0x00, 0xff, 0xff));
			expect(reader.int16()).toBe(1);
			expect(reader.int16()).toBe(32767);
			expect(reader.int16()).toBe(-32768);
			expect(reader.int16()).toBe(-1);
		});

		test("uint32 big-endian", () => {
			const reader = new Reader(createBuffer(0x00, 0x00, 0x00, 0x01, 0x12, 0x34, 0x56, 0x78));
			expect(reader.uint32()).toBe(1);
			expect(reader.uint32()).toBe(0x12345678);
		});

		test("int32 big-endian", () => {
			const reader = new Reader(createBuffer(
				0x00, 0x00, 0x00, 0x01,
				0x7f, 0xff, 0xff, 0xff,
				0x80, 0x00, 0x00, 0x00,
				0xff, 0xff, 0xff, 0xff
			));
			expect(reader.int32()).toBe(1);
			expect(reader.int32()).toBe(2147483647);
			expect(reader.int32()).toBe(-2147483648);
			expect(reader.int32()).toBe(-1);
		});
	});

	describe("OpenType-specific types", () => {
		test("fixed (16.16)", () => {
			const reader = new Reader(createBuffer(
				0x00, 0x01, 0x00, 0x00, // 1.0
				0x00, 0x01, 0x80, 0x00, // 1.5
				0xff, 0xff, 0x00, 0x00  // -1.0
			));
			expect(reader.fixed()).toBeCloseTo(1.0);
			expect(reader.fixed()).toBeCloseTo(1.5);
			expect(reader.fixed()).toBeCloseTo(-1.0);
		});

		test("f2dot14 (2.14)", () => {
			const reader = new Reader(createBuffer(
				0x40, 0x00, // 1.0
				0x60, 0x00, // 1.5
				0xc0, 0x00  // -1.0
			));
			expect(reader.f2dot14()).toBeCloseTo(1.0);
			expect(reader.f2dot14()).toBeCloseTo(1.5);
			expect(reader.f2dot14()).toBeCloseTo(-1.0);
		});

		test("uint24", () => {
			const reader = new Reader(createBuffer(0x12, 0x34, 0x56, 0xff, 0xff, 0xff));
			expect(reader.uint24()).toBe(0x123456);
			expect(reader.uint24()).toBe(0xffffff);
		});

		test("tag", () => {
			const reader = new Reader(createBuffer(0x68, 0x65, 0x61, 0x64)); // 'head'
			expect(reader.tag()).toBe(0x68656164);
		});

		test("tagString", () => {
			const reader = new Reader(createBuffer(0x68, 0x65, 0x61, 0x64)); // 'head'
			expect(reader.tagString()).toBe("head");
		});

		test("offset16", () => {
			const reader = new Reader(createBuffer(0x00, 0x10));
			expect(reader.offset16()).toBe(16);
		});

		test("offset32", () => {
			const reader = new Reader(createBuffer(0x00, 0x00, 0x01, 0x00));
			expect(reader.offset32()).toBe(256);
		});

		test("longDateTime", () => {
			const reader = new Reader(createBuffer(
				0x00, 0x00, 0x00, 0x00,
				0x00, 0x00, 0x00, 0x01
			));
			expect(reader.longDateTime()).toBe(1n);
		});

		test("fword", () => {
			const reader = new Reader(createBuffer(0xff, 0xf6)); // -10
			expect(reader.fword()).toBe(-10);
		});

		test("ufword", () => {
			const reader = new Reader(createBuffer(0x00, 0x64)); // 100
			expect(reader.ufword()).toBe(100);
		});
	});

	describe("array reads", () => {
		test("uint8Array", () => {
			const reader = new Reader(createBuffer(0x01, 0x02, 0x03, 0x04));
			const arr = reader.uint8Array(4);
			expect(arr).toEqual(new Uint8Array([1, 2, 3, 4]));
		});

		test("uint16Array", () => {
			const reader = new Reader(createBuffer(0x00, 0x01, 0x00, 0x02, 0x00, 0x03));
			const arr = reader.uint16Array(3);
			expect(arr).toEqual(new Uint16Array([1, 2, 3]));
		});

		test("int16Array", () => {
			const reader = new Reader(createBuffer(0xff, 0xff, 0x00, 0x01, 0x80, 0x00));
			const arr = reader.int16Array(3);
			expect(arr).toEqual(new Int16Array([-1, 1, -32768]));
		});

		test("uint32Array", () => {
			const reader = new Reader(createBuffer(
				0x00, 0x00, 0x00, 0x01,
				0x00, 0x00, 0x00, 0x02
			));
			const arr = reader.uint32Array(2);
			expect(arr).toEqual(new Uint32Array([1, 2]));
		});

		test("array with custom reader", () => {
			const reader = new Reader(createBuffer(0x00, 0x01, 0x00, 0x02, 0x00, 0x03));
			const arr = reader.array(3, (r) => r.uint16());
			expect(arr).toEqual([1, 2, 3]);
		});
	});

	describe("string reads", () => {
		test("ascii", () => {
			const reader = new Reader(createBuffer(0x68, 0x65, 0x6c, 0x6c, 0x6f)); // 'hello'
			expect(reader.ascii(5)).toBe("hello");
		});

		test("utf16be", () => {
			// 'AB' in UTF-16BE
			const reader = new Reader(createBuffer(0x00, 0x41, 0x00, 0x42));
			expect(reader.utf16be(4)).toBe("AB");
		});

		test("utf16be with non-ASCII", () => {
			// '日本' in UTF-16BE
			const reader = new Reader(createBuffer(0x65, 0xe5, 0x67, 0x2c));
			expect(reader.utf16be(4)).toBe("日本");
		});
	});

	describe("position management", () => {
		test("seek", () => {
			const reader = new Reader(createBuffer(0x01, 0x02, 0x03, 0x04));
			reader.seek(2);
			expect(reader.offset).toBe(2);
			expect(reader.uint8()).toBe(3);
		});

		test("skip", () => {
			const reader = new Reader(createBuffer(0x01, 0x02, 0x03, 0x04));
			reader.skip(2);
			expect(reader.offset).toBe(2);
			expect(reader.uint8()).toBe(3);
		});

		test("remaining updates correctly", () => {
			const reader = new Reader(createBuffer(0x01, 0x02, 0x03, 0x04));
			expect(reader.remaining).toBe(4);
			reader.uint8();
			expect(reader.remaining).toBe(3);
			reader.uint16();
			expect(reader.remaining).toBe(1);
		});
	});

	describe("slicing", () => {
		test("slice creates sub-reader", () => {
			const reader = new Reader(createBuffer(0x00, 0x01, 0x02, 0x03, 0x04, 0x05));
			const sub = reader.slice(2, 3);
			expect(sub.length).toBe(3);
			expect(sub.uint8()).toBe(2);
			expect(sub.uint8()).toBe(3);
			expect(sub.uint8()).toBe(4);
		});

		test("sliceFrom creates sub-reader from offset", () => {
			const reader = new Reader(createBuffer(0x00, 0x01, 0x02, 0x03, 0x04, 0x05));
			const sub = reader.sliceFrom(3);
			expect(sub.length).toBe(3);
			expect(sub.uint8()).toBe(3);
		});

		test("slice is zero-copy", () => {
			const buffer = createBuffer(0x00, 0x01, 0x02, 0x03);
			const reader1 = new Reader(buffer);
			const reader2 = reader1.slice(0, 4);
			// Both readers should read the same data
			expect(reader1.uint8()).toBe(0);
			expect(reader2.uint8()).toBe(0);
		});
	});

	describe("peek and readAt", () => {
		test("peek reads without advancing", () => {
			const reader = new Reader(createBuffer(0x01, 0x02, 0x03));
			const value = reader.peek(() => reader.uint8());
			expect(value).toBe(1);
			expect(reader.offset).toBe(0);
			expect(reader.uint8()).toBe(1); // Can read again
		});

		test("readAt reads at specific offset", () => {
			const reader = new Reader(createBuffer(0x01, 0x02, 0x03, 0x04));
			reader.uint8(); // Advance position
			const value = reader.readAt(2, (r) => r.uint16());
			expect(value).toBe(0x0304);
			expect(reader.offset).toBe(1); // Position unchanged
		});
	});

	describe("boundary checks", () => {
		test("hasRemaining", () => {
			const reader = new Reader(createBuffer(0x01, 0x02));
			expect(reader.hasRemaining(2)).toBe(true);
			expect(reader.hasRemaining(3)).toBe(false);
			reader.uint8();
			expect(reader.hasRemaining(1)).toBe(true);
			expect(reader.hasRemaining(2)).toBe(false);
		});

		test("ensureRemaining throws when insufficient", () => {
			const reader = new Reader(createBuffer(0x01, 0x02));
			expect(() => reader.ensureRemaining(2)).not.toThrow();
			expect(() => reader.ensureRemaining(3)).toThrow();
		});
	});

	describe("bytes", () => {
		test("returns Uint8Array view", () => {
			const reader = new Reader(createBuffer(0x01, 0x02, 0x03, 0x04));
			const bytes = reader.bytes(3);
			expect(bytes).toEqual(new Uint8Array([1, 2, 3]));
			expect(reader.offset).toBe(3);
		});
	});
});

test("slice offsets are relative to a nonzero DataView, including raw bytes", () => {
	const bytes = new Uint8Array([0xaa, 0xbb, 0xcc, 0, 2, 0, 3, 0xdd, 0xee]);
	const reader = new Reader(new DataView(bytes.buffer, 2, 5), 1);
	expect(reader.uint16()).toBe(2);
	const nested = reader.sliceFrom(1).slice(1, 2);
	expect(nested.uint16()).toBe(3);
	expect([...reader.bytes(2)]).toEqual([0, 3]);
	expect(reader.remaining).toBe(0);
});

test("raw bytes cannot cross the end of a font table", () => {
	const reader = new Reader(createBuffer(1, 2, 3, 4), 1, 2);
	expect(() => reader.bytes(3)).toThrow();
	expect(reader.offset).toBe(0);
});

test("numeric arrays check their entire span before consuming a table", () => {
	for (const method of [
		"uint8Array",
		"uint16Array",
		"int16Array",
		"uint32Array",
	] as const) {
		const reader = new Reader(createBuffer(0, 1, 2, 3, 4, 5, 6, 7), 1, 3);
		const count =
			method === "uint8Array" ? 4 : method === "uint32Array" ? 1 : 2;
		expect(() => reader[method](count)).toThrow();
		expect(reader.offset).toBe(0);
	}
});

test("invalid counts leave unaligned reads intact", () => {
	const reader = new Reader(createBuffer(0, 0x80, 0, 0x7f, 0xff), 1);
	for (const count of [-1, 0.5, NaN, Infinity]) {
		expect(() => reader.uint16Array(count)).toThrow();
		expect(reader.offset).toBe(0);
	}
	expect(reader.int16Array(2)).toEqual(new Int16Array([-32768, 32767]));
	expect(reader.remaining).toBe(0);
});

test("scalar reads stop at the end of a nested table without advancing", () => {
	const bytes = createBuffer(0, 1, 2, 3, 4, 5, 6, 7);
	for (const [method, width] of [
		["uint8", 1],
		["int8", 1],
		["uint16", 2],
		["int16", 2],
		["uint24", 3],
		["uint32", 4],
		["int32", 4],
	] as const) {
		const reader = new Reader(new DataView(bytes, 1)).slice(1, width - 1);
		expect(() => reader[method]()).toThrow();
		expect(reader.offset).toBe(0);
	}
});

test("nested slices cannot escape the parent and failed probes restore position", () => {
	const reader = new Reader(createBuffer(1, 2, 3, 4, 5, 6), 1, 3);
	expect(() => reader.slice(1, 3).uint24()).toThrow();
	expect(() => reader.sliceFrom(-1).uint8()).toThrow();
	expect(() =>
		reader.peek(() => {
			reader.uint16();
			return reader.uint16();
		}),
	).toThrow();
	expect(reader.offset).toBe(0);
	expect(() => reader.readAt(2, (r) => r.uint16())).toThrow();
	expect(reader.offset).toBe(0);
	expect(() => reader.readAt(-1, (r) => r.uint16Array(1))).toThrow();
	expect(reader.offset).toBe(0);
});

test("signed and unsigned arrays agree with big-endian reads at odd offsets", () => {
	const bytes = createBuffer(
		7,
		0xff,
		0xff,
		0xff,
		0xff,
		0x80,
		0,
		0,
		0,
		0x7f,
		0xff,
		0xff,
		0xff,
	);
	const reader = new Reader(new DataView(bytes, 1));
	expect([...reader.uint32Array(3)]).toEqual([
		0xffffffff, 0x80000000, 0x7fffffff,
	]);
	reader.seek(0);
	expect(reader.int32()).toBe(-1);
	expect(reader.int32()).toBe(-2147483648);
	expect(reader.uint32()).toBe(2147483647);
	reader.seek(0);
	expect([...reader.int16Array(6)]).toEqual([-1, -1, -32768, 0, 32767, -1]);
});

test("list reads check bounds and preserve all unsigned values", () => {
	const r = new Reader(createBuffer(7, 0, 1, 0x80, 0, 0xff, 0xff), 1, 6);
	expect(() => r.uint16List(4)).toThrow();
	expect(r.uint16List(3)).toEqual([1, 32768, 65535]);
	expect(r.remaining).toBe(0);
});

test("word arrays preserve signed bits, tails and slice boundaries", () => {
	const bytes = new Uint8Array(2 * 129 + 5);
	const data = new DataView(bytes.buffer, 1);
	for (let i = 0; i < 129; i++) {
		data.setUint16(2 + 2 * i, [0, 0xffff, 0x8000, 0x7fff, 0x1234, 0xfedc, 1, 0x8888][i % 8]!);
	}
	for (const count of [0, 1, 2, 7, 8, 9, 15, 16, 31, 63, 64, 65, 127, 128, 129]) {
		for (const signed of [true, false]) {
			const reader = new Reader(data, 2, count * 2);
			const read = (n: number) => signed ? reader.int16Array(n) : reader.uint16Array(n);
			expect(() => read(count + 1)).toThrow();
			expect(reader.offset).toBe(0);
			const values = read(count);
			expect(values).toBeInstanceOf(signed ? Int16Array : Uint16Array);
			expect([...values]).toEqual(Array.from({ length: count }, (_, i) =>
				signed ? data.getInt16(2 + i * 2) : data.getUint16(2 + i * 2),
			));
			expect(reader.remaining).toBe(0);
		}
	}
});

test("explicit table lengths stay fixed when a font buffer grows", () => {
	const bytes = new ArrayBuffer(4, { maxByteLength: 12 });
	const view = new DataView(bytes, 1);
	const root = new Reader(view);
	const table = root.slice(1, 2);
	const tail = table.sliceFrom(1);
	const empty = new Reader(bytes, 4, 0);
	bytes.resize(12);
	new Uint8Array(bytes)[4] = 99;
	expect(root.length).toBe(11);
	expect(table.length).toBe(2);
	expect(tail.length).toBe(1);
	expect(() => empty.uint8()).toThrow();
	expect(() => table.uint24()).toThrow();
	expect(() => table.slice(1, 2)).toThrow();
	expect(() => tail.uint16Array(1)).toThrow();
	expect(() => tail.bytes(2)).toThrow();
	expect(tail.offset).toBe(0);
	expect(root.readAt(3, (r) => r.uint8())).toBe(99);
});

test("a truncated table can be read again after its buffer regrows", () => {
	const bytes = new ArrayBuffer(8, { maxByteLength: 12 });
	const table = new Reader(bytes, 2, 4);
	const nested = table.sliceFrom(1);
	bytes.resize(5);
	expect(() => nested.uint8()).toThrow();
	expect(nested.offset).toBe(0);
	bytes.resize(10);
	expect(nested.length).toBe(3);
	expect(nested.uint24()).toBe(0);
	expect(() => nested.uint8()).toThrow();
});

test("byte snapshots copy only the requested range of a nested view", () => {
	const bytes = new Uint8Array([9, 8, 7, 6, 5, 4, 3]);
	const reader = new Reader(new DataView(bytes.buffer, 1, 5)).slice(1, 3);
	reader.skip(1);
	const copy = reader.uint8Array(2);
	expect(copy.buffer.byteLength).toBe(2);
	expect(reader.remaining).toBe(0);
	bytes[3] = 10;
	expect([...copy]).toEqual([6, 5]);
	copy[1] = 11;
	expect(bytes[4]).toBe(5);
});
