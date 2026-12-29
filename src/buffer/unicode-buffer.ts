import {
	BufferFlags,
	ClusterLevel,
	Direction,
	type GlyphInfo,
} from "../types.ts";

function nextCluster(clusters: number[]): number {
	return clusters.length ? clusters[clusters.length - 1]! + 1 : 0;
}

/**
 * Input buffer for text to be shaped.
 * Holds Unicode codepoints with associated properties.
 */
export class UnicodeBuffer {
	private _direction: Direction = Direction.LTR;
	private _script: string = "Zyyy"; // Common/Unknown
	private _language: string | null = null;
	private _clusterLevel: ClusterLevel = ClusterLevel.MonotoneGraphemes;
	private _flags: BufferFlags = BufferFlags.Default;

	/** Codepoints to shape */
	readonly codepoints: number[] = [];
	/** Cluster indices (maps each codepoint to its cluster) */
	readonly clusters: number[] = [];

	/** Pre-context (text before the buffer for contextual shaping) */
	preContext: number[] = [];
	/** Post-context (text after the buffer for contextual shaping) */
	postContext: number[] = [];

	/** Add a string to the buffer */
	addStr(text: string, startCluster = nextCluster(this.clusters)): this {
		const len = text.length;
		if (len === 0) return this;

		const start = this.codepoints.length;
		const codepoints = start ? this.codepoints : new Array<number>(len);
		const clusters = start ? this.clusters : new Array<number>(len);
		let out = start;
		for (let i = 0; i < len; i++) {
			let cp = text.charCodeAt(i);
			if (cp >= 0xd800 && cp <= 0xdbff) {
				// An unpaired high surrogate stays a single code point.
				const low = text.charCodeAt(i + 1);
				if (low >= 0xdc00 && low <= 0xdfff) {
					cp = 0x10000 + (cp - 0xd800) * 0x400 + (low - 0xdc00);
					i++;
				}
			}
			codepoints[out] = cp;
			clusters[out++] = startCluster++;
		}
		if (!start) {
			if (out < len) {
				codepoints.length = out;
				clusters.length = out;
			}
			(this as { codepoints: number[] }).codepoints = codepoints;
			(this as { clusters: number[] }).clusters = clusters;
		}
		return this;
	}

	/** Add codepoints directly */
	addCodepoints(
		codepoints: number[],
		startCluster = nextCluster(this.clusters),
	): this {
		let cluster = startCluster;
		const length = codepoints.length;
		for (let i = 0; i < length; i++) {
			const cp = codepoints[i]!;
			this.codepoints.push(cp);
			this.clusters.push(cluster);
			cluster++;
		}
		return this;
	}

	/** Add a single codepoint */
	addCodepoint(codepoint: number, cluster?: number): this {
		this.codepoints.push(codepoint);
		this.clusters.push(cluster ?? nextCluster(this.clusters));
		return this;
	}

	/** Set text direction */
	setDirection(direction: Direction): this {
		this._direction = direction;
		return this;
	}

	/** Set script (ISO 15924 tag, e.g., 'Latn', 'Arab') */
	setScript(script: string): this {
		this._script = script;
		return this;
	}

	/** Set the OpenType language system tag, such as "ROM ", or null for the default. */
	setLanguage(language: string | null): this {
		this._language = language;
		return this;
	}

	/** Set cluster level */
	setClusterLevel(level: ClusterLevel): this {
		this._clusterLevel = level;
		return this;
	}

	/** Set buffer flags */
	setFlags(flags: BufferFlags): this {
		this._flags = flags;
		return this;
	}

	/** Set pre-context string */
	setPreContext(text: string): this {
		this.preContext = contextCodepoints(text);
		return this;
	}

	/** Set post-context string */
	setPostContext(text: string): this {
		this.postContext = contextCodepoints(text);
		return this;
	}

	/** Clear the buffer */
	clear(): this {
		this.codepoints.length = 0;
		this.clusters.length = 0;
		this.preContext.length = 0;
		this.postContext.length = 0;
		return this;
	}

	/** Number of codepoints */
	get length(): number {
		return this.codepoints.length;
	}

	get direction(): Direction {
		return this._direction;
	}

	get script(): string {
		return this._script;
	}

	get language(): string | null {
		return this._language;
	}

	get clusterLevel(): ClusterLevel {
		return this._clusterLevel;
	}

	get flags(): BufferFlags {
		return this._flags;
	}

	/** Copy code points and clusters to glyph infos. The glyphId and mask start at zero. */
	toGlyphInfos(): GlyphInfo[] {
		return this.codepoints.map((codepoint, i) => ({
			glyphId: 0, // Will be set during shaping
			cluster: this.clusters[i] ?? 0,
			mask: 0,
			codepoint,
		}));
	}
}

// Context uses the same code point boundaries, without cluster indices.
function contextCodepoints(text: string): number[] {
	const result = new Array<number>(text.length);
	let count = 0;
	for (let i = 0; i < text.length; ) {
		const cp = text.codePointAt(i)!;
		result[count++] = cp;
		i += cp > 0xffff ? 2 : 1;
	}
	if (count < text.length) result.length = count;
	return result;
}
