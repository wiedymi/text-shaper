export const lazyRows = Symbol("lazyRows");

// Shaping needs only matching glyphs. Public array access fills the remaining
// rows, preserving the identity of records already used by the shaper.
export class LazyRows<T> {
	constructor(
		readonly rows: T[],
		private decode?: (index: number) => T,
		private readonly missing?: T,
	) {}

	read(index: number): T | undefined {
		if (!this.decode) return this.rows[index];
		if (index < 0 || index >= this.rows.length) return this.missing;
		this.rows[index] ??= this.decode(index);
		return this.rows[index];
	}

	all(): T[] {
		if (this.decode) {
			for (let i = 0; i < this.rows.length; i++) this.read(i);
			this.decode = undefined;
		}
		return this.rows;
	}
}

// Keep the private row cache out of spread copies. A sealed table
// can finish decoding without redefining its public accessor.
export function rowTable<K extends string>(key: K) {
	const descriptor = {
		enumerable: true,
		configurable: true,
		get<T>(this: { [lazyRows]: LazyRows<T> }) {
			const records = this[lazyRows].all();
			if (!Object.isSealed(this)) expose(this, records);
			return records;
		},
		set<T>(this: { [lazyRows]: LazyRows<T> }, records: T[]) {
			if (Object.isSealed(this)) this[lazyRows] = new LazyRows(records);
			else expose(this, records);
		},
	};
	function expose<T>(target: { [lazyRows]?: LazyRows<T> }, records: T[]) {
		target[lazyRows] = undefined;
		Object.defineProperty(target, key, {
			value: records,
			writable: true,
			configurable: true,
			enumerable: true,
		});
	}
	return <S extends object, T>(table: S, rows: LazyRows<T>) => {
		Object.defineProperty(table, lazyRows, {
			value: rows,
			writable: true,
		});
		return Object.defineProperty(table, key, descriptor) as S & Record<K, T[]>;
	};
}
