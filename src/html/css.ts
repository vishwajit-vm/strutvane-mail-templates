/**
 * The `style` attribute sanitiser: known properties only, values from a small character set, no
 * way to load anything or run anything (RFC-0036 §5).
 *
 * Mail clients rely on inline styles, so `style` is allowed, but CSS can fetch URLs (`url(`,
 * `image-set(`, `@import`), run code in old engines (`expression(`, `behavior`, `-moz-binding`)
 * and overlay content (`position`, negative margins or indents that pull text over other text or
 * off the edge). A declaration that breaks a rule is dropped and reported; the others are rebuilt
 * as `property: value;`.
 *
 * @module
 */

/** CSS properties a style may set. */
export const CSS_PROPERTIES: ReadonlySet<string> = new Set([
  'color',
  'background',
  'background-color',
  'font',
  'font-family',
  'font-size',
  'font-style',
  'font-variant',
  'font-weight',
  'line-height',
  'letter-spacing',
  'word-spacing',
  'text-align',
  'text-decoration',
  'text-indent',
  'text-transform',
  'vertical-align',
  'white-space',
  'word-break',
  'word-wrap',
  'overflow-wrap',
  'direction',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'border',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-color',
  'border-style',
  'border-width',
  'border-radius',
  'border-collapse',
  'border-spacing',
  'width',
  'height',
  'max-width',
  'min-width',
  'max-height',
  'min-height',
  'display',
  'table-layout',
  'list-style-type',
  'opacity',
])

/** Properties whose negative values move text over other text or off the edge. */
const SHIFTING: ReadonlySet<string> = new Set([
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'text-indent',
  'letter-spacing',
  'word-spacing',
])

/** Functions a value may call. */
const FUNCTIONS: ReadonlySet<string> = new Set([
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'calc',
  'min',
  'max',
  'clamp',
])

/** The characters a value may contain. */
const VALUE_CHARACTERS = /^[A-Za-z0-9 #%.,'"()+\-/!]*$/

/** The longest value. */
const MAX_VALUE = 300

/** The result of {@link sanitizeStyle}: the rebuilt style and the number of dropped declarations. */
export interface StyleResult {
  readonly style: string
  readonly dropped: number
}

/**
 * Sanitise a decoded `style` value.
 *
 * @example
 * sanitizeStyle('color: red; background: url(x)') // { style: 'color: red;', dropped: 1 }
 */
export function sanitizeStyle(value: string): StyleResult {
  const kept: string[] = []
  let dropped = 0
  for (const declaration of splitDeclarations(value)) {
    if (declaration.trim() === '') continue
    const rebuilt = checkDeclaration(declaration)
    if (rebuilt === undefined) dropped++
    else kept.push(rebuilt)
  }
  return { style: kept.join(' '), dropped }
}

/** Split on `;` outside quotes. An unbalanced quote makes the rest one (invalid) declaration. */
function splitDeclarations(value: string): string[] {
  const parts: string[] = []
  let quote: string | undefined
  let start = 0
  for (let index = 0; index < value.length; index++) {
    const char = value.charAt(index)
    if (quote !== undefined) {
      if (char === quote) quote = undefined
    } else if (char === '"' || char === "'") quote = char
    else if (char === ';') {
      parts.push(value.slice(start, index))
      start = index + 1
    }
  }
  parts.push(value.slice(start))
  return parts
}

function checkDeclaration(declaration: string): string | undefined {
  const colon = declaration.indexOf(':')
  if (colon === -1) return undefined
  const property = declaration.slice(0, colon).trim().toLowerCase()
  const value = declaration.slice(colon + 1).trim()
  if (!CSS_PROPERTIES.has(property)) return undefined
  if (value === '' || value.length > MAX_VALUE || !VALUE_CHARACTERS.test(value)) return undefined
  if (!balancedQuotes(value) || !balancedParentheses(value)) return undefined
  // No negative lengths. Where a negative value would move text (margins, indent, spacing), a `-`
  // may only join two letters, so calc(0px - 40px) is refused too; elsewhere a negative number
  // is refused and calc(100% - 4px) stays (a negative width or padding is invalid CSS anyway).
  const minus = SHIFTING.has(property) ? /(?<![A-Za-z])-|-(?![A-Za-z])/ : /(?:^|[\s,(/*])-[0-9.]/
  if (minus.test(value)) return undefined
  // Quotes only for font names.
  if (
    (value.includes('"') || value.includes("'")) &&
    property !== 'font-family' &&
    property !== 'font'
  )
    return undefined
  for (const match of value.toLowerCase().matchAll(/([a-z-]*)\(/g)) {
    if (!FUNCTIONS.has(match[1] ?? '')) return undefined
  }
  return `${property}: ${value};`
}

function balancedQuotes(value: string): boolean {
  let quote: string | undefined
  for (const char of value) {
    if (quote !== undefined) {
      if (char === quote) quote = undefined
    } else if (char === '"' || char === "'") quote = char
  }
  return quote === undefined
}

function balancedParentheses(value: string): boolean {
  let depth = 0
  for (const char of value) {
    if (char === '(') depth++
    else if (char === ')') {
      depth--
      if (depth < 0) return false
    }
  }
  return depth === 0
}
