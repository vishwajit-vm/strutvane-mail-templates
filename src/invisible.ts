/**
 * Invisible characters that spoof text: the Arabic letter mark, Hangul fillers, the Mongolian
 * vowel separator, zero-width space, the bidi embeddings, overrides and isolates
 * (U+202A–U+202E, U+2066–U+2069), word joiner and invisible operators (U+2060–U+2064), the
 * byte-order mark, interlinear annotation marks, the combining grapheme joiner (U+034F), the
 * Khmer inherent vowels (U+17B4, U+17B5), the musical formatting characters (U+1D173–U+1D17A)
 * and the tag characters (U+E0000–U+E007F).
 * The left-to-right and right-to-left marks (U+200E, U+200F) and the zero-width joiners
 * (U+200C, U+200D) are not in the set: right-to-left languages, Indic scripts and emoji need
 * them.
 *
 * One definition for every place that refuses or removes them: template sources, decoded
 * attribute values and character references in HTML, and values rendered into any part.
 *
 * @module
 */

/** The set as the body of a regular-expression character class (needs the `u` flag). */
export const INVISIBLE_CLASS =
  '\\u034f\\u061c\\u115f\\u1160\\u17b4\\u17b5\\u180e\\u200b\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\u3164\\ufeff\\uffa0\\ufff9-\\ufffb\\u{1d173}-\\u{1d17a}\\u{e0000}-\\u{e007f}'

const ANY = new RegExp(`[${INVISIBLE_CLASS}]`, 'u')
const ALL = new RegExp(`[${INVISIBLE_CLASS}]`, 'gu')

/**
 * Does `value` contain an invisible character?
 *
 * @example
 * hasInvisible('evil\u202egnp.exe') // true
 */
export function hasInvisible(value: string): boolean {
  return ANY.test(value)
}

/**
 * `value` without its invisible characters.
 *
 * @example
 * stripInvisible('\ufeffAda\u200b') // 'Ada'
 */
export function stripInvisible(value: string): string {
  return value.replace(ALL, '')
}
