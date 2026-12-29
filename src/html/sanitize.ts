/**
 * The HTML sanitiser for mail bodies: rebuild, never filter (RFC-0036 §5).
 *
 * The input is tokenized and a **new document** is written from the tokens: only allowed elements
 * and attributes, every attribute double-quoted and re-escaped, every `<` and `>` in text escaped,
 * elements left open closed at the end. Nothing from the input reaches the output unparsed, so
 * markup this module doesn't understand can only be dropped, never passed through. What was
 * removed is reported (bounded, names that pass an identifier pattern only), so the save-time
 * check can show the editor what would be lost.
 *
 * Output invariant (fuzzed against parse5 in `test/sanitize.test.ts`): a spec-compliant parser
 * reading the output finds only allowlisted elements and attributes, URLs only with allowed
 * schemes, and no comment, script or style.
 *
 * @module
 */
import { hasInvisible, INVISIBLE_CLASS } from '../invisible.ts'
import { sanitizeStyle } from './css.ts'
import { decodeAttribute, escapeAttribute } from './entities.ts'
import { type HtmlToken, type RawAttribute, tokenize } from './tokenizer.ts'

/** Elements kept (their allowed attributes below). */
export const ALLOWED_ELEMENTS: ReadonlySet<string> = new Set([
  'a',
  'abbr',
  'b',
  'blockquote',
  'br',
  'caption',
  'code',
  'col',
  'colgroup',
  'dd',
  'del',
  'div',
  'dl',
  'dt',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'ins',
  'li',
  'ol',
  'p',
  'pre',
  's',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
])

/** Elements removed together with everything inside them. */
export const DROPPED_SUBTREES: ReadonlySet<string> = new Set([
  'svg',
  'math',
  'template',
  'object',
  'applet',
  'select',
  'head',
  'frameset',
  'audio',
  'video',
  'canvas',
])

/** Elements that never have content (so they never open a subtree). */
export const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'frame',
  'hr',
  'img',
  'input',
  'keygen',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

/** The prefix given to every class name (see {@link classNames}). */
export const CLASS_PREFIX = 'mt-'

/**
 * Class names, each prefixed with {@link CLASS_PREFIX}. The rendered mail has no style sheet of
 * its own (`<style>` is removed), so a class could only match a style of the mail client's own
 * page (a webmail's buttons or banners); prefixed, it matches none, and still serves as a hook
 * for an app's own wrapper. A name that already has the prefix keeps it (sanitising twice gives
 * the same result).
 */
function classNames(value: string): string | undefined {
  const names = value.split(/[ \t\n\f\r]+/).filter((name) => name !== '')
  if (names.length === 0 || names.length > 20) return undefined
  if (!names.every((name) => /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name))) return undefined
  return names.map((name) => (name.startsWith(CLASS_PREFIX) ? name : CLASS_PREFIX + name)).join(' ')
}

/**
 * Attribute rules: a value check returning the value to write, or `undefined` to remove it.
 * `allowHttp` is the app's `allowHttp` setting (only URL rules read it).
 */
type AttributeRule = (value: string, allowHttp: boolean) => string | undefined

const DIMENSION = /^[0-9]{1,4}%?$/
const WHOLE = /^[0-9]{1,4}$/

const GLOBAL_ATTRIBUTES: Readonly<Record<string, AttributeRule>> = Object.freeze({
  class: classNames,
  title: (value) => (value.length <= 500 ? value : undefined),
  dir: (value) => (/^(?:ltr|rtl|auto)$/i.test(value) ? value.toLowerCase() : undefined),
  lang: (value) => (/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8}){0,3}$/.test(value) ? value : undefined),
  align: (value) =>
    /^(?:left|right|center|justify)$/i.test(value) ? value.toLowerCase() : undefined,
  valign: (value) =>
    /^(?:top|middle|bottom|baseline)$/i.test(value) ? value.toLowerCase() : undefined,
  width: (value) => (DIMENSION.test(value) ? value : undefined),
  height: (value) => (DIMENSION.test(value) ? value : undefined),
  bgcolor: (value) => (/^(?:#[0-9a-fA-F]{3,8}|[A-Za-z]{1,20})$/.test(value) ? value : undefined),
  border: (value) => (WHOLE.test(value) ? value : undefined),
  cellpadding: (value) => (WHOLE.test(value) ? value : undefined),
  cellspacing: (value) => (WHOLE.test(value) ? value : undefined),
  colspan: (value) => (WHOLE.test(value) ? value : undefined),
  rowspan: (value) => (WHOLE.test(value) ? value : undefined),
})

const ELEMENT_ATTRIBUTES: Readonly<Record<string, Readonly<Record<string, AttributeRule>>>> =
  Object.freeze({
    a: {
      href: (value, allowHttp) =>
        safeUrl(value, allowHttp ? LINK_SCHEMES_WITH_HTTP : LINK_SCHEMES, true),
      target: (value) => (value.toLowerCase() === '_blank' ? '_blank' : undefined),
    },
    img: {
      src: (value, allowHttp) =>
        safeUrl(value, allowHttp ? IMAGE_SCHEMES_WITH_HTTP : IMAGE_SCHEMES, false),
      alt: (value) => (value.length <= 500 ? value : undefined),
    },
  })

/**
 * URL schemes of links and images. `http:` only with the app's `allowHttp` (RFC-0036 Q6): a link
 * in plain HTTP can be rewritten on the way, and mail clients flag it.
 */
export const LINK_SCHEMES: ReadonlySet<string> = new Set(['https', 'mailto'])
export const IMAGE_SCHEMES: ReadonlySet<string> = new Set(['https', 'cid'])
export const LINK_SCHEMES_WITH_HTTP: ReadonlySet<string> = new Set([...LINK_SCHEMES, 'http'])
export const IMAGE_SCHEMES_WITH_HTTP: ReadonlySet<string> = new Set([...IMAGE_SCHEMES, 'http'])

/**
 * How to sanitise.
 *
 * @example
 * sanitizeHtml(html, { allowHttp: settings.allowHttp })
 */
export interface SanitizeOptions {
  /** Keep `http:` links and images (default `false`: removed and reported). */
  readonly allowHttp?: boolean
}

/** The longest URL kept. */
const MAX_URL = 2048

/**
 * The deepest nesting kept. Deeper elements are removed (and reported, so a save is refused):
 * real mail layouts nest a few dozen levels, and a bound keeps every end tag's search short.
 */
export const MAX_NESTING = 256

/** The most removed items reported. */
export const MAX_REMOVED = 20

/**
 * What {@link sanitizeHtml} returns: the rebuilt document and what was removed (`script`,
 * `img@onerror`, `a@href`, `comment`, `style`…; deduplicated, at most {@link MAX_REMOVED}).
 */
export interface SanitizeResult {
  readonly html: string
  readonly removed: readonly string[]
}

/**
 * Sanitise HTML (see the module docs).
 *
 * @example
 * sanitizeHtml('<p onclick="x()">Hi<script>alert(1)</script></p>')
 * // { html: '<p>Hi</p>', removed: ['p@onclick', 'script'] }
 */
export function sanitizeHtml(input: string, options: SanitizeOptions = {}): SanitizeResult {
  const allowHttp = options.allowHttp === true
  const out: string[] = []
  const removed = new Set<string>()
  const remove = (item: string): void => {
    if (removed.size < MAX_REMOVED) removed.add(item)
  }
  const stack: OpenStack = { names: [], counts: new Map() }
  // While inside a dropped subtree: its name and how many same-named elements are open in it.
  let dropping: { readonly name: string; depth: number } | undefined
  for (const token of tokenize(input)) {
    if (dropping !== undefined) {
      if (token.type === 'start' && token.name === dropping.name && !VOID_ELEMENTS.has(token.name))
        dropping.depth++
      else if (token.type === 'end' && token.name === dropping.name) {
        dropping.depth--
        if (dropping.depth === 0) dropping = undefined
      }
      continue
    }
    switch (token.type) {
      case 'text': {
        // Invisible characters spoof text (a right-to-left override flips a file name): removed,
        // whether written as characters or as references, and reported.
        const { text, dropped } = escapeVisibleText(token.raw)
        if (dropped) remove('invisible characters')
        out.push(text)
        break
      }
      case 'comment':
        remove('comment')
        break
      case 'rawtext':
        break
      case 'start':
        handleStart(token, out, stack, remove, allowHttp, (name) => {
          dropping = { name, depth: 1 }
        })
        break
      case 'end':
        handleEnd(token.name, out, stack)
        break
    }
  }
  for (let index = stack.names.length - 1; index >= 0; index--) out.push(`</${stack.names[index]}>`)
  return { html: out.join(''), removed: [...removed] }
}

/**
 * The open elements, and how many of each name are open: an end tag that closes nothing is
 * answered from the count in O(1) instead of searching the whole stack.
 */
interface OpenStack {
  readonly names: string[]
  readonly counts: Map<string, number>
}

function handleStart(
  token: Extract<HtmlToken, { type: 'start' }>,
  out: string[],
  stack: OpenStack,
  remove: (item: string) => void,
  allowHttp: boolean,
  drop: (name: string) => void,
): void {
  const name = token.name
  if (!ALLOWED_ELEMENTS.has(name)) {
    remove(itemName(name))
    if (DROPPED_SUBTREES.has(name) && !VOID_ELEMENTS.has(name)) drop(name)
    // Raw-text elements (script, style…): the tokenizer already skipped their content.
    return
  }
  const isVoid = VOID_ELEMENTS.has(name)
  if (!isVoid && stack.names.length >= MAX_NESTING) {
    remove(`elements nested deeper than ${MAX_NESTING}`)
    return
  }
  let tag = `<${name}`
  let blank = false
  for (const attribute of token.attrs) {
    const kept = keepAttribute(name, attribute, allowHttp)
    if (kept === undefined) {
      remove(`${itemName(name)}@${itemName(attribute.name)}`)
      continue
    }
    if (attribute.name === 'target') blank = true
    tag += ` ${attribute.name}="${escapeAttribute(kept)}"`
  }
  // A link opening a new window must not get a handle on the opener.
  if (blank) tag += ' rel="noopener noreferrer"'
  out.push(`${tag}>`)
  if (!isVoid) {
    stack.names.push(name)
    stack.counts.set(name, (stack.counts.get(name) ?? 0) + 1)
  }
}

function handleEnd(name: string, out: string[], stack: OpenStack): void {
  if (!ALLOWED_ELEMENTS.has(name) || VOID_ELEMENTS.has(name)) return
  // Closes nothing: dropped in O(1). Not reported: the save check renders every branch at once,
  // so a closing tag wrapped in {{^flag}} legitimately closes nothing there.
  if ((stack.counts.get(name) ?? 0) === 0) return
  // The stack is at most MAX_NESTING deep; every element popped here is closed exactly once.
  for (;;) {
    const top = stack.names.pop()
    if (top === undefined) return
    stack.counts.set(top, (stack.counts.get(top) ?? 1) - 1)
    out.push(`</${top}>`)
    if (top === name) return
  }
}

/** The value to write for an attribute, or `undefined` to remove it. */
function keepAttribute(
  element: string,
  attribute: RawAttribute,
  allowHttp: boolean,
): string | undefined {
  const value = decodeAttribute(attribute.value)
  if (value === undefined || hasInvisible(value)) return undefined
  if (attribute.name === 'style') {
    const result = sanitizeStyle(value)
    return result.dropped > 0 || result.style === '' ? undefined : result.style
  }
  const own = ELEMENT_ATTRIBUTES[element]
  const rule =
    own !== undefined && Object.hasOwn(own, attribute.name)
      ? own[attribute.name]
      : Object.hasOwn(GLOBAL_ATTRIBUTES, attribute.name)
        ? GLOBAL_ATTRIBUTES[attribute.name]
        : undefined
  return rule === undefined ? undefined : rule(value.replaceAll('\u0000', ''), allowHttp)
}

/**
 * A URL attribute's value if it is absolute with an allowed scheme (or, for links, a `#fragment`).
 * Tabs and newlines anywhere and control characters or spaces at either end are removed first,
 * as URL parsers do; any other control character refuses it.
 *
 * @example
 * safeUrl(' java\tscript:alert(1)', LINK_SCHEMES, true) // undefined
 */
export function safeUrl(
  raw: string,
  schemes: ReadonlySet<string>,
  fragments: boolean,
): string | undefined {
  // Refused before any regex: a long run of spaces would make the trim below costly.
  if (raw.length > MAX_URL * 2) return undefined
  const value = trimControl(raw.replace(/[\t\n\r]/g, ''))
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
  if (value === '' || value.length > MAX_URL || /[\u0000-\u001f\u007f]/.test(value))
    return undefined
  if (value.startsWith('#')) return fragments ? value : undefined
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(value)?.[1]?.toLowerCase()
  if (scheme === undefined || !schemes.has(scheme)) return undefined
  if (scheme === 'http' || scheme === 'https') {
    try {
      if (new URL(value).hostname === '') return undefined
    } catch {
      return undefined
    }
  }
  return value
}

/** Remove C0 controls and spaces from both ends (a loop: a regex here backtracks on long runs). */
function trimControl(value: string): string {
  let start = 0
  let end = value.length
  while (start < end && value.charCodeAt(start) <= 0x20) start++
  while (end > start && value.charCodeAt(end - 1) <= 0x20) end--
  return value.slice(start, end)
}

/**
 * Named references to invisible characters (HTML's names for U+200B and U+2060–U+2063; case
 * matters). Other named references decode to visible characters or to marks scripts need.
 */
const INVISIBLE_NAMED: ReadonlySet<string> = new Set([
  'ZeroWidthSpace',
  'NegativeVeryThinSpace',
  'NegativeThinSpace',
  'NegativeMediumSpace',
  'NegativeThickSpace',
  'NoBreak',
  'af',
  'ApplyFunction',
  'it',
  'InvisibleTimes',
  'ic',
  'InvisibleComma',
])

/**
 * One token of a text node, left to right: a well-formed reference, a bare `&`, a character to
 * escape, or an invisible character. Bounded quantifiers only (linear).
 */
const TEXT_TOKEN = new RegExp(
  `&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));|[&<>\\u0000]|[${INVISIBLE_CLASS}]`,
  'gu',
)

/**
 * Escape a text node and drop invisible characters, raw or written as references, in **one**
 * left-to-right pass over the input: every `&` is decided where it stands in the input (a kept
 * reference, or `&amp;`), `<` and `>` are escaped and NUL is removed. A well-formed reference
 * stays (`&eacute;` and `&#8364;` stay readable; in text it decodes to text, never to markup).
 * Dropping something can never join a `&` with the text after it into a new reference
 * (`&&#x202E;#x202E;` stays harmless).
 *
 * @example
 * escapeVisibleText('a&#x202E;b & c') // { text: 'ab &amp; c', dropped: true }
 */
export function escapeVisibleText(raw: string): {
  readonly text: string
  readonly dropped: boolean
} {
  let dropped = false
  const text = raw.replace(TEXT_TOKEN, (token, decimal, hex, name) => {
    switch (token) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '\u0000':
        return ''
    }
    if (!token.startsWith('&')) {
      dropped = true
      return ''
    }
    const invisible =
      typeof name === 'string'
        ? INVISIBLE_NAMED.has(name)
        : (() => {
            const code = typeof hex === 'string' ? Number.parseInt(hex, 16) : Number(decimal)
            return code <= 0x10ffff && hasInvisible(String.fromCodePoint(code))
          })()
    if (invisible) dropped = true
    return invisible ? '' : token
  })
  return { text, dropped }
}

/** A name for the removed list: our identifier pattern, else `other` (never raw input). */
function itemName(name: string): string {
  return /^[a-z][a-z0-9-]{0,31}$/.test(name) ? name : 'other'
}
