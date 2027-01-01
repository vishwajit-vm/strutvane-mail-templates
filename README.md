# strutvane-mail-templates

[![npm](https://img.shields.io/npm/v/@strutvane/mail-templates)](https://www.npmjs.com/package/@strutvane/mail-templates)

**npm:** [`@strutvane/mail-templates`](https://www.npmjs.com/package/@strutvane/mail-templates) · **Changelog:** [CHANGELOG.md](CHANGELOG.md) · **Docs:** [strutvane-docs.vercel.app](https://strutvane-docs.vercel.app/)

> **Status:** 0.1.0 is released on npm; changes are listed in the [CHANGELOG](CHANGELOG.md). Design: hub [RFC-0036](https://github.com/vishwajit-vm/strutvane/blob/main/docs/rfcs/0036-mail-templates.md) (accepted, hub#89).

**Editable transactional mail templates** for [Strutvane](https://github.com/vishwajit-vm/strutvane) apps, in the spirit of spatie/laravel-database-mail-templates: you declare each mail in code with typed variables and a default wording; each team (tenant) can change the wording, preview it, send itself a test, publish it and roll it back, without being able to run code or break your HTML.

| | |
|---|---|
| Package | `@strutvane/mail-templates` |
| Needs | `@strutvane/framework` `^0.5.8 || ^0.6.0 || ^0.7.0 || ^0.8.0` (peer) |
| Databases | PostgreSQL, SQLite. **MySQL and MariaDB are not supported in 0.1** (not tested in CI; see [Databases](#databases)) |
| License | MIT © Vishwajit Mall |

## What you get

- `defineMailTemplate()`: a key, a description, **typed variables** (`text`, `number`, `boolean`, `url`, `html`, `list`) with sample values, and a default subject / HTML / text **per locale**.
- `TemplatedMailable`: a framework `Mailable` that sends the team's published wording, or your default, in the recipient's locale (`de-AT` → `de` → the fallback locale).
- A **logic-less template language**: `{{ name }}`, `{{#items}}…{{/items}}`, `{{^trial}}…{{/trial}}`, `{{! comment }}`. Only the variables you declared; no expressions, helpers, partials or code. Every template is checked when it is saved, with line and column for each problem.
- **Safe HTML**: values are escaped (and percent-encoded inside links); the template's own markup is rebuilt by an allowlist sanitiser (no scripts, event handlers, `javascript:` links, CSS `url()`, negative lengths, invisible characters; class names get an `mt-` prefix), and a save that would lose anything is refused with the list of what would go.
- **A team's wording never stops a mail:** if a team's version can't be rendered with the real data (too large with a long list, a subject over 255 characters), the mail goes out with your default and a warning is logged.
- **Immutable versions** per team, key and locale: save, publish, roll back (publish an older number), unpublish (back to your default). The oldest unpublished versions are pruned at `maxVersions`.
- A JSON API under `/api/_mail-templates` (list, show, versions, save, preview, publish, unpublish, test, history), deny by default. Editing goes through this API; the ui manifest gets one screen, the version history (`table-timeline`, at `uiPath`, permission `mail_templates.view`, shown only to users the policy's `viewAny` allows, and only inside a team when tenancy is on).
- Every user-facing text (problem titles and hints, issue messages, the `[Test]` subject prefix, screen labels) is a `mail-templates.*` message key. The package ships English only and registers it with `app.addMessages()`; an app translates or rewords a key by adding its own catalog with `app.addMessages(defineMessages('de', { … }))` from one of its providers' `boot()` (for the same key and locale, the catalog registered later wins). The framework doesn't load a `lang/<locale>/` folder by itself yet. The error codes are registered with the framework's error registry.
- One info log line per save, publish, unpublish and test mail (key, locale, version, actor id; never the wording, data or recipient).

## Install

```text
node strut install:mail-templates   # config/mail-templates.ts, app/policies/mail-template.policy.ts, the migration, the provider
node strut migrate
```

The installer reads tenancy from `config/tenancy.ts` and adds no `.env` keys. It only decides on its own when the file holds one plain `enabled: true` or `enabled: false`, with the key bare or quoted (so the JSON-style file `npm create strutvane` writes, `"enabled": true`, is read), or there is no tenancy config at all (off); if `enabled` is computed (`env(...)`, a variable, a spread, a shared object) or the config is another file type, it stops and asks for `--tenancy` or `--no-tenancy`. It also stops, before writing anything, if the app already declares a `mail_templates` or `mail_template_versions` table (in a migration or a model). Installing twice changes nothing; uninstalling removes the provider and the config entry and keeps your files and data.

At runtime, a request that arrives with a current team while tenancy reads as off is refused (503 `mail_templates_unavailable`, logged once per process): the tables would hold no tenant column to keep teams apart.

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

The data is type-checked against the variables (`html` values must be `SafeHtml` from `trustedHtml()`, never a plain string). At send time each value is checked again: a `url` must be `https:` or `mailto:` (`http:` only with `allowHttp: true`), and nothing in a subject may contain a line break.

**`http:` is refused by default**, in `url` values, in links and images of the template's markup, and in `html` values (their `http:` links are dropped). Set `allowHttp: true` for local development with an `http://` app URL; outside the `local` environment the provider then logs a warning at boot. Links written into the plain-text part are text and aren't checked.

## Config

`config/mail-templates.ts` (every key has a safe default): `defaultLocale`, `fallbackLocale`, `locales` (`null` = the locales each template has a code default in; list more to let teams add languages), `maxVersions` (50), `maxTemplateBytes` (100,000), `maxRenderedBytes` (1,000,000), `maxListItems` (200), `testMailsPerMinute` (5), `testMailer`, `path` (`/api/_mail-templates`), `routes` (`true`), `allowHttp` (`false`), `uiPath` (`/mail-templates`, the history screen's path), `permissions: { view }` (`mail_templates.view`, the screen's permission). See [docs/usage.md](https://github.com/vishwajit-vm/strutvane-mail-templates/blob/main/docs/usage.md).

**Test-mail limits** (`testMailsPerMinute` per user in a team and per recipient mailbox) are counted in the framework's rate-limit store (`RateLimitStoreToken`), so every process of the app shares them when that store is shared (Redis, the database). The keys are HMACs of the user and the mailbox under a subkey derived from the app key (`KeyringToken`), so the store never holds an address. With the default in-memory store each process counts alone; the provider says so at boot.

## Databases

PostgreSQL (with row-level security as a non-owner role) and SQLite are tested in CI. MySQL and MariaDB are **not supported in 0.1**: there is no CI leg for them, and a publish racing a prune can still point at a removed version there (RFC-0036 §10 gap 8).

## Security

**A UI that shows previews must render them in a sandboxed frame.** The package registers no editor screen in 0.1; any UI that previews (your own, or ui's future editor) shows the preview only in `<iframe sandbox="" srcdoc="…">` with this CSP (no scripts, no forms, no loads except https and `cid:` images, inline styles only):

```text
default-src 'none'; img-src https: cid:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'
```

From 0.1.1 the package exports this contract as `PREVIEW_SANDBOX` (`import { PREVIEW_SANDBOX } from '@strutvane/mail-templates'`): import it instead of copying the values, so a later tightening reaches your UI with the upgrade. A UI that can't do that shows the HTML as code, as the history screen does.

See [docs/threat-model.md](https://github.com/vishwajit-vm/strutvane-mail-templates/blob/main/docs/threat-model.md): template injection, XSS, header injection, tenant isolation (PostgreSQL row-level security and composite foreign keys), deny-by-default editing, size limits, test-mail abuse.

## Not in 0.1

Editing the framework's own mails (notifications, auth) needs a framework resolver seam; an editor screen needs ui's `template-editor` screen type (editing is through the JSON API until then); MySQL/MariaDB; partials and layouts; queued test mails. The list of framework gaps is in RFC-0036 §10 and [NEXT.md](NEXT.md).

## Development

```text
npm ci
npm run ci      # Biome, tsc, Vitest with coverage (SQLite and PGlite in process, no Docker), tsdown
```

## Author

Strutvane is created and maintained by **Vishwajit Mall** — [@vishwajitvm](https://github.com/vishwajitvm) · vishwajitmall50@gmail.com

Trademarks: see [TRADEMARKS.md](TRADEMARKS.md).

## License

[MIT](LICENSE) © Vishwajit Mall. See also [TRADEMARKS.md](TRADEMARKS.md).
