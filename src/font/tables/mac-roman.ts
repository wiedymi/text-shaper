let macRomanDecoder: TextDecoder | undefined;

// Some legacy Macintosh names use language-specific variants of encoding 0.
// These strings map bytes 0x80–0xFF. Bytes below 0x80 keep their ASCII values.
// https://www.unicode.org/Public/MAPPINGS/VENDORS/APPLE/
const centralEuropeanRoman =
	"ÄĀāÉĄÖÜáąČäčĆćéŹźĎíďĒēĖóėôöõúĚěü" +
	"†°Ę£§•¶ß®©™ę¨≠ģĮįĪ≤≥īĶ∂∑łĻļĽľĹĺŅ" +
	"ņŃ¬√ńŇ∆«»…\u00a0ňŐÕőŌ–—“”‘’÷◊ōŔŕŘ‹›řŖ" +
	"ŗŠ‚„šŚśÁŤťÍŽžŪÓÔūŮÚůŰűŲųÝýķŻŁżĢˇ";

const icelandicRoman =
	"ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü" +
	"Ý°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø" +
	"¿¡¬√ƒ≈∆«»…\u00a0ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€ÐðÞþ" +
	"ý·‚„‰ÂÊÁËÈÍÎÏÌÓÔ\uf8ffÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ";

const croatianRoman =
	"ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü" +
	"†°¢£§•¶ß®Š™´¨≠ŽØ∞±≤≥∆µ∂∑∏š∫ªºΩžø" +
	"¿¡¬√ƒ≈Ć«Č…\u00a0ÀÃÕŒœĐ—“”‘’÷◊\uf8ff©⁄€‹›Æ»" +
	"–·‚„‰ÂćÁčÈÍÎÏÌÓÔđÒÚÛÙıˆ˜¯πË˚¸Êæˇ";

const macRomanVariants: Partial<Record<number, string>> = {
	// Icelandic
	15: icelandicRoman,
	// Turkish
	17:
		"ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü" +
		"†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø" +
		"¿¡¬√ƒ≈∆«»…\u00a0ÀÃÕŒœ–—“”‘’÷◊ÿŸĞğİıŞş" +
		"‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ\uf8ffÒÚÛÙ\uf8a0ˆ˜¯˘˙˚¸˝˛ˇ",
	// Croatian
	18: croatianRoman,
	24: centralEuropeanRoman, // Lithuanian
	25: centralEuropeanRoman, // Polish
	26: centralEuropeanRoman, // Hungarian
	27: centralEuropeanRoman, // Estonian
	28: centralEuropeanRoman, // Latvian
	30: icelandicRoman, // Faroese
	// Romanian
	37:
		"ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü" +
		"†°¢£§•¶ß®©™´¨≠ĂȘ∞±≤≥¥µ∂∑∏π∫ªºΩăș" +
		"¿¡¬√ƒ≈∆«»…\u00a0ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›Țț" +
		"‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ\uf8ffÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ",
	38: centralEuropeanRoman, // Czech
	39: centralEuropeanRoman, // Slovak
	40: croatianRoman, // Slovenian
};

let defaultHighBytes: string | undefined;

export function macRomanHighBytes(languageId: number): string {
	const variant = macRomanVariants[languageId];
	if (variant !== undefined) return variant;
	defaultHighBytes ??= decodeMacRoman(
		Uint8Array.from({ length: 128 }, (_, index) => 128 + index),
		0,
	);
	return defaultHighBytes;
}

export function decodeMacRoman(bytes: Uint8Array, languageId: number): string {
	const variant = macRomanVariants[languageId];
	if (variant === undefined) {
		macRomanDecoder ??= new TextDecoder("macintosh");
		return macRomanDecoder.decode(bytes);
	}
	let value = "";
	for (const byte of bytes) {
		value +=
			byte < 0x80 ? String.fromCharCode(byte) : variant.charAt(byte - 0x80);
	}
	return value;
}
