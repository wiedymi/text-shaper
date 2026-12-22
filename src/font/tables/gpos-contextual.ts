import type { ChainingContextSubtable as ChainingContextPosSubtable } from "../../layout/structures/chaining.ts";
import type { ContextSubtable as ContextPosSubtable } from "../../layout/structures/context.ts";
import type { lastInput } from "../../layout/structures/lookup.ts";
import type { SetDigest } from "../../layout/structures/set-digest.ts";
import type { GposLookup } from "./gpos.ts";

export {
	type ChainClassRule as PosChainClassRule,
	type ChainingContextFormat1 as ChainingContextPosFormat1,
	type ChainingContextFormat2 as ChainingContextPosFormat2,
	type ChainingContextFormat3 as ChainingContextPosFormat3,
	type ChainingContextSubtable as ChainingContextPosSubtable,
	type ChainRule as PosChainRule,
	parseChainingContext as parseChainingContextPos,
	type SequenceLookupRecord as PosLookupRecord,
} from "../../layout/structures/chaining.ts";
export {
	type ClassRule as PosClassRule,
	type ContextFormat1 as ContextPosFormat1,
	type ContextFormat2 as ContextPosFormat2,
	type ContextFormat3 as ContextPosFormat3,
	type ContextRule as PosContextRule,
	type ContextSubtable as ContextPosSubtable,
	parseContext as parseContextPos,
} from "../../layout/structures/context.ts";

/** Context positioning lookup (Type 7) */
export interface ContextPosLookup extends GposLookup {
	[lastInput]?: SetDigest;
	type: 7;
	subtables: ContextPosSubtable[];
}

/** Chaining context positioning lookup (Type 8) */
export interface ChainingContextPosLookup extends GposLookup {
	type: 8;
	subtables: ChainingContextPosSubtable[];
}
