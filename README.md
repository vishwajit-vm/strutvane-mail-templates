# strutvane-mail-templates

> **Status: 0.1 in development** (branch `feat/mail-templates-0.1`, not on npm yet). Design: hub [RFC-0036](https://github.com/vishwajit-vm/strutvane/blob/main/docs/rfcs/0036-mail-templates.md) (draft).

**Editable transactional mail templates** for [Strutvane](https://github.com/vishwajit-vm/strutvane) apps, in the spirit of spatie/laravel-database-mail-templates: you declare each mail in code with typed variables and a default wording; each team (tenant) can change the wording, preview it, send itself a test, publish it and roll it back, without being able to run code or break your HTML.

| | |
|---|---|
| Package | `@strutvane/mail-templates` |
| Needs | `@strutvane/framework` `^0.5.0` (peer) |
| License | MIT |

## What you get

- `defineMailTemplate()`: a key, a description, **typed variables** (`text`, `number`, `boolean`, `url`, `html`, `list`) with sample values, and a default subject / HTML / text **per locale**.
- `TemplatedMailable`: a framework `Mailable` that sends the team's published wording, or your default, in the recipient's locale (`de-AT` → `de` → the fallback locale).
- A **logic-less template language**: `{{ name }}`, `{{#items}}…{{/items}}`, `{{^trial}}…{{/trial}}`, `{{! comment }}`. Only the variables you declared; no expressions, helpers, partials or code. Every template is checked when it is saved, with line and column for each problem.
- **Safe HTML**: values are escaped (and percent-encoded inside links); the template's own markup is rebuilt by an allowlist sanitiser (no scripts, event handlers, `javascript:` links, CSS `url()`, negative lengths, invisible characters; class names get an `mt-` prefix), and a save that would lose anything is refused with the list of what would go.
- **A team's wording never stops a mail:** if a team's version can't be rendered with the real data (too large with a long list, a subject over 255 characters), the mail goes out with your default and a warning is logged.
- **Immutable versions** per team, key and locale: save, publish, roll back (publish an older number), unpublish (back to your default). The oldest unpublished versions are pruned at `maxVersions`.
- A JSON API under `/api/_mail-templates` (list, show, versions, save, preview, publish, unpublish, test, history), deny by default, and two admin screens in the ui manifest: a version history (`table-timeline`) and an editor entry for ui's future `template-editor` screen type.

## Install

```text
node strut install:mail-templates   # config/mail-templates.ts, app/policies/mail-template.policy.ts, the migration, the provider
node strut migrate
```

The installer detects tenancy from `config/tenancy.ts` (or `--tenancy` / `--no-tenancy`) and adds no `.env` keys. Installing twice changes nothing; uninstalling removes the provider and the config entry and keeps your files and data.

The policy starts by **denying everything**. Open it and say who may do what:

```ts
// app/policies/mail-template.policy.ts (excerpt)
export default class MailTemplatePolicy {
  viewAny(user: AuthUser | null): boolean {
    return user !== null && user.roles.includes('admin')
  }
  update(user: AuthUser | null, template: MailTemplate): boolean {
    return user !== null && user.roles.includes('admin') && !template.key.startsWith('billing.')
  }
  sendTest(user: AuthUser | null, template: MailTemplate): boolean {
    return user !== null && (template.to ?? '').endsWith('@your-company.example')
  }
  // view, publish: the same shape
}
```

Only a literal `true` allows; a policy that throws denies. A template the user may not `view` answers the same 404 as one that doesn't exist.

## App code

```ts
import { defineMailTemplate, mailTemplates, TemplatedMailable } from '@strutvane/mail-templates'
import { Mail } from '@strutvane/framework/facades'

export const welcome = defineMailTemplate({
  key: 'account.welcome',
  description: 'Sent right after sign-up',
  variables: {
    name: { kind: 'text', sample: 'Ada' },
    startUrl: { kind: 'url', sample: 'https://example.com/start' },
    trial: { kind: 'boolean', sample: true },
  },
  defaults: {
    en: {
      subject: 'Welcome, {{ name }}',
      html: '<p>Hi {{ name }}, <a href="{{ startUrl }}">start here</a>.</p>{{#trial}}<p>Your trial lasts 14 days.</p>{{/trial}}',
      text: 'Hi {{ name }}, start at {{ startUrl }}',
    },
  },
})

// In a provider's boot():
mailTemplates().register(welcome)

// Anywhere:
await Mail.to(user.email).send(new TemplatedMailable(welcome, { name: user.name, startUrl, trial: true }, { locale: user.locale }))
```

The data is type-checked against the variables (`html` values must be `SafeHtml` from `trustedHtml()`, never a plain string). At send time each value is checked again: a `url` must be `https:`, `http:` or `mailto:`, and nothing in a subject may contain a line break.

## Config

`config/mail-templates.ts` (every key has a safe default): `defaultLocale`, `fallbackLocale`, `locales` (`null` = the locales each template has a code default in; list more to let teams add languages), `maxVersions` (50), `maxTemplateBytes` (100,000), `maxRenderedBytes` (1,000,000), `maxListItems` (200), `testMailsPerMinute` (5), `testMailer`, `path` (`/api/_mail-templates`), `routes` (`true`). See [docs/usage.md](docs/usage.md).

## Security

**A UI that shows previews must render them in a sandboxed frame.** The editor screen entry carries the requirement (`preview`: `PREVIEW_SANDBOX`, exported): `<iframe sandbox="" srcdoc="…">` with its CSP (no scripts, no loads except https and `cid:` images, inline styles only). A UI that can't do that shows the HTML as code, as the history screen does.

See [docs/threat-model.md](docs/threat-model.md): template injection, XSS, header injection, tenant isolation (PostgreSQL row-level security and composite foreign keys), deny-by-default editing, size limits, test-mail abuse.

## Not in 0.1

Editing the framework's own mails (notifications, auth) needs a framework resolver seam; a visual editor needs ui's `template-editor` screen type; partials and layouts; queued test mails. The list of framework gaps is in RFC-0036 §10 and [NEXT.md](NEXT.md).

## Development

```text
npm ci
npm run ci      # Biome, tsc, Vitest with coverage (SQLite and PGlite in process, no Docker), tsdown
```

## License

MIT. See [LICENSE](LICENSE) and [TRADEMARKS.md](TRADEMARKS.md).
