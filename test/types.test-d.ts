/**
 * Type-level tests: misuse of the public API fails to compile.
 */
import { type SafeHtml, trustedHtml } from '@strutvane/framework'
import { describe, expectTypeOf, it } from 'vitest'
import { defineMailTemplate } from '../src/definition.ts'
import { MailTemplatesError, type MailTemplatesErrorCode } from '../src/errors.ts'
import { PREVIEW_SANDBOX } from '../src/index.ts'
import { TemplatedMailable } from '../src/mailable.ts'
import type { TemplateDataOf } from '../src/variables.ts'

const order = defineMailTemplate({
  key: 'orders.shipped',
  variables: {
    name: { kind: 'text', sample: 'Ada' },
    total: { kind: 'number', sample: 10 },
    express: { kind: 'boolean', sample: false },
    track: { kind: 'url', sample: 'https://example.com/t' },
    note: { kind: 'html', sample: '<b>x</b>' },
    items: {
      kind: 'list',
      fields: { title: { kind: 'text', sample: 'A' }, qty: { kind: 'number', sample: 1 } },
    },
  },
  defaults: { en: { subject: 'Shipped', html: '<p>{{ name }}</p>' } },
})

describe('public types', () => {
  it('derives the data type from the declared variables', () => {
    type Data = TemplateDataOf<typeof order.variables>
    expectTypeOf<Data['name']>().toEqualTypeOf<string>()
    expectTypeOf<Data['total']>().toEqualTypeOf<number | bigint>()
    expectTypeOf<Data['express']>().toEqualTypeOf<boolean>()
    expectTypeOf<Data['note']>().toEqualTypeOf<SafeHtml>()
    expectTypeOf<Data['items'][number]['qty']>().toEqualTypeOf<number | bigint>()
  })

  it('accepts correct data and refuses missing or mistyped values', () => {
    const data = {
      name: 'Ada',
      total: 3,
      express: true,
      track: 'https://example.com/t',
      note: trustedHtml('<i>x</i>'),
      items: [{ title: 'A', qty: 1 }],
    }
    expectTypeOf(new TemplatedMailable(order, data)).toEqualTypeOf<
      TemplatedMailable<typeof order>
    >()
    // @ts-expect-error: name is missing
    new TemplatedMailable(order, { ...data, name: undefined })
    // @ts-expect-error: total must be a number
    new TemplatedMailable(order, { ...data, total: '3' })
    // @ts-expect-error: html values must be SafeHtml (made by code), never a plain string
    new TemplatedMailable(order, { ...data, note: '<b>user input</b>' })
    // @ts-expect-error: list items need every field with its kind
    new TemplatedMailable(order, { ...data, items: [{ title: 'A' }] })
    // @ts-expect-error: options take a locale and an envelope, not a subject
    new TemplatedMailable(order, data, { envelope: { subject: 'x' } })
  })

  it('error codes are a closed union', () => {
    // @ts-expect-error: not an error code
    const bad = new MailTemplatesError('mail_templates_whatever')
    expectTypeOf(bad.code).toEqualTypeOf<MailTemplatesErrorCode>()
  })

  it('variable kinds are closed', () => {
    defineMailTemplate({
      key: 'x.y',
      // @ts-expect-error: no such kind
      variables: { when: { kind: 'date', sample: 'x' } },
      defaults: { en: { subject: 'x', html: 'x' } },
    })
    defineMailTemplate({
      key: 'x.z',
      // @ts-expect-error: a text sample must be a string
      variables: { name: { kind: 'text', sample: 3 } },
      defaults: { en: { subject: 'x', html: 'x' } },
    })
  })

  it('PREVIEW_SANDBOX is importable from the entry, literal-typed and read-only (#9)', () => {
    expectTypeOf(PREVIEW_SANDBOX.frame).toEqualTypeOf<'iframe'>()
    expectTypeOf(PREVIEW_SANDBOX.sandbox).toEqualTypeOf<''>()
    expectTypeOf(PREVIEW_SANDBOX.required).toEqualTypeOf<true>()
    expectTypeOf(PREVIEW_SANDBOX.csp).toEqualTypeOf<string>()
    // @ts-expect-error: the contract can't be loosened by a caller (sandbox tokens re-enable scripts)
    PREVIEW_SANDBOX.sandbox = 'allow-scripts'
  })
})
