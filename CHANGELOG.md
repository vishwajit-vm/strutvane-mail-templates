# @strutvane/mail-templates

## 0.1.4

### Patch Changes

- 7dc01d6: Accepts @strutvane/framework 0.8: the peer range and `strutvane.compat` add `^0.8.0` (now `^0.5.8 || ^0.6.0 || ^0.7.0 || ^0.8.0`), so the package installs next to framework 0.8.0 and the 0.8 CLI loads it. The lower bound is unchanged.

## 0.1.3

### Patch Changes

- 769968e: Accepts @strutvane/framework 0.7: the peer range and `strutvane.compat` become `^0.5.8 || ^0.6.0 || ^0.7.0`, so the package installs next to framework 0.7.0 and the 0.7 CLI loads it. The lower bound is unchanged.

## 0.1.2

### Patch Changes

- a4349d1: Accepts `@strutvane/framework` 0.6. The peer range and `strutvane.compat` are now `^0.5.8 || ^0.6.0`, so the package installs next to framework 0.6 and the 0.6 CLI loads it (the CLI refuses a package whose compat range does not accept its version). No code change: framework 0.5 keeps working as before.

## 0.1.1

### Patch Changes

- 2e221c8: Export `PREVIEW_SANDBOX` from the package entry, as RFC-0036 §8 says (#9). It is the frozen contract for showing a rendered preview: an `<iframe sandbox="" srcdoc="…">` with its CSP (no scripts, no forms, no loads except https and `cid:` images, inline styles only). In 0.1.0 it was defined but only reachable from inside the package, so `import { PREVIEW_SANDBOX } from '@strutvane/mail-templates'` failed; a UI that previews can now import it instead of copying the values.
- 5da2e60: `install:mail-templates` now installs into a teams app made by `npm create strutvane` (acceptance A-16). That installer writes `config/tenancy.ts` as JSON (`"enabled": true`, `"column": "tenant_id"`), and 0.1.0 read only a bare `enabled:` key, so it stopped with "does not say enabled: true or enabled: false plainly" and asked for `--tenancy`. A bare, `'single'` or `"double"` quoted key is now read the same way, for `enabled` and for `column` (a quoted custom column such as `"column": "team_id"` was silently ignored before, giving `tenant_id`). Anything the installer can't be sure of still stops it: a computed value, a spread, a computed or template-literal key, or the key written twice.
- 66cecd6: Problem answers now carry `type: "https://strutvane.dev/errors/<code>"` (for example `.../mail-templates-not-found`), spelled exactly as the framework's own problems are, instead of `about:blank` (acceptance A-03). A client that branches on `type` now sees one scheme for framework and add-on errors; `code`, `title`, `hint` and `issues` are unchanged.
- 237be82: The README's links to `docs/usage.md` and `docs/threat-model.md` now point to GitHub, so they work from the README shipped on npm, where the `docs/` folder isn't included (acceptance A-17).

## 0.1.0

### Minor Changes

- dbb867d: First release of `@strutvane/mail-templates`, editable per-tenant transactional mail templates for `@strutvane/framework` 0.5, in the spirit of spatie/laravel-database-mail-templates. Developers declare each mail once in code with `defineMailTemplate()` (a key, typed variables with sample values, and a default subject, HTML and text per locale) and send it with `TemplatedMailable`, a framework `Mailable`. Each team (tenant) may reword a mail per locale through a JSON API under `/api/_mail-templates`: every save is an immutable version, publishing moves a pointer (publishing an older version is the rollback), and "back to default" keeps the history. The template language is logic-less (`{{ name }}`, sections, inverted sections, comments), checked against the declared variables when saved, and never runs code. HTML values are escaped, and the template's markup passes an allowlist sanitiser that rebuilds the document, on save (refusing what it would remove) and on every render. Subjects never carry line breaks. `http:` links, images and `url` values are refused unless `allowHttp: true`. Preview renders with the sample data; send-test sends one mail with sample data to an address the policy allows, with per-user and per-mailbox limits counted in the framework's rate-limit store under keyed hashes, so processes sharing the store share the budget. Access is denied by default through the app's `MailTemplate` policy (`publish` separate from `update`), overrides are tenant-scoped with row-level security on PostgreSQL, and one version-history screen comes through the framework's screen registry (editing is through the API). Every user-facing text is a `mail-templates.*` message key and the error codes are registered with the framework's error registry; saves, publishes and unpublishes each log one info line. `node strut install:mail-templates` writes the config, the policy, the migration and the provider, and stops on a table-name clash or a tenancy setting it can't read. Needs `@strutvane/framework` ^0.5.8; PostgreSQL and SQLite (MySQL and MariaDB are not supported in 0.1).
