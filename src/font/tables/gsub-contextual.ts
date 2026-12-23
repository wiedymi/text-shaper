import type { ChainingContextSubtable as ChainingContextSubstSubtable } from "../../layout/structures/chaining.ts";
import type { ContextSubtable as ContextSubstSubtable } from "../../layout/structures/context.ts";
import type { GsubLookup } from "./gsub.ts";

export {
	type ChainClassRule,
	type ChainingContextFormat1,
	type ChainingContextFormat2,
	type ChainingContextFormat3,
	type ChainingContextSubtable as ChainingContextSubstSubtable,
	type ChainRule,
	parseChainingContext as parseChainingContextSubst,
	type SequenceLookupRecord,
} from "../../layout/structures/chaining.ts";
export {
	type ClassRule,
	type ContextFormat1 as ContextSubstFormat1,
	type ContextFormat2 as ContextSubstFormat2,
	type ContextFormat3 as ContextSubstFormat3,
	type ContextRule,
	type ContextSubtable as ContextSubstSubtable,
	parseContext as parseContextSubst,
} from "../../layout/structures/context.ts";

/** Context substitution lookup (Type 5) */
export interface ContextSubstLookup extends GsubLookup {
	type: 5;
	subtables: ContextSubstSubtable[];
}

/** Chaining context substitution lookup (Type 6) */
export interface ChainingContextSubstLookup extends GsubLookup {
	type: 6;
	subtables: ChainingContextSubstSubtable[];
}
