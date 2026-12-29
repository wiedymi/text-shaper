import { scriptRuns, scriptTags } from "./property-data.ts";
import { propertyAt } from "./property-ranges.ts";

/**
 * Unicode Script Detection
 * Detects the script of text based on codepoints
 */

/**
 * Unicode script values (ISO 15924)
 */
export enum Script {
	Common = "Zyyy",
	Inherited = "Zinh",
	Unknown = "Zzzz",

	// Major scripts
	Latin = "Latn",
	Greek = "Grek",
	Cyrillic = "Cyrl",
	Armenian = "Armn",
	Hebrew = "Hebr",
	Arabic = "Arab",
	Syriac = "Syrc",
	Thaana = "Thaa",
	Devanagari = "Deva",
	Bengali = "Beng",
	Gurmukhi = "Guru",
	Gujarati = "Gujr",
	Oriya = "Orya",
	Tamil = "Taml",
	Telugu = "Telu",
	Kannada = "Knda",
	Malayalam = "Mlym",
	Sinhala = "Sinh",
	Thai = "Thai",
	Lao = "Laoo",
	Tibetan = "Tibt",
	Myanmar = "Mymr",
	Georgian = "Geor",
	Hangul = "Hang",
	Ethiopic = "Ethi",
	Cherokee = "Cher",
	CanadianAboriginal = "Cans",
	Ogham = "Ogam",
	Runic = "Runr",
	Khmer = "Khmr",
	Mongolian = "Mong",
	Hiragana = "Hira",
	Katakana = "Kana",
	Bopomofo = "Bopo",
	Han = "Hani",
	Yi = "Yiii",
	OldItalic = "Ital",
	Gothic = "Goth",
	Deseret = "Dsrt",
	Tagalog = "Tglg",
	Hanunoo = "Hano",
	Buhid = "Buhd",
	Tagbanwa = "Tagb",
	Limbu = "Limb",
	TaiLe = "Tale",
	LinearB = "Linb",
	Ugaritic = "Ugar",
	Shavian = "Shaw",
	Osmanya = "Osma",
	Cypriot = "Cprt",
	Braille = "Brai",
	Buginese = "Bugi",
	Coptic = "Copt",
	NewTaiLue = "Talu",
	Glagolitic = "Glag",
	Tifinagh = "Tfng",
	SylotiNagri = "Sylo",
	OldPersian = "Xpeo",
	Kharoshthi = "Khar",
	Balinese = "Bali",
	Cuneiform = "Xsux",
	Phoenician = "Phnx",
	PhagsPa = "Phag",
	Nko = "Nkoo",
	Sundanese = "Sund",
	Lepcha = "Lepc",
	OlChiki = "Olck",
	Vai = "Vaii",
	Saurashtra = "Saur",
	KayahLi = "Kali",
	Rejang = "Rjng",
	Lycian = "Lyci",
	Carian = "Cari",
	Lydian = "Lydi",
	Cham = "Cham",
	TaiTham = "Lana",
	TaiViet = "Tavt",
	Avestan = "Avst",
	EgyptianHieroglyphs = "Egyp",
	Samaritan = "Samr",
	Lisu = "Lisu",
	Bamum = "Bamu",
	Javanese = "Java",
	MeeteiMayek = "Mtei",
	ImperialAramaic = "Armi",
	OldSouthArabian = "Sarb",
	InscriptionalParthian = "Prti",
	InscriptionalPahlavi = "Phli",
	OldTurkic = "Orkh",
	Kaithi = "Kthi",
	Batak = "Batk",
	Brahmi = "Brah",
	Mandaic = "Mand",
	Chakma = "Cakm",
	MeroiticCursive = "Merc",
	MeroiticHieroglyphs = "Mero",
	Miao = "Plrd",
	Sharada = "Shrd",
	SoraSompeng = "Sora",
	Takri = "Takr",
	CaucasianAlbanian = "Aghb",
	BassaVah = "Bass",
	Duployan = "Dupl",
	Elbasan = "Elba",
	Grantha = "Gran",
	PahawhHmong = "Hmng",
	Khojki = "Khoj",
	LinearA = "Lina",
	Mahajani = "Mahj",
	Manichaean = "Mani",
	MendeKikakui = "Mend",
	Modi = "Modi",
	Mro = "Mroo",
	OldNorthArabian = "Narb",
	Nabataean = "Nbat",
	Palmyrene = "Palm",
	PauCinHau = "Pauc",
	OldPermic = "Perm",
	PsalterPahlavi = "Phlp",
	Siddham = "Sidd",
	Khudawadi = "Sind",
	Tirhuta = "Tirh",
	WarangCiti = "Wara",
	Ahom = "Ahom",
	AnatolianHieroglyphs = "Hluw",
	Hatran = "Hatr",
	Multani = "Mult",
	OldHungarian = "Hung",
	SignWriting = "Sgnw",
	Adlam = "Adlm",
	Bhaiksuki = "Bhks",
	Marchen = "Marc",
	Newa = "Newa",
	Osage = "Osge",
	Tangut = "Tang",
	MasaramGondi = "Gonm",
	Nushu = "Nshu",
	Soyombo = "Soyo",
	ZanabazarSquare = "Zanb",
	Dogra = "Dogr",
	GunjalaGondi = "Gong",
	Makasar = "Maka",
	Medefaidrin = "Medf",
	HanifiRohingya = "Rohg",
	Sogdian = "Sogd",
	OldSogdian = "Sogo",
	Elymaic = "Elym",
	Nandinagari = "Nand",
	NyiakengPuachueHmong = "Hmnp",
	Wancho = "Wcho",
	Yezidi = "Yezi",
	Chorasmian = "Chrs",
	DivesAkuru = "Diak",
	KhitanSmallScript = "Kits",
	Vithkuqi = "Vith",
	OldUyghur = "Ougr",
	Cypro_Minoan = "Cpmn",
	Tangsa = "Tnsa",
	Toto = "Toto",
	Kawi = "Kawi",
	NagMundari = "Nagm",
	Garay = "Gara",
	GurungKhema = "Gukh",
	KiratRai = "Krai",
	OlOnal = "Onao",
	Sunuwar = "Sunu",
	Todhri = "Todr",
	TuluTigalari = "Tutg",
	Sidetic = "Sidt",
	TaiYo = "Tayo",
	TolongSiki = "Tols",
	BeriaErfe = "Berf",
}

/** Get a supported script tag for a Unicode code point. */
export function getScript(cp: number): Script {
	if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return Script.Unknown;
	return scriptTags[propertyAt(scriptRuns, cp)] as Script;
}

/**
 * Get script for a string (returns the dominant non-Common/Inherited script)
 * @param text Text string to analyze
 * @returns The dominant script found in the text (most frequent non-Common/Inherited script)
 */
export function detectScript(text: string): Script {
	const counts = new Map<Script, number>();

	const chars = [...text];
	for (let i = 0; i < chars.length; i++) {
		const char = chars[i]!;
		const cp = char.codePointAt(0) ?? 0;
		const script = getScript(cp);

		// Skip Common and Inherited scripts
		if (script === Script.Common || script === Script.Inherited) {
			continue;
		}

		counts.set(script, (counts.get(script) ?? 0) + 1);
	}

	if (counts.size === 0) {
		return Script.Common;
	}

	// Return the most frequent script
	let maxScript = Script.Common;
	let maxCount = 0;

	const entries = [...counts];
	for (let i = 0; i < entries.length; i++) {
		const [script, count] = entries[i]!;
		if (count > maxCount) {
			maxCount = count;
			maxScript = script;
		}
	}

	return maxScript;
}

/**
 * Get all scripts present in text
 * @param text Text string to analyze
 * @returns Array of all scripts found in the text
 */
export function getScripts(text: string): Script[] {
	const scripts = new Set<Script>();

	const chars = [...text];
	for (let i = 0; i < chars.length; i++) {
		const char = chars[i]!;
		const cp = char.codePointAt(0) ?? 0;
		const script = getScript(cp);
		scripts.add(script);
	}

	return [...scripts];
}

/**
 * Check if text contains only characters from a specific script
 * (Common and Inherited are allowed)
 * @param text Text string to check
 * @param script Script to check against
 * @returns True if text contains only characters from the specified script (plus Common/Inherited)
 */
export function isScript(text: string, script: Script): boolean {
	const chars = [...text];
	for (let i = 0; i < chars.length; i++) {
		const char = chars[i]!;
		const cp = char.codePointAt(0) ?? 0;
		const charScript = getScript(cp);

		if (
			charScript !== script &&
			charScript !== Script.Common &&
			charScript !== Script.Inherited
		) {
			return false;
		}
	}

	return true;
}

/**
 * Contiguous span of text assigned to one script.
 */
export interface ScriptRun {
	script: Script;
	/** Inclusive code point offset in the input string. */
	start: number;
	/** Exclusive code point offset in the input string. */
	end: number;
	text: string;
}

/**
 * Split text into script runs. Common and Inherited characters extend the current run.
 * @param text Text string to split
 * @returns Script runs in input order.
 */
export function getScriptRuns(text: string): ScriptRun[] {
	const runs: ScriptRun[] = [];
	if (text.length === 0) return runs;

	let currentScript: Script | null = null;
	let runStart = 0;
	const _charIndex = 0;

	const chars = [...text];

	for (let i = 0; i < chars.length; i++) {
		const char = chars[i]!;
		const cp = char.codePointAt(0) ?? 0;
		let script = getScript(cp);

		// Treat Common and Inherited as part of the current run
		if (script === Script.Common || script === Script.Inherited) {
			if (currentScript !== null) {
				script = currentScript;
			}
		}

		if (currentScript === null) {
			currentScript = script;
			runStart = i;
		} else if (
			script !== currentScript &&
			script !== Script.Common &&
			script !== Script.Inherited
		) {
			// End current run
			runs.push({
				script: currentScript,
				start: runStart,
				end: i,
				text: chars.slice(runStart, i).join(""),
			});
			currentScript = script;
			runStart = i;
		}
	}

	// Add final run
	if (currentScript !== null) {
		runs.push({
			script: currentScript,
			start: runStart,
			end: chars.length,
			text: chars.slice(runStart).join(""),
		});
	}

	return runs;
}

/**
 * Get OpenType script tag for a Unicode script
 * @param script Unicode script to convert
 * @returns OpenType script tag (4-character string like "latn", "arab", etc.)
 */
export function getScriptTag(script: Script): string {
	// Map Script enum to OpenType script tags
	const tagMap: Record<Script, string> = {
		[Script.Common]: "DFLT",
		[Script.Inherited]: "DFLT",
		[Script.Unknown]: "DFLT",
		[Script.Latin]: "latn",
		[Script.Greek]: "grek",
		[Script.Cyrillic]: "cyrl",
		[Script.Armenian]: "armn",
		[Script.Hebrew]: "hebr",
		[Script.Arabic]: "arab",
		[Script.Syriac]: "syrc",
		[Script.Thaana]: "thaa",
		[Script.Devanagari]: "deva",
		[Script.Bengali]: "beng",
		[Script.Gurmukhi]: "guru",
		[Script.Gujarati]: "gujr",
		[Script.Oriya]: "orya",
		[Script.Tamil]: "taml",
		[Script.Telugu]: "telu",
		[Script.Kannada]: "knda",
		[Script.Malayalam]: "mlym",
		[Script.Sinhala]: "sinh",
		[Script.Thai]: "thai",
		[Script.Lao]: "lao ",
		[Script.Tibetan]: "tibt",
		[Script.Myanmar]: "mymr",
		[Script.Georgian]: "geor",
		[Script.Hangul]: "hang",
		[Script.Ethiopic]: "ethi",
		[Script.Cherokee]: "cher",
		[Script.CanadianAboriginal]: "cans",
		[Script.Ogham]: "ogam",
		[Script.Runic]: "runr",
		[Script.Khmer]: "khmr",
		[Script.Mongolian]: "mong",
		[Script.Hiragana]: "kana",
		[Script.Katakana]: "kana",
		[Script.Bopomofo]: "bopo",
		[Script.Han]: "hani",
		[Script.Yi]: "yi  ",
		[Script.OldItalic]: "ital",
		[Script.Gothic]: "goth",
		[Script.Deseret]: "dsrt",
		[Script.Tagalog]: "tglg",
		[Script.Hanunoo]: "hano",
		[Script.Buhid]: "buhd",
		[Script.Tagbanwa]: "tagb",
		[Script.Limbu]: "limb",
		[Script.TaiLe]: "tale",
		[Script.LinearB]: "linb",
		[Script.Ugaritic]: "ugar",
		[Script.Shavian]: "shaw",
		[Script.Osmanya]: "osma",
		[Script.Cypriot]: "cprt",
		[Script.Braille]: "brai",
		[Script.Buginese]: "bugi",
		[Script.Coptic]: "copt",
		[Script.NewTaiLue]: "talu",
		[Script.Glagolitic]: "glag",
		[Script.Tifinagh]: "tfng",
		[Script.SylotiNagri]: "sylo",
		[Script.OldPersian]: "xpeo",
		[Script.Kharoshthi]: "khar",
		[Script.Balinese]: "bali",
		[Script.Cuneiform]: "xsux",
		[Script.Phoenician]: "phnx",
		[Script.PhagsPa]: "phag",
		[Script.Nko]: "nko ",
		[Script.Sundanese]: "sund",
		[Script.Lepcha]: "lepc",
		[Script.OlChiki]: "olck",
		[Script.Vai]: "vai ",
		[Script.Saurashtra]: "saur",
		[Script.KayahLi]: "kali",
		[Script.Rejang]: "rjng",
		[Script.Lycian]: "lyci",
		[Script.Carian]: "cari",
		[Script.Lydian]: "lydi",
		[Script.Cham]: "cham",
		[Script.TaiTham]: "lana",
		[Script.TaiViet]: "tavt",
		[Script.Avestan]: "avst",
		[Script.EgyptianHieroglyphs]: "egyp",
		[Script.Samaritan]: "samr",
		[Script.Lisu]: "lisu",
		[Script.Bamum]: "bamu",
		[Script.Javanese]: "java",
		[Script.MeeteiMayek]: "mtei",
		[Script.ImperialAramaic]: "armi",
		[Script.OldSouthArabian]: "sarb",
		[Script.InscriptionalParthian]: "prti",
		[Script.InscriptionalPahlavi]: "phli",
		[Script.OldTurkic]: "orkh",
		[Script.Kaithi]: "kthi",
		[Script.Batak]: "batk",
		[Script.Brahmi]: "brah",
		[Script.Mandaic]: "mand",
		[Script.Chakma]: "cakm",
		[Script.MeroiticCursive]: "merc",
		[Script.MeroiticHieroglyphs]: "mero",
		[Script.Miao]: "plrd",
		[Script.Sharada]: "shrd",
		[Script.SoraSompeng]: "sora",
		[Script.Takri]: "takr",
		[Script.CaucasianAlbanian]: "aghb",
		[Script.BassaVah]: "bass",
		[Script.Duployan]: "dupl",
		[Script.Elbasan]: "elba",
		[Script.Grantha]: "gran",
		[Script.PahawhHmong]: "hmng",
		[Script.Khojki]: "khoj",
		[Script.LinearA]: "lina",
		[Script.Mahajani]: "mahj",
		[Script.Manichaean]: "mani",
		[Script.MendeKikakui]: "mend",
		[Script.Modi]: "modi",
		[Script.Mro]: "mroo",
		[Script.OldNorthArabian]: "narb",
		[Script.Nabataean]: "nbat",
		[Script.Palmyrene]: "palm",
		[Script.PauCinHau]: "pauc",
		[Script.OldPermic]: "perm",
		[Script.PsalterPahlavi]: "phlp",
		[Script.Siddham]: "sidd",
		[Script.Khudawadi]: "sind",
		[Script.Tirhuta]: "tirh",
		[Script.WarangCiti]: "wara",
		[Script.Ahom]: "ahom",
		[Script.AnatolianHieroglyphs]: "hluw",
		[Script.Hatran]: "hatr",
		[Script.Multani]: "mult",
		[Script.OldHungarian]: "hung",
		[Script.SignWriting]: "sgnw",
		[Script.Adlam]: "adlm",
		[Script.Bhaiksuki]: "bhks",
		[Script.Marchen]: "marc",
		[Script.Newa]: "newa",
		[Script.Osage]: "osge",
		[Script.Tangut]: "tang",
		[Script.MasaramGondi]: "gonm",
		[Script.Nushu]: "nshu",
		[Script.Soyombo]: "soyo",
		[Script.ZanabazarSquare]: "zanb",
		[Script.Dogra]: "dogr",
		[Script.GunjalaGondi]: "gong",
		[Script.Makasar]: "maka",
		[Script.Medefaidrin]: "medf",
		[Script.HanifiRohingya]: "rohg",
		[Script.Sogdian]: "sogd",
		[Script.OldSogdian]: "sogo",
		[Script.Elymaic]: "elym",
		[Script.Nandinagari]: "nand",
		[Script.NyiakengPuachueHmong]: "hmnp",
		[Script.Wancho]: "wcho",
		[Script.Yezidi]: "yezi",
		[Script.Chorasmian]: "chrs",
		[Script.DivesAkuru]: "diak",
		[Script.KhitanSmallScript]: "kits",
		[Script.Vithkuqi]: "vith",
		[Script.OldUyghur]: "ougr",
		[Script.Cypro_Minoan]: "cpmn",
		[Script.Tangsa]: "tnsa",
		[Script.Toto]: "toto",
		[Script.Kawi]: "kawi",
		[Script.NagMundari]: "nagm",
		[Script.Garay]: "gara",
		[Script.GurungKhema]: "gukh",
		[Script.KiratRai]: "krai",
		[Script.OlOnal]: "onao",
		[Script.Sunuwar]: "sunu",
		[Script.Todhri]: "todr",
		[Script.TuluTigalari]: "tutg",
		[Script.Sidetic]: "sidt",
		[Script.TaiYo]: "tayo",
		[Script.TolongSiki]: "tols",
		[Script.BeriaErfe]: "berf",
	};

	return tagMap[script] ?? "DFLT";
}

// These scripts use both syllable boundaries and contextual letter forms.
export const joiningUseScripts = new Set([
	"adlm", // Adlam
	"chrs", // Chorasmian
	"mani", // Manichaean
	"ougr", // Old Uyghur
	"phag", // Phags-pa
	"phlp", // Psalter Pahlavi
	"rohg", // Hanifi Rohingya
	"sogd", // Sogdian
]);

const useScripts = new Set([
	...joiningUseScripts,
	"ahom", // Ahom
	"bali", // Balinese
	"batk", // Batak
	"brah", // Brahmi
	"bugi", // Buginese
	"buhd", // Buhid
	"cakm", // Chakma
	"cham", // Cham
	"diak", // Dives Akuru
	"dogr", // Dogra
	"dupl", // Duployan
	"egyp", // Egyptian Hieroglyphs
	"gran", // Grantha
	"hano", // Hanunoo
	"hmng", // Pahawh Hmong
	"java", // Javanese
	"kawi", // Kawi
	"kthi", // Kaithi
	"khar", // Kharoshthi
	"khmr", // Khmer
	"khoj", // Khojki
	"lana", // Tai Tham
	"lepc", // Lepcha
	"limb", // Limbu
	"mahj", // Mahajani
	"maka", // Makasar
	"marc", // Marchen
	"modi", // Modi
	"mtei", // Meetei Mayek
	"mymr", // Myanmar
	"nand", // Nandinagari
	"newa", // Newa
	"rjng", // Rejang
	"saur", // Saurashtra
	"shrd", // Sharada
	"sidd", // Siddham
	"sind", // Sindhi (Khudawadi)
	"sinh", // Sinhala
	"sund", // Sundanese
	"sylo", // Syloti Nagri
	"tagb", // Tagbanwa
	"takr", // Takri
	"tale", // Tai Le
	"talu", // New Tai Lue
	"tavt", // Tai Viet
	"tfng", // Tifinagh
	"tibt", // Tibetan
	"tirh", // Tirhuta
	"tutg", // Tulu-Tigalari
]);

/** Check if a script uses the Universal Shaping Engine. */
export function usesUSE(script: string): boolean {
	return useScripts.has(script);
}

/** Static set of complex scripts (created once at module load) */
const COMPLEX_SCRIPTS = new Set([
	Script.Arabic,
	Script.Syriac,
	Script.Hebrew,
	Script.Thaana,
	Script.Nko,
	Script.Mandaic,
	Script.Devanagari,
	Script.Bengali,
	Script.Gurmukhi,
	Script.Gujarati,
	Script.Oriya,
	Script.Tamil,
	Script.Telugu,
	Script.Kannada,
	Script.Malayalam,
	Script.Thai,
	Script.Lao,
	Script.Mongolian,
	Script.Hangul,
]);

/** Static set of RTL scripts (created once at module load) */
const RTL_SCRIPTS = new Set([
	Script.Arabic,
	Script.Hebrew,
	Script.Syriac,
	Script.Thaana,
	Script.Cypriot,
	Script.Sidetic,
	Script.Kharoshthi,
	Script.MeroiticCursive,
	Script.MeroiticHieroglyphs,
	Script.OldTurkic,
	Script.OldHungarian,
	Script.Nko,
	Script.Samaritan,
	Script.Mandaic,
	Script.ImperialAramaic,
	Script.Phoenician,
	Script.OldSouthArabian,
	Script.OldNorthArabian,
	Script.Avestan,
	Script.InscriptionalParthian,
	Script.InscriptionalPahlavi,
	Script.PsalterPahlavi,
	Script.Hatran,
	Script.Lydian,
	Script.Nabataean,
	Script.Palmyrene,
	Script.Manichaean,
	Script.MendeKikakui,
	Script.HanifiRohingya,
	Script.Garay,
	Script.Yezidi,
	Script.OldSogdian,
	Script.Sogdian,
	Script.Elymaic,
	Script.Chorasmian,
	Script.OldUyghur,
	Script.Adlam,
]);

/**
 * Check if a script requires complex shaping
 * @param script Script to check
 * @returns True if the script requires complex shaping (e.g., Arabic, Devanagari, Thai)
 */
export function isComplexScript(script: Script): boolean {
	// USE tags are the lowercase ISO 15924 codes.
	return COMPLEX_SCRIPTS.has(script) || usesUSE(script.toLowerCase());
}

/**
 * Get script direction (LTR or RTL)
 * @param script Script to check
 * @returns Direction of the script: "ltr" for left-to-right or "rtl" for right-to-left
 */
export function getScriptDirection(script: Script): "ltr" | "rtl" {
	return RTL_SCRIPTS.has(script) ? "rtl" : "ltr";
}
