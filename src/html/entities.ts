/**
 * Character references in attribute values, and the escaping of what the sanitiser writes.
 *
 * **Why decode at all?** A URL is checked for its scheme after decoding, the way a browser reads
 * it: `&#106;avascript:` and `java&#x09;script:` are `javascript:`. The sanitiser then writes the
 * decoded value back with its own escaping, so the browser reads exactly the string that was
 * checked. A named reference this module doesn't know (`&colon;` is known, many others aren't)
 * makes the attribute unusable (`undefined`): the sanitiser removes it and says so.
 *
 * @module
 */

/** Named references decoded in attribute values (with their `;`). */
const NAMED: Readonly<Record<string, string>> = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  colon: ':',
  sol: '/',
  Tab: '\t',
  NewLine: '\n',
  lpar: '(',
  rpar: ')',
  period: '.',
  comma: ',',
  num: '#',
  excl: '!',
  semi: ';',
  equals: '=',
  commat: '@',
  percnt: '%',
  plus: '+',
  quest: '?',
  lowbar: '_',
  hyphen: '\u2010',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  hellip: '\u2026',
  mdash: '\u2014',
  ndash: '\u2013',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  bull: '\u2022',
  middot: '\u00b7',
  laquo: '\u00ab',
  raquo: '\u00bb',
  euro: '\u20ac',
  pound: '\u00a3',
  yen: '\u00a5',
  cent: '\u00a2',
  sect: '\u00a7',
  para: '\u00b6',
  deg: '\u00b0',
  times: '\u00d7',
  divide: '\u00f7',
})

/**
 * Decode the character references of an attribute value. Numeric references (decimal or hex,
 * with or without `;`) and the named references above are decoded; an unknown named reference
 * (`&name;`) returns `undefined`. A `&` that starts no reference is kept as it is.
 *
 * @example
 * decodeAttribute('&#106;avascript&colon;') // 'javascript:'
 */
export function decodeAttribute(raw: string): string | undefined {
  let out = ''
  let position = 0
  for (;;) {
    const amp = raw.indexOf('&', position)
    if (amp === -1) return out + raw.slice(position)
    out += raw.slice(position, amp)
    const numeric = /^#(?:[xX]([0-9a-fA-F]{1,8})|([0-9]{1,10}));?/.exec(
      raw.slice(amp + 1, amp + 13),
    )
    if (numeric !== null) {
      const hex = numeric[1]
      const code = hex === undefined ? Number(numeric[2]) : Number.parseInt(hex, 16)
      out += codePointText(code)
      position = amp + 1 + numeric[0].length
      continue
    }
    const named = /^([A-Za-z][A-Za-z0-9]{0,31});/.exec(raw.slice(amp + 1, amp + 34))
    if (named !== null) {
      const name = named[1] ?? ''
      const value = Object.hasOwn(NAMED, name) ? NAMED[name] : undefined
      if (value === undefined) return undefined
      out += value
      position = amp + 1 + named[0].length
      continue
    }
    out += '&'
    position = amp + 1
  }
}

/** A code point as text; NUL, surrogates and values past U+10FFFF become U+FFFD (as browsers do). */
function codePointText(code: number): string {
  if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\ufffd'
  return String.fromCodePoint(code)
}

/**
 * Escape text for a double-quoted attribute value.
 *
 * @example
 * escapeAttribute('a "b" & <c>') // 'a &quot;b&quot; &amp; &lt;c&gt;'
 */
export function escapeAttribute(value: string): string {
  return value
    .replaceAll('\u0000', '')
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

/** A `&` that does not start a well-formed character reference. */
const BARE_AMPERSAND = /&(?!(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});)/g

/**
 * Escape a text node: `<` and `>` always, a `&` unless it starts a well-formed reference (so
 * `&eacute;` and `&#8364;` stay readable), NUL removed. A reference in text decodes to text, never
 * to markup.
 *
 * @example
 * escapeText('a < b &amp; c & d') // 'a &lt; b &amp; c &amp; d'
 */
export function escapeText(raw: string): string {
  return raw
    .replaceAll('\u0000', '')
    .replace(BARE_AMPERSAND, '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}
