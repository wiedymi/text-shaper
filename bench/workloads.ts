export const FONTS_DIR = "reference/rustybuzz/benches/fonts"
export const TEXTS_DIR = "reference/rustybuzz/benches/texts"
export const BENCH_TEXTS_DIR = "bench/texts"

interface ScriptConfig {
	script: string
	direction: "ltr" | "rtl"
	name: string
	font: string
	fontDir?: string
	textDir: string
	textsDir?: string
	texts: string[]
}

export const SCRIPTS: ScriptConfig[] = [
	{
		name: "English",
		font: "NotoSans-Regular.ttf",
		textDir: "english",
		script: "latn",
		direction: "ltr",
		texts: [
			"short_zalgo.txt",
			"long_zalgo.txt",
			"word_1.txt",
			"sentence_1.txt",
			"paragraph_short.txt",
			"paragraph_medium.txt",
			"paragraph_long.txt",
		],
	},
	{
		name: "Arabic",
		font: "NotoSansArabic-Regular.ttf",
		textDir: "arabic",
		script: "arab",
		direction: "rtl",
		texts: [
			"word_1.txt",
			"sentence_1.txt",
			"paragraph_short.txt",
			"paragraph_medium.txt",
			"paragraph_long.txt",
		],
	},
	{
		name: "Hebrew",
		font: "NotoSansHebrew-Regular.ttf",
		textDir: "hebrew",
		script: "hebr",
		direction: "rtl",
		texts: [
			"word_1.txt",
			"sentence_1.txt",
			"paragraph_medium.txt",
			"paragraph_long_1.txt",
		],
	},
	{
		name: "Hindi",
		font: "NotoSansDevanagari-Regular.ttf",
		textDir: "hindi",
		script: "deva",
		direction: "ltr",
		texts: [
			"word_1.txt",
			"sentence_1.txt",
			"paragraph_short.txt",
			"paragraph_medium.txt",
			"paragraph_long.txt",
		],
	},
	{
		name: "Thai",
		font: "NotoSansThai-Regular.ttf",
		textDir: "thai",
		script: "thai",
		direction: "ltr",
		texts: [
			"word_1.txt",
			"sentence_1.txt",
			"paragraph_short.txt",
			"paragraph_medium.txt",
			"paragraph_long.txt",
		],
	},
	{
		name: "Khmer",
		font: "NotoSansKhmer-Regular.ttf",
		textDir: "khmer",
		script: "khmr",
		direction: "ltr",
		texts: [
			"word_1.txt",
			"sentence_1.txt",
			"paragraph_medium.txt",
			"paragraph_long_1.txt",
		],
	},
	{
		name: "Myanmar",
		font: "NotoSansMyanmar-Regular.ttf",
		textDir: "myanmar",
		script: "mymr",
		direction: "ltr",
		texts: [
			"word_1.txt",
			"sentence_1.txt",
			"paragraph_short.txt",
			"paragraph_medium.txt",
			"paragraph_long.txt",
		],
	},
]

const fontDir =
	process.env.BENCH_FONT_DIR ?? "/System/Library/Fonts/Supplemental"

export const ADDITIONAL_SCRIPTS: ScriptConfig[] = [
	{
		name: "Russian",
		font: "Arial Unicode.ttf",
		fontDir,
		textDir: "russian",
		script: "cyrl",
		direction: "ltr",
		textsDir: BENCH_TEXTS_DIR,
		texts: [
			"word_1.txt",
			"sentence_1.txt",
			"paragraph_short.txt",
			"paragraph_medium.txt",
			"paragraph_long.txt",
		],
	},
	{
		name: "Ukrainian",
		font: "Arial Unicode.ttf",
		fontDir,
		textDir: "ukrainian",
		script: "cyrl",
		direction: "ltr",
		textsDir: BENCH_TEXTS_DIR,
		texts: [
			"word_1.txt",
			"sentence_1.txt",
			"paragraph_short.txt",
			"paragraph_medium.txt",
			"paragraph_long.txt",
		],
	},
	{
		name: "Belarusian",
		font: "Arial Unicode.ttf",
		fontDir,
		textDir: "belarusian",
		script: "cyrl",
		direction: "ltr",
		textsDir: BENCH_TEXTS_DIR,
		texts: [
			"word_1.txt",
			"sentence_1.txt",
			"paragraph_short.txt",
			"paragraph_medium.txt",
			"paragraph_long.txt",
		],
	},
	{
		name: "Chinese Simplified",
		font: "Arial Unicode.ttf",
		fontDir,
		textDir: "chinese_simplified",
		script: "hani",
		direction: "ltr",
		textsDir: BENCH_TEXTS_DIR,
		texts: [
			"word_1.txt",
			"sentence_1.txt",
			"paragraph_short.txt",
			"paragraph_medium.txt",
			"paragraph_long.txt",
		],
	},
	{
		name: "Chinese Traditional",
		font: "Arial Unicode.ttf",
		fontDir,
		textDir: "chinese_traditional",
		script: "hani",
		direction: "ltr",
		textsDir: BENCH_TEXTS_DIR,
		texts: [
			"word_1.txt",
			"sentence_1.txt",
			"paragraph_short.txt",
			"paragraph_medium.txt",
			"paragraph_long.txt",
		],
	},
	{
		name: "Japanese",
		font: "Arial Unicode.ttf",
		fontDir,
		textDir: "japanese",
		script: "kana",
		direction: "ltr",
		textsDir: BENCH_TEXTS_DIR,
		texts: [
			"word_1.txt",
			"sentence_1.txt",
			"paragraph_short.txt",
			"paragraph_medium.txt",
			"paragraph_long.txt",
		],
	},
	{
		name: "Korean",
		font: "Arial Unicode.ttf",
		fontDir,
		textDir: "korean",
		script: "hang",
		direction: "ltr",
		textsDir: BENCH_TEXTS_DIR,
		texts: [
			"word_1.txt",
			"sentence_1.txt",
			"paragraph_short.txt",
			"paragraph_medium.txt",
			"paragraph_long.txt",
		],
	},
	{
		name: "Greek",
		font: "Arial Unicode.ttf",
		fontDir,
		textDir: "greek",
		script: "grek",
		direction: "ltr",
		textsDir: BENCH_TEXTS_DIR,
		texts: [
			"word_1.txt",
			"sentence_1.txt",
			"paragraph_short.txt",
			"paragraph_medium.txt",
			"paragraph_long.txt",
		],
	},
]

// Test texts with various cluster complexities
export const CLUSTER_TEXTS = {
	// Simple ASCII
	ascii: "Hello World",

	// With combining marks (accents)
	combining: "café résumé naïve über".normalize("NFD"),

	// Emoji with ZWJ sequences
	emoji_simple: "😀😃😄😁😆",
	emoji_zwj: "👨‍👩‍👧‍👦 👩‍💻 🏳️‍🌈 👨‍🦰",
	emoji_skin: "👋🏻👋🏼👋🏽👋🏾👋🏿",

	// Complex scripts
	devanagari: "नमस्ते दुनिया", // Hindi with conjuncts
	arabic: "مرحبا بالعالم", // Arabic with joining
	thai: "สวัสดีครับ", // Thai with stacking

	// Mixed complexity
	mixed: "Hello 👋 नमस्ते مرحبا café 🏳️‍🌈",

	// Long text for stress testing
	long_ascii: "The quick brown fox jumps over the lazy dog. ".repeat(20),
	long_mixed: "Hello 😀 café résumé नमस्ते مرحبا 🏳️‍🌈 ".repeat(10),
}
