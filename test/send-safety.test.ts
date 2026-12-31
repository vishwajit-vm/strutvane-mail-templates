/**
 * Regression tests for the send path and the HTML rules: the work one send can cost (output bytes
 * and markup), custom versions that fail with real data, renderings kept per tenant, links whose
 * values are URL components, invisible characters written as references, class names and
 * negative lengths, the test-mail limits and the history cursor. One `describe` per rule.
 */
import { MailManagerToken, trustedHtml } from '@strutvane/framework'
import { runWithTenant, sql } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import { compileParts, MAX_MARKUP_BYTES, renderCompiled } from '../src/compose.ts'
import { defineMailTemplate } from '../src/definition.ts'
import { MailTemplatesError } from '../src/errors.ts'
import { sanitizeHtml } from '../src/html/sanitize.ts'
import * as publicApi from '../src/index.ts'
import { checkTest } from '../src/input.ts'
import { TemplatedMailable } from '../src/mailable.ts'
import { recipientKey } from '../src/rate-limit.ts'
import { PREVIEW_SANDBOX } from '../src/screens.ts'
import { parseTemplate } from '../src/template/parse.ts'
import {
  CHARS_PER_STEP,
  estimateStaticBytes,
  RenderError,
  renderBudget,
  renderNodes,
} from '../src/template/render.ts'
import { checkData, type Variables } from '../src/variables.ts'
import { actor, mailApp, TENANT_A, TENANT_B, WELCOME_DATA, welcome } from './helpers/app.ts'

const BASE = '/api/_mail-templates'

const VARS = {
  name: { kind: 'text', sample: 'Ada' },
  link: { kind: 'url', sample: 'https://example.com/start' },
  banner: { kind: 'html', sample: '<b>new</b>' },
  items: { kind: 'list', fields: { title: { kind: 'text', sample: 'Book' } } },
} as const satisfies Variables

const LIMITS = { maxTemplateBytes: 1_000_000, maxRenderedBytes: 1_000_000 }

function compile(html: string, subject = 'Hi') {
  return compileParts(VARS, { subject, html }, LIMITS)
}

function codes(html: string, subject = 'Hi'): string[] {
  const result = compile(html, subject)
  return result.ok ? [] : result.issues.map((item) => item.code)
}

function nodes(source: string) {
  const parsed = parseTemplate(source)
  if (!parsed.ok) throw new Error(parsed.problem.code)
  return parsed.nodes
}

function data(values: Record<string, unknown>, maxListItems = 200) {
  const { banner, ...rest } = values
  const checked = checkData(
    VARS,
    {
      name: 'Ada',
      link: 'https://example.com/',
      items: [],
      ...rest,
      banner: trustedHtml(typeof banner === 'string' ? banner : ''),
    },
    maxListItems,
  )
  if (!checked.ok) throw new Error(`data: ${checked.problem.variable}`)
  return checked.data
}

function render(html: string, values: Record<string, unknown> = {}) {
  const result = compile(html)
  if (!result.ok) throw new Error(result.issues.map((item) => item.code).join())
  return renderCompiled(result.template, data(values), LIMITS)
}

describe('the work of one send is bounded by its output too', () => {
  it('charges written output against the budget', () => {
    const text = 'x'.repeat(CHARS_PER_STEP * 20)
    expect(() =>
      renderNodes(nodes(text), data({}), {
        mode: 'text',
        maxBytes: 1_000_000,
        budget: renderBudget(10),
      }),
    ).toThrow(RenderError)
    const budget = renderBudget(100)
    renderNodes(nodes('x'.repeat(CHARS_PER_STEP * 3)), data({}), {
      mode: 'text',
      maxBytes: 1_000_000,
      budget,
    })
    // One step for the node, three for its output.
    expect(budget.remaining).toBe(96)
    // Values are bounded by the byte limit, not charged: long legal data never fails a send
    // that the save-time estimate allowed.
    const values = renderBudget(5)
    renderNodes(nodes('{{ name }}'), data({ name: 'n'.repeat(CHARS_PER_STEP * 100) }), {
      mode: 'text',
      maxBytes: 1_000_000,
      budget: values,
    })
    expect(values.remaining).toBe(4)
  })

  it('refuses at save markup that would be too large with every list full', () => {
    const inList = (count: number) => `{{#items}}${'<b></b>'.repeat(count)}{{/items}}`
    // 7 bytes × count per item, 200 items: 180 repeats fit in MAX_MARKUP_BYTES, 200 don't.
    expect(estimateStaticBytes(nodes(inList(180)), VARS, 200)).toBeLessThanOrEqual(MAX_MARKUP_BYTES)
    expect(codes(inList(180))).toEqual([])
    expect(codes(inList(200))).toEqual(['too_large_with_lists'])
    // The text part is bounded by the rendered size, with the same message.
    const text = compileParts(
      VARS,
      { subject: 'Hi', html: '<p>x</p>', text: `{{#items}}${'y'.repeat(100)}{{/items}}` },
      { ...LIMITS, maxRenderedBytes: 10_000 },
    )
    expect(text.ok ? [] : text.issues.map((item) => `${item.field}:${item.code}`)).toEqual([
      'text:too_large_with_lists',
    ])
    if (!text.ok) expect(text.issues[0]?.message).toContain('10,000 bytes')
  })

  it('renders and sanitises the largest accepted markup with a full list quickly', () => {
    const result = compile(`{{#items}}${'<b></b>'.repeat(180)}{{/items}}`)
    if (!result.ok) throw new Error('setup')
    const items = Array.from({ length: 200 }, () => ({ title: 't' }))
    const started = performance.now()
    const mail = renderCompiled(result.template, data({ items }), LIMITS)
    // Generous for a loaded gate: about a twentieth of this on a quiet machine.
    expect(performance.now() - started).toBeLessThan(5_000)
    expect(mail.html.length).toBeGreaterThan(200_000)
  })

  it('sanitises an html value on its own, so it cannot close the template’s elements', () => {
    expect(
      render('<p class="x">{{ banner }}</p><p>after</p>', {
        banner: '</p></p><b>bold<script>alert(1)</script>',
      }).html,
    ).toBe('<p class="mt-x"><b>bold</b></p><p>after</p>')
  })
})

describe('a custom version that fails with real data', () => {
  it('refuses a list repeated in the subject; "no items" is allowed', () => {
    expect(codes('<p>x</p>', '{{#items}}{{ title }}{{/items}}')).toEqual(['list_in_subject'])
    expect(codes('<p>x</p>', 'Hi{{^items}} (none){{/items}}')).toEqual([])
  })

  it('falls back to the code default with a warning, and the mail goes out', async () => {
    const t = await mailApp({ settings: { maxRenderedBytes: 10_000 } })
    await t.as(undefined, (service) =>
      service.save(
        'account.welcome',
        'en',
        {
          parts: {
            subject: 'Hi {{ name }} and {{ name }}',
            html: `<p>${'{{ name }}'.repeat(40)}</p>`,
          },
          baseVersion: undefined,
          publish: true,
        },
        null,
      ),
    )
    // Fits the custom version's sample data, but not a 200-character name.
    const name = 'G'.repeat(200)
    await t.app.run(() =>
      t.app
        .make(MailManagerToken)
        .to('grace@example.com')
        .send(new TemplatedMailable(welcome, { ...WELCOME_DATA, name })),
    )
    const [sent] = t.mail.sentOf(TemplatedMailable)
    expect(sent?.message.subject).toBe(`Welcome, ${name}`)
    const warnings = t.logger.entries.filter((entry) => entry.level === 'warn')
    expect(warnings.map((entry) => entry.message)).toContain(
      'mail-templates: the custom template could not be rendered; sending the code default',
    )
    expect(JSON.stringify(warnings)).not.toContain(name)
    // A short name sends the team's version.
    await t.app.run(() =>
      t.app
        .make(MailManagerToken)
        .to('grace@example.com')
        .send(new TemplatedMailable(welcome, { ...WELCOME_DATA, name: 'Ada' })),
    )
    expect(t.mail.sentOf(TemplatedMailable)[1]?.message.subject).toBe('Hi Ada and Ada')
  })

  it('still refuses data of the wrong kind (no fallback can fix the data)', async () => {
    const t = await mailApp()
    await t.as(undefined, async (service) => {
      await service.save(
        'account.welcome',
        'en',
        { parts: { subject: 'Hi', html: '<p>x</p>' }, baseVersion: undefined, publish: true },
        null,
      )
      await expect(
        service.renderMail(welcome, 'en', { ...WELCOME_DATA, name: 42 }),
      ).rejects.toMatchObject({ code: 'mail_templates_render_failed' })
    })
  })

  it('checks a definition’s defaults against the app’s settings when it is registered', async () => {
    const t = await mailApp({ settings: { maxRenderedBytes: 10_000 } })
    const large = defineMailTemplate({
      key: 'x.large',
      variables: { items: VARS.items },
      defaults: { en: { subject: 'Hi', html: `{{#items}}<p>${'y'.repeat(100)}</p>{{/items}}` } },
    })
    await t.as(undefined, async (service) => {
      let error: unknown
      try {
        service.register(large)
      } catch (caught) {
        error = caught
      }
      expect(error).toBeInstanceOf(MailTemplatesError)
      expect((error as MailTemplatesError).code).toBe('mail_templates_invalid_definition')
      expect((error as MailTemplatesError).message).toContain('x.large')
      expect(service.registry.has(large)).toBe(false)
    })
  })
})

describe('a mailable’s rendering is kept per tenant', () => {
  it('renders each team’s version when one object is sent under two tenants', async () => {
    const t = await mailApp({ tenancy: true })
    for (const [tenant, word] of [
      [TENANT_A, 'Alpha'],
      [TENANT_B, 'Beta'],
    ] as const)
      await t.as(tenant, (service) =>
        service.save(
          'account.welcome',
          'en',
          {
            parts: { subject: `${word} {{ name }}`, html: `<p>${word}</p>` },
            baseVersion: undefined,
            publish: true,
          },
          null,
        ),
      )
    const mail = new TemplatedMailable(welcome, WELCOME_DATA)
    await t.app.run(async () => {
      const mailer = t.app.make(MailManagerToken)
      await runWithTenant(TENANT_A, () => mailer.to('a@example.com').send(mail))
      await runWithTenant(TENANT_B, () => mailer.to('b@example.com').send(mail))
      await runWithTenant(TENANT_A, () => mailer.to('a@example.com').send(mail))
    })
    expect(t.mail.sentOf(TemplatedMailable).map((sent) => sent.message.subject)).toEqual([
      'Alpha Grace',
      'Beta Grace',
      'Alpha Grace',
    ])
  })
})

describe('values in links are URL components', () => {
  it('percent-encodes a value after the start of a link, so it cannot add a query', () => {
    expect(
      render('<a href="mailto:{{ name }}">x</a>', { name: 'a@x.example?bcc=e@x.example' }).html,
    ).toBe('<a href="mailto:a@x.example%3Fbcc%3De@x.example">x</a>')
    expect(
      render('<a href="https://x.example/u/{{ name }}?ref={{ name }}">x</a>', {
        name: '../a b&c=#',
      }).html,
    ).toBe('<a href="https://x.example/u/..%2Fa%20b%26c%3D%23?ref=..%2Fa%20b%26c%3D%23">x</a>')
    expect(
      render('<img src="https://cdn.example/{{ name }}.png" alt="{{ name }}">', { name: 'a/b' })
        .html,
    ).toBe('<img src="https://cdn.example/a%2Fb.png" alt="a/b">')
  })

  it('keeps a url variable that starts the link whole, and encodes what follows it', () => {
    expect(
      render('<a href="{{ link }}?ref={{ name }}">x</a>', {
        link: 'https://example.com/a?b=1&c=2',
        name: 'x&y',
      }).html,
    ).toBe('<a href="https://example.com/a?b=1&amp;c=2?ref=x%26y">x</a>')
    // Outside links values are only escaped.
    expect(render('<p>{{ name }}</p>', { name: 'a/b?c' }).html).toBe('<p>a/b?c</p>')
  })
})

describe('invisible characters written as character references', () => {
  it.each([
    '<p>a&#x202E;b</p>',
    '<p>a&#8238;b</p>',
    '<p>a&ZeroWidthSpace;b</p>',
    '<p>a&InvisibleTimes;b</p>',
    '<p title="a&#x202e;b">x</p>',
    '<img alt="&#65279;" src="cid:logo">',
    '<a href="https://x.example/&#x2066;">x</a>',
  ])('refuses %s when saved', (html) => {
    expect(codes(html)).toEqual(['unsafe_html'])
  })

  it('keeps references to visible characters and to the marks scripts need', () => {
    expect(codes('<p>&rlm;&lrm;&zwj;&zwnj;&eacute;&#8364;&amp;&#x41;</p>')).toEqual([])
  })

  it('removes them when sanitising, in text and from attributes', () => {
    expect(sanitizeHtml('<p title="&#x202E;x">a&#x202e;b&#8238;c\u202ed&#x41;</p>')).toEqual({
      html: '<p>abcd&#x41;</p>',
      removed: ['p@title', 'invisible characters'],
    })
  })

  it('removes them from values in every part', () => {
    const result = compileParts(
      VARS,
      { subject: 'Hi {{ name }}', html: '<p>{{ name }}{{ banner }}</p>', text: '{{ name }}' },
      LIMITS,
    )
    if (!result.ok) throw new Error('setup')
    const mail = renderCompiled(
      result.template,
      data({ name: 'evil\u202egnp.exe', banner: '<b>x&#x202E;y\u2066</b>' }),
      LIMITS,
    )
    expect(mail).toEqual({
      subject: 'Hi evilgnp.exe',
      html: '<p>evilgnp.exe<b>xy</b></p>',
      text: 'evilgnp.exe',
    })
  })
})

describe('class names and lengths a mail client could misuse', () => {
  it('prefixes every class name, once', () => {
    const once = sanitizeHtml('<p class="button  lead">x</p>').html
    expect(once).toBe('<p class="mt-button mt-lead">x</p>')
    expect(sanitizeHtml(once).html).toBe(once)
    expect(sanitizeHtml('<p class="1a">x</p>').removed).toEqual(['p@class'])
  })

  it.each([
    'margin: -20px 0',
    'margin-top:-1em',
    'text-indent: -9999px',
    'letter-spacing: -.5em',
    'padding: 0 calc(1px,-2px)',
  ])('drops a negative length: %s', (style) => {
    expect(sanitizeHtml(`<p style="${style}">x</p>`)).toEqual({
      html: '<p>x</p>',
      removed: ['p@style'],
    })
  })

  it('keeps ordinary lengths and hyphenated words', () => {
    expect(sanitizeHtml('<p style="margin: 0 auto; font-family: sans-serif">x</p>').html).toBe(
      '<p style="margin: 0 auto; font-family: sans-serif;">x</p>',
    )
  })

  it('exports the preview sandbox contract (no editor screen in 0.1)', () => {
    expect(PREVIEW_SANDBOX).toMatchObject({ frame: 'iframe', sandbox: '', required: true })
    expect(PREVIEW_SANDBOX.csp).toContain("default-src 'none'")
    expect(PREVIEW_SANDBOX.csp).not.toContain('script-src')
  })

  it('exports PREVIEW_SANDBOX from the package entry as the one frozen definition (#9)', () => {
    // The same object, not a copy: a UI importing the entry gets exactly the contract the
    // package defines, and nobody can loosen it for other importers.
    expect(publicApi.PREVIEW_SANDBOX).toBe(PREVIEW_SANDBOX)
    expect(Object.isFrozen(publicApi.PREVIEW_SANDBOX)).toBe(true)
  })
})

describe('the history cursor', () => {
  it('is always the id of a row the viewer can see, even when the scan stops early', async () => {
    const t = await mailApp()
    await t.as(undefined, async (service) => {
      await service.save(
        'account.welcome',
        'en',
        { parts: { subject: 'W', html: '<p>W</p>' }, baseVersion: undefined, publish: false },
        null,
      )
      await service.save(
        'billing.receipt',
        'en',
        { parts: { subject: 'R', html: '<p>R</p>' }, baseVersion: undefined, publish: false },
        null,
      )
    })
    const [billing] = await t.raw(sql`SELECT id FROM mail_templates WHERE key = 'billing.receipt'`)
    const billingId = Number(billing?.['id'])
    // More hidden rows than one page scans, written directly (saving would prune them).
    await t.raw(
      sql`INSERT INTO mail_template_versions (template_id, version, subject, html, created_at, updated_at)
        WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < 2101)
        SELECT ${billingId}, i, 'R', '<p>R</p>', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP FROM n`,
    )
    await t.as(undefined, (service) =>
      service.save(
        'account.welcome',
        'en',
        { parts: { subject: 'W2', html: '<p>W2</p>' }, baseVersion: undefined, publish: false },
        null,
      ),
    )
    const visible = async (key: string) => key === 'account.welcome'
    await t.as(undefined, async (service) => {
      const first = await service.history({ visible, limit: 2 })
      expect(first.data.map((entry) => entry.subject)).toEqual(['W2'])
      expect(first.hasMore).toBe(true)
      expect(first.nextCursor).toBe(String(first.data[0]?.id))
      const second = await service.history({
        visible,
        limit: 2,
        ...(first.nextCursor === undefined ? {} : { cursor: first.nextCursor }),
      })
      // The scan stops again among hidden rows: with nothing found, the list ends.
      expect(second).toMatchObject({ data: [], hasMore: false, nextCursor: undefined })
    })
  })
})

describe('follow-up review', () => {
  it('never joins a & with the text after a dropped reference into a new reference', () => {
    for (const input of [
      '<p>&&#x202E;#x202E;gnp.exe</p>',
      '<p>&&#8238;#8238;gnp.exe</p>',
      '<p>&&ZeroWidthSpace;#x202E;x</p>',
      '<p>&\u202e#x202E;x</p>',
      '<p>&&#x202E;&#x202E;#x202E;;x</p>',
    ]) {
      const result = sanitizeHtml(input)
      expect(result.html).not.toMatch(/&#(?:x202e|8238);|&ZeroWidthSpace;/i)
      expect(result.removed).toEqual(['invisible characters'])
    }
    expect(sanitizeHtml('<p>&&#x202E;#x202E;gnp.exe</p>').html).toBe('<p>&amp;#x202E;gnp.exe</p>')
  })

  it('keeps a value from completing a reference begun by the template’s own &', () => {
    expect(codes('<p>Hello &&{{ name }}</p>')).toEqual([])
    const html = render('<p>Hello &&{{ name }}</p>', { name: '#x202E;#x202E;gnp.exe' }).html
    // The template's `&` and the value's text meet in one text node: the invisible reference
    // they form is dropped, and what follows is plain, visible text.
    expect(html).toBe('<p>Hello &amp;#x202E;gnp.exe</p>')
  })

  it('sends a value with a lone surrogate, in a link too, with U+FFFD in its place', () => {
    const mail = render('<a href="https://x.example/u/{{ name }}">{{ name }}</a>', {
      name: 'a\ud800b',
    })
    expect(mail.html).toBe('<a href="https://x.example/u/a%EF%BF%BDb">a\ufffdb</a>')
  })

  it('maps any other render failure to mail_templates_render_failed', async () => {
    const t = await mailApp()
    await t.as(undefined, async (service) => {
      const resolved = await service.resolve(welcome, 'en')
      // A template object whose tree is not a tree: a bug, still one error contract.
      const broken = { ...resolved, template: { ...resolved.template, html: null } }
      expect(() =>
        service.render(welcome, broken as unknown as typeof resolved, WELCOME_DATA),
      ).toThrow(MailTemplatesError)
    })
  })

  it.each([
    'margin-top: calc(0px - 40px)',
    'margin-top: calc(40px/-1)',
    'text-indent: calc(0% - 9999px)',
    'letter-spacing: calc(0em - 1em)',
    'margin: 0 -1px',
    'width: -1px',
    'padding: calc(1px*-2)',
  ])('drops a negative length written any way: %s', (style) => {
    expect(sanitizeHtml(`<p style="${style}">x</p>`).removed).toEqual(['p@style'])
  })

  it('counts every spelling of one mailbox against one recipient budget', async () => {
    expect(recipientKey('Ada+test@example.com')).toBe('ada@example.com')
    expect(recipientKey('+ada@example.com')).toBe('+ada@example.com')
    // Other spellings of one mailbox share its budget.
    expect(recipientKey('ada@example.com.')).toBe('ada@example.com')
    expect(recipientKey('A.d.a+x@GoogleMail.com.')).toBe('ada@gmail.com')
    expect(recipientKey('a.da@gmail.com')).toBe(recipientKey('ada@googlemail.com'))
    // A quoted local part is one more spelling: test mails refuse it.
    expect(() => checkTest({ to: '"ada"@example.com' })).toThrow()
    // Dots elsewhere still matter.
    expect(recipientKey('a.da@example.com')).toBe('a.da@example.com')
    const t = await mailApp({ settings: { testMailsPerMinute: 2 } })
    const send = (who: ReturnType<typeof actor>, to: string) =>
      t.json('POST', `${BASE}/account.welcome/en/test`, { actor: who, body: { to } })
    expect((await send(actor('1', ['admin']), 'Ada@example.com')).status).toBe(202)
    expect((await send(actor('5', ['reader', 'tester']), 'ADA+x@example.com')).status).toBe(202)
    expect((await send(actor('6', ['reader', 'tester']), 'ada@example.com')).status).toBe(429)
  })

  it('refuses the other default-ignorable characters in sources', () => {
    for (const char of ['\u034f', '\u17b4', '\u17b5', '\u{1d173}', '\u{1d17a}'])
      expect(codes(`<p>x${char}y</p>`)).toEqual(['invalid_characters'])
  })
})
