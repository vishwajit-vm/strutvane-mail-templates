/**
 * The template language: grammar, static checks against declared variables, rendering and
 * escaping, plus property tests (the parser never throws, never loops, and rendered HTML never
 * carries a value's markup).
 */
import { SafeHtml, trustedHtml } from '@strutvane/framework'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { checkTemplate } from '../src/template/check.ts'
import { lineColumn, MAX_DEPTH, MAX_TAGS, parseTemplate } from '../src/template/parse.ts'
import { RenderError, renderNodes } from '../src/template/render.ts'
import {
  checkData,
  sampleData,
  structuralData,
  urlValue,
  type Variables,
} from '../src/variables.ts'

const VARS = {
  name: { kind: 'text', sample: 'Ada' },
  count: { kind: 'number', sample: 3 },
  trial: { kind: 'boolean', sample: true },
  link: { kind: 'url', sample: 'https://example.com/start' },
  banner: { kind: 'html', sample: '<b>Hi</b>' },
  items: {
    kind: 'list',
    fields: { title: { kind: 'text', sample: 'Book' }, price: { kind: 'number', sample: 9 } },
  },
} as const satisfies Variables

function parse(source: string) {
  const result = parseTemplate(source)
  if (!result.ok) throw new Error(`parse failed: ${result.problem.code}`)
  return result.nodes
}

function render(source: string, data: unknown, mode: 'html' | 'text' | 'subject' = 'html'): string {
  const checked = checkData(VARS, data, 100)
  if (!checked.ok) throw new Error(`bad data: ${checked.problem.variable}`)
  return renderNodes(parse(source), checked.data, { mode, maxBytes: 100_000 })
}

const DATA = {
  name: 'Grace',
  count: 2,
  trial: false,
  link: 'https://example.com/x',
  banner: trustedHtml('<i>new</i>'),
  items: [
    { title: 'A', price: 1 },
    { title: 'B', price: 2n },
  ],
}

describe('parseTemplate', () => {
  it('parses variables, sections, inverted sections, comments and the @{{ escape', () => {
    const result = parseTemplate(
      'Hi {{ name }}{{#trial}}!{{/trial}}{{^trial}}?{{/trial}}{{! note }} @{{ raw }}',
    )
    expect(result.ok).toBe(true)
    expect(
      render('Hi {{ name }}{{#trial}}!{{/trial}}{{^trial}}?{{/trial}}{{! note }} @{{ raw }}', DATA),
    ).toBe('Hi Grace? {{ raw }}')
  })

  it.each([
    ['{{ name', 'unclosed_tag', 1, 1],
    ['a\nb {{ name.first }}', 'invalid_tag', 2, 3],
    ['{{ 1x }}', 'invalid_tag', 1, 1],
    ['{{> partial }}', 'invalid_tag', 1, 1],
    ['{{& name }}', 'invalid_tag', 1, 1],
    ['{{{ name }}}', 'invalid_tag', 1, 1],
    ['{{=<% %>=}}', 'invalid_tag', 1, 1],
    ['{{ constructor.constructor }}', 'invalid_tag', 1, 1],
    ['{{#a}}x', 'unclosed_section', 1, 1],
    ['{{#a}}{{/b}}', 'mismatched_section', 1, 7],
    ['{{/a}}', 'unexpected_close', 1, 1],
    ['{{#}}', 'invalid_tag', 1, 1],
    ['{{ }}', 'invalid_tag', 1, 1],
  ])('refuses %j as %s at its position', (source, code, line, column) => {
    const result = parseTemplate(source)
    expect(result).toMatchObject({ ok: false, problem: { code, line, column } })
  })

  it('names the open section in a mismatch', () => {
    expect(parseTemplate('{{#a}}{{/b}}')).toMatchObject({ problem: { name: 'a' } })
  })

  it('bounds nesting depth and the number of tags', () => {
    const deep = `${'{{#a}}'.repeat(MAX_DEPTH + 1)}${'{{/a}}'.repeat(MAX_DEPTH + 1)}`
    expect(parseTemplate(deep)).toMatchObject({
      ok: false,
      problem: { code: 'too_deep', max: MAX_DEPTH },
    })
    expect(parseTemplate(`${'{{#a}}'.repeat(MAX_DEPTH)}${'{{/a}}'.repeat(MAX_DEPTH)}`).ok).toBe(
      true,
    )
    expect(parseTemplate('{{ a }}'.repeat(MAX_TAGS + 1))).toMatchObject({
      ok: false,
      problem: { code: 'too_many_tags' },
    })
    expect(parseTemplate('{{ a }}'.repeat(MAX_TAGS))).toMatchObject({ ok: true, tags: MAX_TAGS })
  })

  it('reports line and column', () => {
    expect(lineColumn('ab\ncd\nef', 7)).toEqual({ line: 3, column: 2 })
    expect(lineColumn('abc', 0)).toEqual({ line: 1, column: 1 })
  })

  it('never throws and stays linear on arbitrary input (fuzz)', async () => {
    await fc.assert(
      fc.property(
        fc.string({
          unit: fc.constantFrom('{', '}', '#', '^', '/', '!', '@', 'a', ' ', '\n', '&', '>'),
          maxLength: 300,
        }),
        (source) => {
          const result = parseTemplate(source)
          expect(typeof result.ok).toBe('boolean')
        },
      ),
      { numRuns: 2000 },
    )
    await fc.assert(
      fc.property(
        fc.string({ maxLength: 500 }),
        (source) => typeof parseTemplate(source).ok === 'boolean',
      ),
    )
  })

  it('parses a large hostile input quickly', () => {
    const started = performance.now()
    parseTemplate(`${'{{'.repeat(50_000)}`)
    parseTemplate(`${'{{ a }'.repeat(50_000)}`)
    parseTemplate(`${'@{{'.repeat(50_000)}`)
    expect(performance.now() - started).toBeLessThan(2_000)
  })
})

describe('checkTemplate', () => {
  const check = (source: string, mode: 'html' | 'text' | 'subject' = 'html') =>
    checkTemplate(parse(source), source, VARS, mode).map((problem) => [problem.code, problem.name])

  it('accepts every declared use', () => {
    expect(
      check(
        '{{ name }} {{ count }} {{ link }} {{ banner }}{{#trial}}x{{/trial}}{{#items}}{{ title }} {{ price }} {{ name }}{{/items}}{{^items}}none{{/items}}',
      ),
    ).toEqual([])
  })

  it('refuses undeclared names, misuse of lists and yes/no values, and html outside the HTML part', () => {
    expect(check('{{ nmae }}')).toEqual([['unknown_variable', 'nmae']])
    expect(check('{{#nope}}{{ nmae }}{{/nope}}')).toEqual([
      ['unknown_variable', 'nope'],
      ['unknown_variable', 'nmae'],
    ])
    expect(check('{{ items }} {{ trial }}')).toEqual([
      ['section_only', 'items'],
      ['section_only', 'trial'],
    ])
    expect(check('{{#name}}x{{ nmae }}{{/name}}')).toEqual([
      ['not_a_section', 'name'],
      ['unknown_variable', 'nmae'],
    ])
    expect(check('{{ banner }}', 'text')).toEqual([['html_in_text', 'banner']])
    expect(check('{{ banner }}', 'subject')).toEqual([['html_in_text', 'banner']])
  })

  it('brings list fields into scope only inside their section, and not inside an inverted one', () => {
    expect(check('{{ title }}')).toEqual([['unknown_variable', 'title']])
    expect(check('{{^items}}{{ title }}{{/items}}')).toEqual([['unknown_variable', 'title']])
  })

  it('never reads prototype members', () => {
    expect(check('{{ toString }} {{ hasOwnProperty }} {{ valueOf }}')).toEqual([
      ['unknown_variable', 'toString'],
      ['unknown_variable', 'hasOwnProperty'],
      ['unknown_variable', 'valueOf'],
    ])
  })

  it('reports at most 20 problems', () => {
    expect(check('{{ x }}'.repeat(40))).toHaveLength(20)
  })
})

describe('renderNodes', () => {
  it('escapes every value in the HTML part and leaves text and subject alone', () => {
    const data = { ...DATA, name: '<script>alert(1)</script>&"\'' }
    expect(render('{{ name }}', data)).toBe('&lt;script&gt;alert(1)&lt;/script&gt;&amp;&quot;&#39;')
    expect(render('{{ name }}', data, 'text')).toBe('<script>alert(1)</script>&"\'')
  })

  it('inserts html values as they are (the caller sanitises)', () => {
    expect(render('{{ banner }}', DATA)).toBe('<i>new</i>')
  })

  it('iterates lists with item fields shadowing top-level names, and formats numbers and bigints', () => {
    expect(render('{{#items}}{{ title }}={{ price }};{{/items}}', DATA)).toBe('A=1;B=2;')
    expect(render('{{^items}}none{{/items}}', { ...DATA, items: [] })).toBe('none')
    expect(render('{{#items}}x{{/items}}', { ...DATA, items: [] })).toBe('')
  })

  it('renders every branch once in all-branches mode', () => {
    const checked = checkData(VARS, DATA, 100)
    if (!checked.ok) throw new Error('bad data')
    const out = renderNodes(
      parse(
        '{{#trial}}T{{/trial}}{{^trial}}F{{/trial}}{{#items}}{{ title }}{{/items}}{{^items}}E{{/items}}',
      ),
      checked.data,
      {
        mode: 'html',
        maxBytes: 1000,
        allBranches: true,
      },
    )
    expect(out).toBe('TFAE')
  })

  it('bounds the output size (nested lists cannot exhaust memory)', () => {
    const items = Array.from({ length: 100 }, () => ({ title: 'x'.repeat(1000), price: 1 }))
    const checked = checkData(VARS, { ...DATA, items }, 100)
    if (!checked.ok) throw new Error('bad data')
    expect(() =>
      renderNodes(parse('{{#items}}{{ title }}{{/items}}'), checked.data, {
        mode: 'html',
        maxBytes: 10_000,
      }),
    ).toThrow(RenderError)
  })

  it('refuses names missing from the data and misuse (a tampered tree)', () => {
    expect(() =>
      renderNodes(parse('{{ ghost }}'), new Map(), { mode: 'text', maxBytes: 100 }),
    ).toThrow(/ghost/)
    const data = sampleData(VARS)
    expect(() => renderNodes(parse('{{ banner }}'), data, { mode: 'text', maxBytes: 100 })).toThrow(
      RenderError,
    )
    expect(() => renderNodes(parse('{{ items }}'), data, { mode: 'text', maxBytes: 100 })).toThrow(
      RenderError,
    )
    expect(() =>
      renderNodes(parse('{{#name}}x{{/name}}'), data, { mode: 'text', maxBytes: 100 }),
    ).toThrow(RenderError)
  })

  it('never lets a text value produce markup (property)', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (value) => {
        const out = render('<p>{{ name }}</p>', { ...DATA, name: value })
        expect(out.slice(3, -4)).not.toMatch(/[<>"']/)
      }),
    )
  })
})

describe('checkData', () => {
  it('accepts values of each kind and reads own properties only', () => {
    const checked = checkData(VARS, DATA, 10)
    expect(checked.ok).toBe(true)
    const proto = Object.create({ name: 'inherited' }) as Record<string, unknown>
    expect(checkData({ name: { kind: 'text', sample: 'x' } }, proto, 10)).toMatchObject({
      ok: false,
      problem: { variable: 'name', expected: 'text' },
    })
  })

  it.each([
    ['name', 42, 'text'],
    ['count', Number.NaN, 'number'],
    ['count', '3', 'number'],
    ['trial', 'yes', 'boolean'],
    ['link', 'javascript:alert(1)', 'url'],
    ['link', '/relative', 'url'],
    ['link', 'https://', 'url'],
    ['banner', '<b>not trusted</b>', 'html'],
  ])('refuses %s = %j', (variable, value, expected) => {
    expect(checkData(VARS, { ...DATA, [variable]: value }, 10)).toMatchObject({
      ok: false,
      problem: { variable, expected },
    })
  })

  it('refuses lists that are too long or items with bad fields', () => {
    expect(
      checkData(
        VARS,
        { ...DATA, items: Array.from({ length: 11 }, () => ({ title: 'a', price: 1 })) },
        10,
      ),
    ).toMatchObject({
      ok: false,
      problem: { variable: 'items' },
    })
    expect(checkData(VARS, { ...DATA, items: [{ title: 'a', price: 'x' }] }, 10)).toMatchObject({
      ok: false,
      problem: { variable: 'items.price' },
    })
    expect(checkData(VARS, { ...DATA, items: 'nope' }, 10)).toMatchObject({ ok: false })
    expect(checkData(VARS, null, 10)).toMatchObject({ ok: false })
  })

  it('builds sample and structural data', () => {
    const vars = {
      items: { kind: 'list', fields: { title: { kind: 'text', sample: 'S' } }, sample: [] },
    } as const
    expect(sampleData(vars).get('items')).toEqual({ kind: 'list', items: [] })
    const structural = structuralData(vars).get('items')
    expect(structural).toMatchObject({ kind: 'list' })
    expect(structural?.kind === 'list' ? structural.items.length : 0).toBe(1)
    expect(sampleData({ b: { kind: 'html', sample: '<b>x</b>' } }).get('b')).toEqual({
      kind: 'html',
      value: '<b>x</b>',
    })
  })
})

describe('urlValue', () => {
  it.each([
    ['https://example.com/a b', 'https://example.com/a%20b'],
    ['HTTPS://EXAMPLE.com', 'https://example.com/'],
    ['mailto:ada@example.com', 'mailto:ada@example.com'],
  ])('canonicalises %s', (raw, expected) => {
    expect(urlValue(raw)).toBe(expected)
  })

  it.each([
    'java\tscript:alert(1)',
    'javascript:alert(1)',
    'data:text/html,x',
    'vbscript:x',
    'ftp://x',
    '',
    'x'.repeat(3000),
    42,
    'not a url',
  ])('refuses %j', (raw) => {
    expect(urlValue(raw)).toBeUndefined()
  })

  it('keeps SafeHtml distinct from strings', () => {
    expect(new SafeHtml('<b>').value).toBe('<b>')
  })
})
