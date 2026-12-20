import { describe, test, beforeAll, expect } from "bun:test"
import {
	measure,
	printComparison,
	loadFontBuffer,
	loadTextFile,
	type BenchResult,
} from "./utils"
import { Font, shape, shapeInto, UnicodeBuffer, GlyphBuffer } from "../src"
import opentype from "opentype.js"

import {
	SCRIPTS,
	ADDITIONAL_SCRIPTS,
	FONTS_DIR,
	TEXTS_DIR,
} from "./workloads.ts"

const SHAPE_OPTS = { warmup: 10, iterations: 3, batchSize: 100 }

describe("Text Shaping Benchmark", () => {
	let hb: any
	const fonts = new Map<string, Font>()
	const hbFonts = new Map<string, any>()
	const otFonts = new Map<string, opentype.Font>()
	const texts = new Map<string, string>()

	beforeAll(async () => {
		// Load harfbuzzjs
		hb = await import("harfbuzzjs").then((m) => m.default)

		// One load per font. The macOS font is optional in the exploratory suite.
		for (const config of [...SCRIPTS, ...ADDITIONAL_SCRIPTS]) {
			const key = `${config.fontDir ?? FONTS_DIR}/${config.font}`
			if (config.fontDir && !(await Bun.file(key).exists())) continue
			if (!fonts.has(key)) {
				const bytes = await loadFontBuffer(key)
				fonts.set(key, Font.load(bytes))
				const blob = hb.createBlob(bytes)
				const face = hb.createFace(blob, 0)
				hbFonts.set(key, { font: hb.createFont(face), face, blob })
				otFonts.set(key, opentype.parse(bytes))
			}
			for (const file of config.texts) {
				const id = `${config.textDir}/${file}`
				const value = await loadTextFile(
					`${config.textsDir ?? TEXTS_DIR}/${id}`,
				)
				texts.set(id, value.trim())
			}
		}
	})

	for (const config of [...SCRIPTS, ...ADDITIONAL_SCRIPTS]) {
		const { script, direction } = config
		const key = `${config.fontDir ?? FONTS_DIR}/${config.font}`
		describe(config.name, () => {
			for (const file of config.texts) {
				test.skipIf(!Bun.file(key).size)(file, () => {
					const text = texts.get(`${config.textDir}/${file}`)!
					expect(text.length).toBeGreaterThan(0)
					const font = fonts.get(key)!
					const hbFont = hbFonts.get(key)!
					const otFont = otFonts.get(key)!
					const results = [
						measure(
							"text-shaper",
							() => {
								shape(font, new UnicodeBuffer().addStr(text), {
									script,
									direction,
								})
							},
							SHAPE_OPTS,
						),
						measure(
							"harfbuzzjs",
							() => {
								const buffer = hb.createBuffer()
								buffer.addText(text)
								buffer.setScript(script)
								buffer.setDirection(direction)
								hb.shape(hbFont.font, buffer)
								buffer.destroy()
							},
							SHAPE_OPTS,
						),
						measure(
							"opentype.js glyphs only",
							() => {
								otFont.stringToGlyphs(text)
							},
							SHAPE_OPTS,
						),
					]
					printComparison(
						`Text Shaping - ${config.name} ${file} (${[...text].length} code points)`,
						results,
					)
				})
			}
		})
	}

	describe("Variable Font", () => {
		let variableFont: Font
		let hbVariableFont: any
		let otVariableFont: opentype.Font

		beforeAll(async () => {
			const buffer = await loadFontBuffer(
				`${FONTS_DIR}/NotoSans-VariableFont.ttf`,
			)
			variableFont = Font.load(buffer)

			const blob = hb.createBlob(buffer)
			const face = hb.createFace(blob, 0)
			const font = hb.createFont(face)
			hbVariableFont = { font, face, blob }

			otVariableFont = opentype.parse(buffer)
		})

		test("default variations", () => {
			const text = texts.get("english/paragraph_medium.txt")
			if (!text) throw new Error("Missing English paragraph")

			const results: BenchResult[] = []

			const uBuffer = new UnicodeBuffer()
			const gBuffer = GlyphBuffer.withCapacity(1024)
			results.push(
				measure(
					"text-shaper reused buffer",
					() => {
						uBuffer.clear()
						uBuffer.addStr(text)
						gBuffer.reset()
						shapeInto(variableFont, uBuffer, gBuffer, { script: "latn" })
					},
					SHAPE_OPTS,
				),
			)

			results.push(
				measure(
					"harfbuzzjs",
					() => {
						const buffer = hb.createBuffer()
						buffer.addText(text)
						buffer.guessSegmentProperties()
						hb.shape(hbVariableFont.font, buffer)
						buffer.destroy()
					},
					SHAPE_OPTS,
				),
			)

			results.push(
				measure(
					"opentype.js glyphs only",
					() => {
						otVariableFont.stringToGlyphs(text)
					},
					SHAPE_OPTS,
				),
			)

			printComparison(
				"Text Shaping - Variable Font (default)",
				results,
				"text-shaper",
			)
			expect(results.length).toBe(3)
		})
	})
})
