import { expect, spyOn, test } from "bun:test";
import { Font } from "../../src/index.ts";

test("Font.fromURL cancels the unused HTTP error body and keeps the status", async () => {
	let canceled = 0;
	const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(
		new Response(
			new ReadableStream({
				cancel() {
					canceled++;
					throw new Error("body cleanup failed");
				},
			}),
			{ status: 404, statusText: "Not Found" },
		),
	);
	try {
		await expect(Font.fromURL("https://example.test/font.ttf")).rejects.toThrow(
			"Failed to fetch font: 404 Not Found",
		);
		expect(canceled).toBe(1);
	} finally {
		fetch.mockRestore();
	}
});
