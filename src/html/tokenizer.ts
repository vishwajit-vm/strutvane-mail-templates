/**
 * A small HTML tokenizer for the sanitiser and the placeholder check: text, start tags with their
 * attributes, end tags, comments (and doctypes, processing instructions, CDATA) and the skipped
 * content of raw-text elements (`<script>`, `<style>`, `<textarea>`…).
 *
 * It follows the WHATWG tokenizer where that decides what is markup (`<` + an ASCII letter starts
 * a tag, attribute quoting, `<!--` comments, raw-text end tags), but **safety never depends on
 * matching a browser exactly**: the sanitiser never copies input through, it writes a new
 * canonical document from these tokens, so a token read differently here only changes what is
 * kept, never what the output can contain.
 *
 * Linear time: every loop moves forward with `indexOf` or one character at a time, and no regular
 * expression runs over unbounded input with backtracking.
 *
 * @module
 */

/** One attribute as written: the raw (not entity-decoded) value and whether it was quoted. */
export interface RawAttribute {
  /** Lowercased name. */
  readonly name: string
  readonly value: string
  readonly quoted: boolean
}

/** A token. Offsets are UTF-16 indexes into the source. */
export type HtmlToken =
  | { readonly type: 'text'; readonly raw: string; readonly offset: number }
  | {
      readonly type: 'start'
      readonly name: string
      readonly attrs: readonly RawAttribute[]
      readonly offset: number
    }
  | { readonly type: 'end'; readonly name: string; readonly offset: number }
  | { readonly type: 'comment'; readonly offset: number }
  | { readonly type: 'rawtext'; readonly name: string; readonly offset: number }

/** Elements whose content is not markup: skipped up to their end tag. */
export const RAW_TEXT_ELEMENTS: ReadonlySet<string> = new Set([
  'script',
  'style',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
  'textarea',
  'title',
  'plaintext',
])

const SPACE = new Set(['\t', '\n', '\f', '\r', ' '])

function isAsciiLetter(char: string | undefined): boolean {
  if (char === undefined) return false
  const code = char.charCodeAt(0)
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

/**
 * Tokenize HTML. A tag left open at the end of the input is dropped (as browsers do).
 *
 * @example
 * tokenize('<p class="x">Hi</p>') // [start p, text "Hi", end p]
 */
export function tokenize(source: string): HtmlToken[] {
  const tokens: HtmlToken[] = []
  const length = source.length
  let position = 0
  let textStart = 0
  const flushText = (end: number): void => {
    if (end > textStart)
      tokens.push({ type: 'text', raw: source.slice(textStart, end), offset: textStart })
  }
  while (position < length) {
    const lt = source.indexOf('<', position)
    if (lt === -1) break
    const next = source[lt + 1]
    if (source.startsWith('<!--', lt)) {
      flushText(lt)
      tokens.push({ type: 'comment', offset: lt })
      position = commentEnd(source, lt + 4)
      textStart = position
      continue
    }
    if (next === '!' || next === '?') {
      flushText(lt)
      tokens.push({ type: 'comment', offset: lt })
      position = bogusEnd(source, lt + 2)
      textStart = position
      continue
    }
    if (next === '/') {
      const after = source[lt + 2]
      if (after === '>') {
        // `</>` is dropped entirely.
        flushText(lt)
        position = lt + 3
        textStart = position
        continue
      }
      if (!isAsciiLetter(after)) {
        flushText(lt)
        tokens.push({ type: 'comment', offset: lt })
        position = bogusEnd(source, lt + 2)
        textStart = position
        continue
      }
      flushText(lt)
      const tag = readTag(source, lt + 2)
      if (tag === undefined) {
        position = length
        textStart = length
        break
      }
      tokens.push({ type: 'end', name: tag.name, offset: lt })
      position = tag.end
      textStart = position
      continue
    }
    if (!isAsciiLetter(next)) {
      // A `<` that starts no tag is text.
      position = lt + 1
      continue
    }
    flushText(lt)
    const tag = readTag(source, lt + 1)
    if (tag === undefined) {
      position = length
      textStart = length
      break
    }
    tokens.push({ type: 'start', name: tag.name, attrs: tag.attrs, offset: lt })
    position = tag.end
    textStart = position
    if (RAW_TEXT_ELEMENTS.has(tag.name)) {
      const end = tag.name === 'plaintext' ? -1 : rawTextEnd(source, position, tag.name)
      if (end !== position) tokens.push({ type: 'rawtext', name: tag.name, offset: position })
      position = end === -1 ? length : end
      textStart = position
    }
  }
  flushText(length)
  return tokens
}

/** Where a comment that started at `from` (just after `<!--`) ends. */
function commentEnd(source: string, from: number): number {
  // `<!-->` and `<!--->` close at once.
  if (source.startsWith('>', from)) return from + 1
  if (source.startsWith('->', from)) return from + 2
  // One forward scan for `--`: searching `-->` and `--!>` separately from `from` would scan to
  // the end of the input for every comment that uses only one of them (quadratic).
  let at = source.indexOf('--', from)
  while (at !== -1) {
    if (source.startsWith('-->', at)) return at + 3
    if (source.startsWith('--!>', at)) return at + 4
    at = source.indexOf('--', at + 1)
  }
  return source.length
}

/** A bogus comment (`<!doctype …>`, `<?…>`, `</3>`) ends at the next `>`. */
function bogusEnd(source: string, from: number): number {
  const gt = source.indexOf('>', from)
  return gt === -1 ? source.length : gt + 1
}

/** Where the raw text of `name` ends: the `<` of its end tag, or -1 when it never ends. */
function rawTextEnd(source: string, from: number, name: string): number {
  let index = source.indexOf('</', from)
  while (index !== -1) {
    const candidate = source.slice(index + 2, index + 2 + name.length)
    const after = source[index + 2 + name.length]
    if (
      candidate.toLowerCase() === name &&
      (after === undefined || after === '/' || after === '>' || SPACE.has(after))
    )
      return index
    index = source.indexOf('</', index + 2)
  }
  return -1
}

/**
 * Read a tag's name and attributes from `from` (the first letter of the name) to just after its
 * `>`. `undefined` when the input ends inside the tag.
 */
function readTag(
  source: string,
  from: number,
): { readonly name: string; readonly attrs: RawAttribute[]; readonly end: number } | undefined {
  const length = source.length
  let index = from
  while (index < length) {
    const char = source.charAt(index)
    if (SPACE.has(char) || char === '/' || char === '>') break
    index++
  }
  const name = asciiLower(source.slice(from, index))
  const attrs: RawAttribute[] = []
  const seen = new Set<string>()
  for (;;) {
    while (index < length && (SPACE.has(source.charAt(index)) || source.charAt(index) === '/'))
      index++
    if (index >= length) return undefined
    if (source.charAt(index) === '>') return { name, attrs, end: index + 1 }
    // An attribute name: `=` as its first character is part of it (WHATWG).
    const nameStart = index
    index++
    while (index < length) {
      const char = source.charAt(index)
      if (SPACE.has(char) || char === '/' || char === '>' || char === '=') break
      index++
    }
    const attrName = asciiLower(source.slice(nameStart, index))
    while (index < length && SPACE.has(source.charAt(index))) index++
    let value = ''
    let quoted = false
    if (source.charAt(index) === '=') {
      index++
      while (index < length && SPACE.has(source.charAt(index))) index++
      const quote = source.charAt(index)
      if (quote === '"' || quote === "'") {
        const close = source.indexOf(quote, index + 1)
        if (close === -1) return undefined
        value = source.slice(index + 1, close)
        quoted = true
        index = close + 1
      } else {
        const valueStart = index
        while (index < length) {
          const char = source.charAt(index)
          if (SPACE.has(char) || char === '>') break
          index++
        }
        value = source.slice(valueStart, index)
      }
    }
    // The first of two attributes with one name wins (WHATWG).
    if (!seen.has(attrName)) {
      seen.add(attrName)
      attrs.push({ name: attrName, value, quoted })
    }
  }
}

/** Lowercase ASCII letters only (`toLowerCase` can change a string's length for some letters). */
export function asciiLower(text: string): string {
  return text.replace(/[A-Z]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 32))
}
