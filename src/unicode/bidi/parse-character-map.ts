/**
 * Parses a string that holds encoded codepoint mappings, e.g. for bracket pairs or
 * mirroring characters. Returns an object holding the `map`, and optionally a `reverseMap`.
 */
export function parseCharacterMap(
	encodedString: string,
	includeReverse: boolean,
): { map: Map<string, string>; reverseMap: Map<string, string> | null } {
	const map = new Map<string, string>();
	const reverseMap = includeReverse ? new Map<string, string>() : null;
	forEachCharacterPair(encodedString, (from, to) => {
		const a = String.fromCodePoint(from);
		const b = String.fromCodePoint(to);
		map.set(a, b);
		reverseMap?.set(b, a);
	});
	return { map, reverseMap };
}

/** Decode the delta-encoded pairs without requiring a string map. */
export function forEachCharacterPair(
	encodedString: string,
	emit: (from: number, to: number) => void,
): void {
	const radix = 36;
	let lastCode = 0;
	let prevPair = "";

	function visit(entry: string): void {
		if (entry.indexOf("+") !== -1) {
			for (let i = +entry; i--; ) {
				visit(prevPair);
			}
		} else {
			prevPair = entry;
			const parts = entry.split(">");
			const aStr = parts[0] ?? "";
			const bStr = parts[1] ?? "";
			lastCode += parseInt(aStr, radix);
			const from = lastCode;
			lastCode += parseInt(bStr, radix);
			emit(from, lastCode);
		}
	}
	encodedString.split(",").forEach(visit);
}
