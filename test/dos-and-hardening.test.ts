/**
 * Regression tests for whole classes of problems found in the security review: work that grows
 * faster than the input (nested lists, end tags, comments, URL trimming), unbounded storage by
 * invented locales, links whose host a value decides, `html` values in attributes, invisible
 * characters, echoed request keys, and the compile cache's safety.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { CompileCache } from '../src/compile-cache.ts'
import { compileParts, renderCompiled, SubjectError } from '../src/compose.ts'
import { defineMailTemplate } from '../src/definition.ts'
import { MAX_NESTING, safeUrl, sanitizeHtml } from '../src/html/sanitize.ts'
import { tokenize } from '../src/html/tokenizer.ts'
import { checkPreview, checkSave, checkTest } from '../src/input.ts'
import { checkTemplate } from '../src/template/check.ts'
import { parseTemplate } from '../src/template/parse.ts'
import { MAX_RENDER_STEPS, RenderError, renderNodes } from '../src/template/render.ts'
import { checkData, type Variables } from '../src/variables.ts'

const VARS = {
  name: { kind: 'text', sample: 'Ada' },
  link: { kind: 'url', sample: 'https://example.com/start' },
  banner: { kind: 'html', sample: '<b>new</b>' },
  flag: { kind: 'boolean', sample: true },
  items: { kind: 'list', fields: { title: { kind: 'text', sample: 'Book' } } },
  others: { kind: 'list', fields: { label: { kind: 'text', sample: 'x' } } },
} as const satisfies Variables

const LIMITS = { maxTemplateBytes: 100_000, maxRenderedBytes: 1_000_000 }

function codes(html: string, subject = 'Hi'): string[] {
  const result = compileParts(VARS, { subject, html }, LIMITS)
  return result.ok ? [] : result.issues.map((item) => item.code)
}

function nodes(source: string) {
  const parsed = parseTemplate(source)
  if (!parsed.ok) throw new Error(parsed.problem.code)
  return parsed.nodes
}

/** Time one call, in milliseconds. */
function timed(run: () => unknown): number {
  const started = performance.now()
  run()
  return performance.now() - started
}

describe('nested lists (exponential rendering)', () => {
  it('refuses a list section inside any list section, the same list or another', () => {
    const nested = (depth: number) => `${'{{#items}}'.repeat(depth)}x${'{{/items}}'.repeat(depth)}`
    for (const depth of [2, 3, 6, 8])
      expect(
        checkTemplate(nodes(nested(depth)), nested(depth), VARS, 'html').map((p) => p.code),
      ).toContain('nested_list')
    expect(codes('{{#items}}{{#others}}{{ label }}{{/others}}{{/items}}')).toEqual(['nested_list'])
    expect(codes('{{#items}}{{#flag}}{{#items}}x{{/items}}{{/flag}}{{/items}}')).toEqual([
      'nested_list',
    ])
    expect(
      codes('<p>hi</p>{{#items}}{{#items}}{{#items}}{{/items}}{{/items}}{{/items}}'),
    ).toContain('nested_list')
  })

  it('still allows lists side by side, an inverted list inside a list, and a list inside a yes/no', () => {
    expect(codes('{{#items}}{{ title }}{{/items}}{{#others}}{{ label }}{{/others}}')).toEqual([])
    expect(codes('{{#items}}{{ title }}{{^others}}none{{/others}}{{/items}}')).toEqual([])
    expect(codes('{{#flag}}{{#items}}{{ title }}{{/items}}{{/flag}}')).toEqual([])
  })

  it('bounds the work of any render, even of a tree the check never saw', () => {
    const tree = nodes(`${'{{#items}}'.repeat(6)}${'{{/items}}'.repeat(6)}`)
    const data = checkData(
      { items: VARS.items },
      { items: Array.from({ length: 30 }, () => ({ title: 't' })) },
      1_000,
    )
    if (!data.ok) throw new Error('data')
    // Deterministic, not timed: the budget stops the walk at a fixed number of node visits
    // (30^6 visits without it), whatever the machine's speed.
    let error: unknown
    try {
      renderNodes(tree, data.data, { mode: 'html', maxBytes: 1_000_000 })
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(RenderError)
    expect((error as RenderError).code).toBe('render_too_large')
    // Room for a checked template: the default 200 list items × a few thousand nodes.
    expect(MAX_RENDER_STEPS).toBeGreaterThanOrEqual(200 * 4_000)
  })
})

describe('the sanitiser stays linear', () => {
  it('end tags that close nothing: dropped in constant time each, and reported', () => {
    const input = `${'<b>'.repeat(6_000)}${'</i>'.repeat(6_000)}`
    let result: ReturnType<typeof sanitizeHtml> | undefined
    expect(timed(() => (result = sanitizeHtml(input)))).toBeLessThan(2_000)
    expect(result?.removed).toEqual(
      expect.arrayContaining(['</i>', `elements nested deeper than ${MAX_NESTING}`]),
    )
    expect(sanitizeHtml('<p>x</p></p>').removed).toEqual(['</p>'])
    expect(sanitizeHtml('<p>x</p></p>').html).toBe('<p>x</p>')
    // A save with such markup is refused, so it can never be multiplied by a list at send time.
    expect(codes(`{{#items}}${'<b>'.repeat(300)}${'</i>'.repeat(300)}{{/items}}`)).toContain(
      'unsafe_html',
    )
  })

  it('caps nesting, keeping the text, and closes every opened element once', () => {
    const deep = sanitizeHtml(
      `${'<div>'.repeat(MAX_NESTING + 10)}x${'</div>'.repeat(MAX_NESTING + 10)}`,
    )
    expect(deep.html).toBe(`${'<div>'.repeat(MAX_NESTING)}x${'</div>'.repeat(MAX_NESTING)}`)
    expect(sanitizeHtml('<b><i>x</b>y</i>').html).toBe('<b><i>x</i></b>y')
    expect(sanitizeHtml('<ul><li>a<li>b</ul>').html).toBe('<ul><li>a<li>b</li></li></ul>')
  })

  it('closed comments of either ending are found in one pass', () => {
    expect(timed(() => tokenize(`<p>x</p>${'<!-- -->'.repeat(50_000)}`))).toBeLessThan(2_000)
    expect(timed(() => tokenize(`<p>x</p>${'<!-- --!>'.repeat(50_000)}`))).toBeLessThan(2_000)
    expect(timed(() => tokenize(`${'<!-- - -- -'.repeat(20_000)}`))).toBeLessThan(2_000)
    expect(tokenize('<!-- a --!><p>x</p><!-- b -->').map((token) => token.type)).toEqual([
      'comment',
      'start',
      'text',
      'end',
      'comment',
    ])
    expect(tokenize('<!-- a -- b -->x').map((token) => token.type)).toEqual(['comment', 'text'])
    expect(tokenize('<!-- open').map((token) => token.type)).toEqual(['comment'])
  })

  it('URL attributes with long runs of spaces are refused before any regex', () => {
    const value = `https://example.com/a${' '.repeat(60_000)}b`
    expect(timed(() => sanitizeHtml(`<a href="${value}">x</a>`))).toBeLessThan(1_000)
    expect(safeUrl(value, new Set(['https']), true)).toBeUndefined()
    expect(
      safeUrl(`${' '.repeat(100)}https://example.com/${' '.repeat(100)}`, new Set(['https']), true),
    ).toBe('https://example.com/')
    expect(safeUrl('\u0000\u0001 https://example.com/ \u001f', new Set(['https']), true)).toBe(
      'https://example.com/',
    )
  })

  it('every hostile shape of a given size sanitises in bounded time (fuzz)', () => {
    const shapes = fc.constantFrom(
      '<b>',
      '</i>',
      '<!--',
      '-->',
      '--!>',
      '<a href="',
      ' ',
      '<div>',
      '</div>',
      '"',
      '&#',
      '<p title=',
    )
    fc.assert(
      fc.property(fc.array(shapes, { minLength: 1, maxLength: 20 }), (parts) => {
        const input = parts.join('').repeat(Math.ceil(20_000 / parts.join('').length))
        expect(timed(() => sanitizeHtml(input))).toBeLessThan(1_500)
      }),
      { numRuns: 30 },
    )
  })
})

describe('placeholders in links and attributes', () => {
  it('needs a literal host before a placeholder in an http(s) link', () => {
    expect(codes('<a href="https:{{ name }}">x</a>')).toEqual(['url_placeholder'])
    expect(codes('<a href="https://{{ name }}">x</a>')).toEqual(['url_placeholder'])
    expect(codes('<a href="https://example.com{{ name }}">x</a>')).toEqual(['url_placeholder'])
    expect(codes('<a href="http://example.com:{{ name }}/">x</a>')).toEqual(['url_placeholder'])
    expect(codes('<a href="https://example.com/{{ name }}">x</a>')).toEqual([])
    expect(codes('<a href="https://example.com?q={{ name }}">x</a>')).toEqual([])
    expect(codes('<a href="https://example.com#{{ name }}">x</a>')).toEqual([])
    expect(codes('<a href="{{ link }}">x</a>')).toEqual([])
    expect(codes('<a href="mailto:{{ name }}">x</a>')).toEqual([])
    expect(codes('<img src="cid:{{ name }}">')).toEqual([])
    expect(codes('<a href="#{{ name }}">x</a>')).toEqual([])
  })

  it('refuses an html variable inside any attribute, naming it', () => {
    const result = compileParts(
      VARS,
      { subject: 'Hi', html: '<p title="{{ banner }}">x</p>' },
      LIMITS,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.issues.map((item) => item.code)).toEqual(['html_in_attribute'])
      expect(result.issues[0]?.message).toContain('banner')
    }
    expect(codes('<a href="https://x/" title="a {{ banner }}">x</a>')).toEqual([
      'html_in_attribute',
    ])
    expect(codes('<p>{{ banner }}</p>')).toEqual([])
  })
})

describe('invisible characters that spoof text', () => {
  it.each(['\u200b', '\u202a', '\u202e', '\u2066', '\u2069', '\ufeff'])(
    'refuses U+%s in the subject and the body',
    (char) => {
      expect(codes('<p>x</p>', `Hi ${char}there`)).toEqual(['invalid_characters'])
      expect(codes(`<p>x${char}</p>`)).toEqual(['invalid_characters'])
    },
  )

  it('keeps the direction marks and joiners real scripts need', () => {
    for (const char of ['\u200c', '\u200d', '\u200e', '\u200f'])
      expect(codes(`<p>x${char}y</p>`, `Hi ${char}there`)).toEqual([])
  })

  it('refuses a value that would put an override into the rendered subject', () => {
    const definition = defineMailTemplate({
      key: 'x.subject',
      variables: { name: VARS.name },
      defaults: { en: { subject: 'Hi {{ name }}', html: '<p>x</p>' } },
    })
    const template = definition.defaults.get('en')
    if (template === undefined) throw new Error('default')
    const data = (name: string) => {
      const checked = checkData({ name: VARS.name }, { name }, 10)
      if (!checked.ok) throw new Error('data')
      return checked.data
    }
    expect(() => renderCompiled(template, data('evil\u202egnp.exe'), LIMITS)).toThrow(SubjectError)
    expect(renderCompiled(template, data('\u05e9\u05dc\u05d5\u05dd\u200f'), LIMITS).subject).toBe(
      'Hi \u05e9\u05dc\u05d5\u05dd\u200f',
    )
  })
})

describe('request keys in validation issues', () => {
  it('echoes only identifier-like keys', () => {
    const issues = (run: () => unknown): unknown[] => {
      try {
        run()
      } catch (error) {
        return (error as { issues: unknown[] }).issues
      }
      return []
    }
    expect(issues(() => checkSave({ subject: 'x', html: 'y', tenant_id: 1 }))).toEqual([
      expect.objectContaining({ path: ['tenant_id'], field: 'tenant_id', code: 'unknown_key' }),
    ])
    for (const key of ['<img src=x onerror=alert(1)>', 'a.b', 'a b', 'x'.repeat(65), '\u202e'])
      expect(issues(() => checkPreview({ [key]: 1 }))).toEqual([
        expect.objectContaining({ path: [], field: '', code: 'unknown_key' }),
      ])
  })
})

describe('the test recipient is normalised before the policy sees it', () => {
  it('lower-cases the domain and encodes it in punycode', () => {
    expect(checkTest({ to: 'Ada@Example.COM' }).to).toBe('Ada@example.com')
    expect(checkTest({ to: 'ada@exämple.com' }).to).toBe('ada@xn--exmple-cua.com')
    expect(() => checkTest({ to: 'ada@' })).toThrow()
    expect(() => checkTest({ to: 'ada@exa mple.com' })).toThrow()
  })
})

describe('CompileCache', () => {
  const definition = defineMailTemplate({
    key: 'x.cache',
    variables: { name: VARS.name },
    defaults: { en: { subject: 'Hi', html: '<p>x</p>' } },
  })
  const other = defineMailTemplate({
    key: 'x.cache',
    variables: {},
    defaults: { en: { subject: 'Hi', html: '<p>x</p>' } },
  })
  const parts = { subject: 'Hi {{ name }}', html: '<p>{{ name }}</p>', text: null }

  it('reuses an entry only for the same definition and the same stored parts', () => {
    const cache = new CompileCache(LIMITS, 2)
    const first = cache.compile(definition, '1', parts)
    expect(first).toBeDefined()
    expect(cache.compile(definition, '1', { ...parts })).toBe(first)
    // The same row id with other parts (a reused id) or another definition compiles again.
    expect(cache.compile(definition, '1', { ...parts, subject: 'Bye {{ name }}' })).not.toBe(first)
    expect(cache.compile(other, '1', parts)).toBeUndefined()
    expect(cache.size).toBe(0)
  })

  it('never caches a version that fails, and evicts the least recently used', () => {
    const cache = new CompileCache(LIMITS, 2)
    expect(
      cache.compile(definition, '9', { subject: 'Hi', html: '<script>x</script>', text: null }),
    ).toBeUndefined()
    expect(cache.size).toBe(0)
    const a = cache.compile(definition, '1', parts)
    cache.compile(definition, '2', parts)
    cache.compile(definition, '1', parts)
    cache.compile(definition, '3', parts)
    expect(cache.size).toBe(2)
    expect(cache.compile(definition, '1', parts)).toBe(a)
  })
})
