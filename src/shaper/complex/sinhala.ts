import type { UnicodeBuffer } from "../../buffer/unicode-buffer.ts";
import { BufferFlags, ClusterLevel } from "../../types.ts";

// Sinhala entries in Microsoft's IndicShapingInvalidCluster.txt.
function isInvalidPair(base: number, sign: number): boolean {
	switch (base) {
		case 0x0d85:
			return sign >= 0x0dcf && sign <= 0x0dd1;
		case 0x0d8b:
		case 0x0d8f:
		case 0x0d94:
			return sign === 0x0ddf;
		case 0x0d8d:
			return sign === 0x0dd8;
		case 0x0d91:
			return (
				sign === 0x0dca ||
				sign === 0x0dd9 ||
				sign === 0x0dda ||
				(sign >= 0x0ddc && sign <= 0x0dde)
			);
		default:
			return false;
	}
}

/** Expand only invalid runs, before glyph mapping, without changing the input. */
export function preprocessSinhala(buffer: UnicodeBuffer) {
	if (buffer.flags & BufferFlags.DoNotInsertDottedCircle) return buffer;

	const { codepoints, clusters } = buffer;
	let result: Pick<UnicodeBuffer, "codepoints" | "clusters"> | undefined;
	for (let i = 1; i < codepoints.length; i++) {
		const sign = codepoints[i]!;
		let cluster = clusters[i]!;
		if (isInvalidPair(codepoints[i - 1]!, sign)) {
			result ??= {
				codepoints: codepoints.slice(0, i),
				clusters: clusters.slice(0, i),
			};
			if (buffer.clusterLevel === ClusterLevel.MonotoneGraphemes) {
				cluster = clusters[i - 1]!;
			}
			result.codepoints.push(0x25cc);
			result.clusters.push(cluster);
		}
		if (result) {
			result.codepoints.push(sign);
			result.clusters.push(cluster);
		}
	}
	return result ?? buffer;
}
