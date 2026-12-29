import { expect, test } from "bun:test";
import { maxBitmaps } from "../../src/raster/bitmap-utils.ts";
import { createBitmap } from "../../src/raster/types.ts";

test.each([ArrayBuffer, SharedArrayBuffer])(
	"shifted bitmap operations read the original pixels through cloned %p handles",
	(Storage) => {
		const storage = new Storage(6);
		const bytes = new Uint8Array(storage);
		bytes.set([219, 200, 180, 120, 30, 107]);
		const dst = { ...createBitmap(4, 1), buffer: bytes.subarray(1, 5) };
		const cloned = structuredClone(storage);
		const src = { ...dst, buffer: new Uint8Array(cloned, 1, 4) };
		expect(cloned).not.toBe(storage);

		maxBitmaps(dst, src, 1, 0);

		expect(bytes).toEqual(Uint8Array.of(219, 200, 200, 180, 120, 107));
	},
);
