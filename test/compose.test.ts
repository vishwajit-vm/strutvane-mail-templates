/**
 * Template parts end to end without a database: the save-time checks (input rules, grammar,
 * declared variables, placeholder positions, the sanitiser's verdict on every branch, subject
 * rules), rendering, definitions and the registry.
 */
import { trustedHtml } from '@strutvane/framework'
import { describe, expect, it } from 'vitest'
import { compileParts, renderCompiled } from '../src/compose.ts'
import { defineMailTemplate } from '../src/definition.ts'
import { MailTemplatesError } from '../src/errors.ts'
import { checkPlaceholders } from '../src/html/placeholders.ts'
import { MailTemplateRegistry } from '../src/registry.ts'
import { parseTemplate } from '../src/template/parse.ts'
import { checkData, type Variables } from '../src/variables.ts'

const VARS = {
  name: { kind: 'text', sample: 'Ada' },
  link: { kind: 'url', sample: 'https://example.com/start' },
  trial: { kind: 'boolean', sample: false },
  banner: { kind: 'html', sample: '<b>new</b>' },
  items: {
    kind: 'list',
    fields: {
      title: { kind: 'text', sample: 'Book' },
      url: { kind: 'url', sample: 'https://x/b' },
    },
    sample: [],
  },
} as const satisfies Variables

const LIMITS = { maxTemplateBytes: 10_000, maxRenderedBytes: 100_000 }

function codes(input: unknown, limits = LIMITS): string[] {
  const result = compileParts(VARS, input, limits)
  return result.ok ? [] : result.issues.map((item) => `${item.field}:${item.code}`)
}

describe('compileParts', () => {
  it('accepts a valid template and keeps its parts', () => {
    const result = compileParts(
      VARS,
      {
        subject: 'Hi {{ name }}',
        html: '<p>Hi {{ name }} <a href="{{ link }}">go</a></p>',
        text: 'Hi',
      },
      LIMITS,
    )
    expect(result.ok).toBe(true)
    if (result.ok)
      expect(result.template.parts).toEqual({
        subject: 'Hi {{ name }}',
        html: '<p>Hi {{ name }} <a href="{{ link }}">go</a></p>',
        text: 'Hi',
      })
    expect(codes({ subject: 'Hi', html: '<p>x</p>', text: null })).toEqual([])
  })

  it('refuses missing, empty, mistyped and oversized parts, every issue at once', () => {
    expect(codes({})).toEqual(['subject:required', 'html:required'])
    expect(codes({ subject: ' ', html: 5, text: [] })).toEqual([
      'subject:empty',
      'html:invalid_type',
      'text:invalid_type',
    ])
    expect(codes({ subject: 'x'.repeat(256), html: 'x'.repeat(10_001) })).toEqual([
      'subject:too_long',
      'html:too_large',
    ])
    expect(codes('nope')).toEqual([':invalid_type', 'subject:required', 'html:required'])
    expect(codes([])).toContain(':invalid_type')
  })

  it('refuses header injection and invisible characters in the subject, and control or private-use characters in bodies', () => {
    expect(codes({ subject: 'Hi\r\nBcc: x@evil', html: '<p>x</p>' })).toEqual([
      'subject:invalid_characters',
    ])
    expect(codes({ subject: 'Hi\u2028', html: '<p>x</p>' })).toEqual(['subject:invalid_characters'])
    expect(codes({ subject: 'Hi', html: '<p>\u0000</p>' })).toEqual(['html:invalid_characters'])
    expect(codes({ subject: 'Hi', html: '<p>\uE000</p>' })).toEqual(['html:invalid_characters'])
    expect(codes({ subject: 'Hi', html: '<p>\ud800</p>' })).toEqual(['html:invalid_characters'])
    expect(codes({ subject: 'Hi', html: '<p>tab\tand\nnewline</p>' })).toEqual([])
  })

  it('reports grammar and variable problems with positions', () => {
    const result = compileParts(
      VARS,
      { subject: 'Hi {{ nmae }}', html: '<p>{{#name}}x{{/name}}</p>', text: '{{ banner }}' },
      LIMITS,
    )
    expect(result.ok).toBe(false)
    if (!result.ok)
      expect(result.issues.map((item) => [item.field, item.code, item.params])).toEqual([
        ['subject', 'unknown_variable', { line: 1, column: 4, name: 'nmae' }],
        ['html', 'not_a_section', { line: 1, column: 4, name: 'name' }],
        ['text', 'html_in_text', { line: 1, column: 1, name: 'banner' }],
      ])
    expect(codes({ subject: '{{ name', html: '<p>x</p>' })).toEqual(['subject:unclosed_tag'])
  })

  it('refuses markup the sanitiser would remove, in every branch, even inside empty lists', () => {
    expect(codes({ subject: 'x', html: '<p onclick="x()">x</p>' })).toEqual(['html:unsafe_html'])
    expect(codes({ subject: 'x', html: '{{#trial}}<script>x</script>{{/trial}}' })).toEqual([
      'html:unsafe_html',
    ])
    expect(codes({ subject: 'x', html: '{{^trial}}<iframe></iframe>{{/trial}}' })).toEqual([
      'html:unsafe_html',
    ])
    expect(codes({ subject: 'x', html: '{{#items}}<img src=x onerror=a>{{/items}}' })).toEqual([
      'html:unsafe_html',
      'html:unsafe_html',
    ])
    const result = compileParts(
      VARS,
      { subject: 'x', html: '<p style="background:url(x)">x</p>' },
      LIMITS,
    )
    expect(result.ok ? [] : result.issues.map((item) => item.message)).toEqual([
      'The HTML contains p@style, which is not allowed and would be removed.',
    ])
  })

  it('refuses a rendered part that is too large', () => {
    expect(
      codes(
        { subject: 'x', html: '<p>x</p>'.repeat(10) },
        { maxTemplateBytes: 10_000, maxRenderedBytes: 20 },
      ),
    ).toEqual(['html:too_large_with_lists'])
    expect(
      codes(
        { subject: 'x', html: '<p>{{ name }}</p>' },
        { maxTemplateBytes: 10_000, maxRenderedBytes: 8 },
      ),
    ).toEqual(['html:render_too_large'])
    expect(
      codes(
        { subject: 'x', html: '<p>x</p>', text: 'y'.repeat(30) },
        { maxTemplateBytes: 10_000, maxRenderedBytes: 20 },
      ),
    ).toEqual(['text:too_large_with_lists'])
  })

  it('refuses a subject whose rendered sample is too long', () => {
    const vars = { long: { kind: 'text', sample: 'x'.repeat(300) } } as const
    const result = compileParts(vars, { subject: '{{ long }}', html: '<p>x</p>' }, LIMITS)
    expect(result.ok ? [] : result.issues.map((item) => item.code)).toEqual(['subject_too_long'])
  })
})

describe('checkPlaceholders', () => {
  const problems = (source: string) => {
    const parsed = parseTemplate(source)
    if (!parsed.ok) throw new Error(parsed.problem.code)
    return checkPlaceholders(source, parsed.nodes, VARS).map(
      (problem) => `${problem.code}@${problem.column}`,
    )
  }

  it('allows tags in text and quoted attribute values', () => {
    expect(
      problems(
        '<p title="{{ name }}">{{ name }}</p><a href="{{ link }}">x</a><a href="https://x/?q={{ name }}">y</a>',
      ),
    ).toEqual([])
    expect(problems('{{#items}}<a href="{{ url }}">{{ title }}</a>{{/items}}')).toEqual([])
    expect(problems('<a href="#{{ name }}">x</a><img src="cid:{{ name }}">')).toEqual([])
  })

  it('refuses tags in names, unquoted values and style, and sections or comments inside attributes', () => {
    expect(problems('<a {{ name }}>x</a>')).toEqual(['placeholder_position@4'])
    expect(problems('<{{ name }}>x')).toEqual(['placeholder_position@2'])
    expect(problems('</{{ name }}>x')).toEqual(['placeholder_position@3'])
    expect(problems('1 < {{ name }}')).toEqual([])
    expect(problems('<p{{ name }}>x</p{{ name }}>')).toEqual([
      'placeholder_position@3',
      'placeholder_position@18',
    ])
    expect(problems('<p title={{ name }}>x</p>')).toEqual(['placeholder_position@10'])
    expect(problems('<p style="color: {{ name }}">x</p>')).toEqual(['placeholder_position@18'])
    expect(problems('<p title="{{#trial}}a{{/trial}}">x</p>')).toEqual(['placeholder_position@11'])
    expect(problems('<p title="x{{! c }}">x</p>')).toEqual(['placeholder_position@12'])
  })

  it('makes a link start with a literal scheme or a url variable', () => {
    expect(problems('<a href="{{ name }}">x</a>')).toEqual(['url_placeholder@10'])
    expect(problems('<a href="x{{ link }}">x</a>')).toEqual(['url_placeholder@11'])
    expect(problems('<img src="{{ name }}">')).toEqual(['url_placeholder@11'])
    expect(problems('<a href=" {{ link }}">x</a>')).toEqual([])
  })
})

describe('renderCompiled', () => {
  const compiled = (() => {
    const result = compileParts(
      VARS,
      { subject: 'Hi {{ name }}', html: '<p>{{ banner }} {{ name }}</p>', text: 'Hi {{ name }}' },
      LIMITS,
    )
    if (!result.ok) throw new Error('setup')
    return result.template
  })()
  const data = (name: string, banner = '<b>x</b>') => {
    const checked = checkData(
      VARS,
      { name, link: 'https://x', trial: true, banner: trustedHtml(banner), items: [] },
      10,
    )
    if (!checked.ok) throw new Error('data')
    return checked.data
  }

  it('renders subject, sanitised HTML and text', () => {
    expect(renderCompiled(compiled, data('Ada'), LIMITS)).toEqual({
      subject: 'Hi Ada',
      html: '<p><b>x</b> Ada</p>',
      text: 'Hi Ada',
    })
  })

  it('sanitises html values from code too (defence in depth)', () => {
    expect(
      renderCompiled(
        compiled,
        data('Ada', '<img src=x onerror=alert(1)><script>x</script>'),
        LIMITS,
      ).html,
    ).toBe('<p><img> Ada</p>')
  })

  it('refuses a value that would break the subject header', () => {
    expect(() => renderCompiled(compiled, data('Ada\r\nBcc: victim@example.com'), LIMITS)).toThrow(
      /line break/,
    )
    expect(() => renderCompiled(compiled, data('x'.repeat(300)), LIMITS)).toThrow(/too long/)
  })
})

describe('defineMailTemplate', () => {
  const ok = {
    key: 'account.welcome',
    variables: { name: { kind: 'text', sample: 'Ada' } },
    defaults: { en: { subject: 'Hi {{ name }}', html: '<p>Hi</p>' } },
  } as const

  it('makes a frozen definition with compiled defaults', () => {
    const definition = defineMailTemplate({ ...ok, description: 'Sent after sign-up' })
    expect(Object.isFrozen(definition)).toBe(true)
    expect(definition.description).toBe('Sent after sign-up')
    expect([...definition.defaults.keys()]).toEqual(['en'])
    expect(defineMailTemplate(ok).description).toBe('')
  })

  it.each([
    [{ ...ok, key: 'Account.Welcome' }, /the key must be/],
    [{ ...ok, key: 'history' }, /the key must be/],
    [{ ...ok, key: 'a.b.c.d.e.f' }, /the key must be/],
    [{ ...ok, description: 'x'.repeat(201) }, /description/],
    [{ ...ok, defaults: {} }, /at least one locale/],
    [{ ...ok, defaults: { english: ok.defaults.en } }, /not a locale/],
    [
      { ...ok, defaults: { en: { subject: 'Hi {{ nmae }}', html: '<p>x</p>' } } },
      /en default: subject: The variable nmae/,
    ],
    [{ ...ok, defaults: { en: { subject: 'Hi', html: '<script>x</script>' } } }, /script/],
    [{ ...ok, variables: { '1x': { kind: 'text', sample: 'a' } } }, /not a variable name/],
    [{ ...ok, variables: { __proto__x: { kind: 'text', sample: 'a' } } }, /not a variable name/],
    [{ ...ok, variables: { name: { kind: 'date', sample: 'a' } } }, /must have a kind/],
    [{ ...ok, variables: { name: { kind: 'text', sample: 3 } } }, /needs a sample of its kind/],
    [{ ...ok, variables: { name: { kind: 'url', sample: 'javascript:x' } } }, /needs a sample/],
    [{ ...ok, variables: { name: null } }, /must be an object/],
    [{ ...ok, variables: [] }, /variables must be an object/],
    [{ ...ok, variables: { name: { kind: 'text', sample: 'a', description: 5 } } }, /description/],
    [{ ...ok, variables: { l: { kind: 'list' } } }, /needs fields/],
    [{ ...ok, variables: { l: { kind: 'list', fields: {} } } }, /1 to 20 fields/],
    [
      {
        ...ok,
        variables: { l: { kind: 'list', fields: { 'a-b': { kind: 'text', sample: 'a' } } } },
      },
      /not a field name/,
    ],
    [
      { ...ok, variables: { l: { kind: 'list', fields: { a: { kind: 'list', fields: {} } } } } },
      /must have a kind/,
    ],
    [
      {
        ...ok,
        variables: {
          l: { kind: 'list', fields: { a: { kind: 'text', sample: 'a' } }, sample: 'x' },
        },
      },
      /sample must be a list/,
    ],
    [
      {
        ...ok,
        variables: {
          l: { kind: 'list', fields: { a: { kind: 'text', sample: 'a' } }, sample: [{ a: 1 }] },
        },
      },
      /every sample item/,
    ],
    [
      {
        ...ok,
        variables: Object.fromEntries(
          Array.from({ length: 51 }, (_, i) => [`v${i}`, { kind: 'text', sample: 'a' }]),
        ),
      },
      /at most 50/,
    ],
  ])('refuses %#', (input, message) => {
    expect(() => defineMailTemplate(input as never)).toThrow(message)
    try {
      defineMailTemplate(input as never)
    } catch (error) {
      expect(error).toBeInstanceOf(MailTemplatesError)
      expect((error as MailTemplatesError).code).toBe('mail_templates_invalid_definition')
    }
  })
})

describe('MailTemplateRegistry', () => {
  const welcome = defineMailTemplate({
    key: 'account.welcome',
    variables: {},
    defaults: { en: { subject: 'Hi', html: '<p>Hi</p>' } },
  })
  const german = defineMailTemplate({
    key: 'account.german',
    variables: {},
    defaults: { de: { subject: 'Hallo', html: '<p>Hallo</p>' } },
  })

  it('registers once, ignores the same definition again, sorts by key', () => {
    const registry = new MailTemplateRegistry('en')
    const other = defineMailTemplate({
      key: 'a.first',
      variables: {},
      defaults: { en: { subject: 'x', html: '<p>x</p>' } },
    })
    registry.register(welcome)
    registry.register(welcome)
    registry.register(other)
    expect(registry.all().map((definition) => definition.key)).toEqual([
      'a.first',
      'account.welcome',
    ])
    expect(registry.has(welcome)).toBe(true)
    expect(registry.get('account.welcome')).toBe(welcome)
  })

  it('refuses a second definition under a key and a missing fallback default', () => {
    const registry = new MailTemplateRegistry('en')
    registry.register(welcome)
    const twin = defineMailTemplate({
      key: 'account.welcome',
      variables: {},
      defaults: { en: { subject: 'x', html: '<p>x</p>' } },
    })
    expect(() => registry.register(twin)).toThrow(/another definition/)
    expect(registry.has(twin)).toBe(false)
    expect(() => registry.register(german)).toThrow(/fallback locale \(en\)/)
  })

  it('caps the number of templates', () => {
    const registry = new MailTemplateRegistry('en')
    for (let index = 0; index < 1000; index++)
      registry.register(
        defineMailTemplate({
          key: `t.n${index}`,
          variables: {},
          defaults: { en: { subject: 'x', html: 'x' } },
        }),
      )
    expect(() => registry.register(welcome)).toThrow(/At most 1000/)
  })
})
