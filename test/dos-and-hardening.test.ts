/**
 * Regression tests for whole classes of problems found in the security review: work that grows
 * faster than the input (nested lists, end tags, comments, URL trimming), unbounded storage by
 * invented locales, links whose host a value decides, `html` values in attributes, invisible
 * characters, echoed request keys, and the compile cache's safety.
 */
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { CompileCache } from '../src/compile-cache.ts'
import { compileParts, renderCompiled, SubjectError } from '../src/compose.ts'
import { defineMailTemplate } from '../src/definition.ts'
import { MAX_NESTING, safeUrl, sanitizeHtml } from '../src/html/sanitize.ts'
import { tokenize } from '../src/html/tokenizer.ts'
import { checkPreview, checkSave, checkTest } from '../src/input.ts'
import { checkTemplate } from '../src/template/check.ts'
import { parseTemplate } from '../src/template/parse.ts'
import { estimateSteps, RenderError, renderBudget, renderNodes } from '../src/template/render.ts'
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

/** Checked data with one name. */
function checkedName() {
  const checked = checkData({ name: VARS.name }, { name: 'Ada' }, 10)
  if (!checked.ok) throw new Error('data')
  return checked.data
}

/** Time one call, in milliseconds. */
function timed(run: () => unknown): number {
  const started = performance.now()
  run()
  return performance.now() - started
}

describe('the template parser is linear and refuses deep or long input early', () => {
  const big = { maxTemplateBytes: 1_000_000, maxRenderedBytes: 1_000_000 }
  const adversarial: readonly [string, string][] = [
    ['open sections', '{{#items}}'.repeat(100_000)],
    ['open inverted sections', '{{^flag}}'.repeat(100_000)],
    ['nested single braces', `${'{'.repeat(300_000)}x${'}'.repeat(300_000)}`],
    ['unclosed tags', '{{'.repeat(300_000)],
    ['brace soup', '{{{'.repeat(100_000) + '}}}'.repeat(100_000)],
    ['message-format-like nesting', `${'{a, select, x {'.repeat(30_000)}y${'}}'.repeat(30_000)}`],
    ['many tags', '{{ name }}'.repeat(100_000)],
  ]

  it.each(adversarial)('%s: refused well under a second, in every part', (_name, source) => {
    const started = performance.now()
    const parsed = parseTemplate(source)
    const result = compileParts(
      VARS,
      { subject: source.slice(0, 200), html: source, text: source },
      big,
    )
    const elapsed = performance.now() - started
    expect(result.ok).toBe(false)
    expect(elapsed).toBeLessThan(1_000)
    if (!parsed.ok)
      expect([
        'too_deep',
        'too_many_tags',
        'unclosed_tag',
        'invalid_tag',
        'unclosed_section',
      ]).toContain(parsed.problem.code)
  })
})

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
  })

  it('shares one budget across the parts of a mail and counts every list item', () => {
    const data = checkData(
      { items: VARS.items },
      { items: Array.from({ length: 10_000 }, () => ({ title: 't' })) },
      10_000,
    )
    if (!data.ok) throw new Error('data')
    // Empty sections write nothing and visit no child: only the item iterations cost.
    const empty = nodes('{{#items}}{{/items}}'.repeat(30))
    expect(() => renderNodes(empty, data.data, { mode: 'html', maxBytes: 1_000_000 })).toThrow(
      RenderError,
    )
    const budget = renderBudget(100)
    renderNodes(nodes('a{{ name }}'), checkedName(), { mode: 'text', maxBytes: 100, budget })
    expect(budget.remaining).toBe(98)
    expect(() =>
      renderNodes(nodes('x'), checkedName(), {
        mode: 'text',
        maxBytes: 100,
        budget: renderBudget(0),
      }),
    ).toThrow(RenderError)
  })

  it('refuses at save time a template whose worst case would exceed the budget', () => {
    const inList = (count: number) => `{{#items}}${'<b>{{ title }}</b>'.repeat(count)}{{/items}}`
    // Adjacent text merges (`</b><b>`), so each repeat is 2 nodes: 200 items × (1 + 2 × count)
    // steps, so about 600 repeats fit in 250,000.
    expect(codes(inList(100))).toEqual([])
    expect(codes(inList(700))).toEqual(['too_much_work'])
    const result = compileParts(
      VARS,
      { subject: 'Hi', html: inList(100) },
      { ...LIMITS, maxListItems: 5_000 },
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.issues[0]?.message).toContain('5,000 items')
    const subject = compileParts(
      VARS,
      { subject: `{{#items}}${'{{ title }}'.repeat(400)}{{/items}}`, html: '<p>x</p>' },
      LIMITS,
    )
    expect(subject.ok ? [] : subject.issues.map((item) => item.field)).toEqual(['subject'])
    expect(estimateSteps(nodes('{{#items}}{{ title }}{{/items}}x'), VARS, 10)).toBe(1 + 10 * 2 + 1)
    expect(estimateSteps(nodes('{{^items}}none{{/items}}{{#flag}}y{{/flag}}'), VARS, 10)).toBe(4)
  })
})

// Timings are wall-clock under a loaded gate, so the bounds are generous: each input is sized so
// the quadratic code these tests guard against took tens of seconds or more on it.
describe('the sanitiser stays linear', () => {
  it('end tags that close nothing: dropped in constant time each', () => {
    const input = `${'<b>'.repeat(30_000)}${'</i>'.repeat(30_000)}`
    let result: ReturnType<typeof sanitizeHtml> | undefined
    expect(timed(() => (result = sanitizeHtml(input)))).toBeLessThan(10_000)
    expect(result?.removed).toEqual([`elements nested deeper than ${MAX_NESTING}`])
    expect(sanitizeHtml('<p>x</p></p>')).toEqual({ html: '<p>x</p>', removed: [] })
    // Too deep is refused at save time; stray closing tags cost O(1) each at send time.
    expect(codes(`{{#items}}${'<b>'.repeat(300)}${'</i>'.repeat(30)}{{/items}}`)).toContain(
      'unsafe_html',
    )
  })

  it('accepts closing tags wrapped in the other branch of a yes/no', () => {
    expect(
      codes(
        '{{#flag}}<a href="https://x.example/">{{/flag}}{{^flag}}<span>{{/flag}}hi{{#flag}}</a>{{/flag}}{{^flag}}</span>{{/flag}}',
      ),
    ).toEqual([])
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
    expect(timed(() => tokenize(`<p>x</p>${'<!-- -->'.repeat(50_000)}`))).toBeLessThan(10_000)
    expect(timed(() => tokenize(`<p>x</p>${'<!-- --!>'.repeat(50_000)}`))).toBeLessThan(10_000)
    expect(timed(() => tokenize(`${'<!-- - -- -'.repeat(20_000)}`))).toBeLessThan(10_000)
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
    const value = `https://example.com/a${' '.repeat(200_000)}b`
    expect(timed(() => sanitizeHtml(`<a href="${value}">x</a>`))).toBeLessThan(10_000)
    expect(safeUrl(value, new Set(['https']), true)).toBeUndefined()
    expect(
      safeUrl(`${' '.repeat(100)}https://example.com/${' '.repeat(100)}`, new Set(['https']), true),
    ).toBe('https://example.com/')
    expect(safeUrl('\u0000\u0001 https://example.com/ \u001f', new Set(['https']), true)).toBe(
      'https://example.com/',
    )
  })

  it('every hostile shape of a given size sanitises in bounded time (fuzz)', async () => {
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
    await fc.assert(
      fc.property(fc.array(shapes, { minLength: 1, maxLength: 20 }), (parts) => {
        const input = parts.join('').repeat(Math.ceil(20_000 / parts.join('').length))
        expect(timed(() => sanitizeHtml(input))).toBeLessThan(5_000)
      }),
      { numRuns: 30 },
    )
  })
})

describe('placeholders in links and attributes', () => {
  it('reads the link as the sanitiser does: references decoded, backslashes and userinfo refused', () => {
    for (const href of [
      'https://good.example&#64;{{ name }}/x',
      'https://good.example&#x40;{{ name }}/x',
      'https://&#47;{{ name }}/x',
      'https://&sol;/{{ name }}/x',
      'https://\\/{{ name }}/x',
      'https://&#92;/{{ name }}/x',
      'https://good.example@x{{ name }}/x',
      'https://good.example&bogus;/{{ name }}',
      'https://good.example:{{ name }}/',
    ])
      expect(codes(`<a href="${href}">x</a>`), href).toEqual(['url_placeholder'])
    expect(codes('<a href="https://good.example:8443/{{ name }}">x</a>')).toEqual([])
    expect(codes('<a href="&#104;ttps://good.example/{{ name }}">x</a>')).toEqual([])
    expect(codes('<a href="ht&#9;tps://good.example/{{ name }}">x</a>')).toEqual([])
    expect(codes('<a href="https://good.example/a&amp;b={{ name }}">x</a>')).toEqual([])
  })

  it('resolves a placeholder’s kind in its scope (a list field shadows a top-level url)', () => {
    const shadow = {
      link: { kind: 'url', sample: 'https://example.com/' },
      items: { kind: 'list', fields: { link: { kind: 'text', sample: 'https://evil.example/' } } },
    } as const satisfies Variables
    const inItem = compileParts(
      shadow,
      { subject: 'Hi', html: '{{#items}}<a href="{{ link }}">x</a>{{/items}}' },
      LIMITS,
    )
    expect(inItem.ok ? [] : inItem.issues.map((item) => item.code)).toEqual(['url_placeholder'])
    const top = compileParts(
      shadow,
      { subject: 'Hi', html: '<a href="{{ link }}">x</a>{{^items}}{{/items}}' },
      LIMITS,
    )
    expect(top.ok).toBe(true)
  })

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
  it.each([
    ['061C', '\u061c'],
    ['115F', '\u115f'],
    ['180E', '\u180e'],
    ['200B', '\u200b'],
    ['202A', '\u202a'],
    ['202E', '\u202e'],
    ['2060', '\u2060'],
    ['2064', '\u2064'],
    ['2066', '\u2066'],
    ['2069', '\u2069'],
    ['3164', '\u3164'],
    ['FEFF', '\ufeff'],
    ['FFA0', '\uffa0'],
    ['FFF9', '\ufff9'],
    ['E0041', '\u{e0041}'],
  ])('refuses U+%s in the subject and the body', (_code, char) => {
    expect(codes('<p>x</p>', `Hi ${char}there`)).toEqual(['invalid_characters'])
    expect(codes(`<p>x${char}</p>`)).toEqual(['invalid_characters'])
  })

  it('keeps the direction marks and joiners real scripts need', () => {
    for (const char of ['\u200c', '\u200d', '\u200e', '\u200f'])
      expect(codes(`<p>x${char}y</p>`, `Hi ${char}there`)).toEqual([])
  })

  it('removes invisible characters a value brings into the rendered subject', () => {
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
    // A value's invisible characters are removed (a pasted name must not stop a mail); a line
    // break still refuses the send.
    expect(renderCompiled(template, data('evil\u202egnp.exe'), LIMITS).subject).toBe(
      'Hi evilgnp.exe',
    )
    expect(renderCompiled(template, data('\ufeffAda\u200b\u{e0041}'), LIMITS).subject).toBe(
      'Hi Ada',
    )
    expect(() => renderCompiled(template, data('Ada\r\nBcc: x@example.com'), LIMITS)).toThrow(
      SubjectError,
    )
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
    for (const key of [
      '<img src=x onerror=alert(1)>',
      'a.b',
      'a b',
      'x'.repeat(65),
      '\u202e',
      '__proto__',
      'constructor',
      'prototype',
    ])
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

  it('is bounded by size, skips very large versions, and can be read without being filled', () => {
    const big = { subject: 'Hi', html: `<p>${'x'.repeat(300)}</p>`, text: null }
    const cache = new CompileCache(LIMITS, 100, 2_800)
    for (let id = 1; id <= 12; id++) cache.compile(definition, String(id), big)
    expect(cache.size).toBe(9)
    expect(cache.units).toBeLessThanOrEqual(2_800)
    const huge = { subject: 'Hi', html: `<p>${'y'.repeat(2_000)}</p>`, text: null }
    const before = cache.units
    expect(cache.compile(definition, 'huge', huge)).toBeDefined()
    expect(cache.units).toBe(before)
    const fresh = new CompileCache(LIMITS)
    expect(fresh.compile(definition, '1', parts, false)).toBeDefined()
    expect(fresh.size).toBe(0)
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
