# Using `@strutvane/mail-templates`

Design and every rule's reason: hub RFC-0036. This page is the short version for app developers.

## The template language

| Tag | Meaning |
|---|---|
| `{{ name }}` | a declared variable (escaped for the part it is in) |
| `{{#items}}…{{/items}}` | a `list`: repeat for each item, with the item's fields as variables |
| `{{#trial}}…{{/trial}}` / `{{^trial}}…{{/trial}}` | a `boolean`: show when true / when false |
| `{{! note }}` | a comment, never rendered |

A list section can't open inside another list section (`nested_list`): list fields are plain values, and repeating a list per item of a list multiplies the work of every send. A template whose worst case (every list at `maxListItems`) would take more than 250,000 render steps is refused (`too_much_work`): keep list sections short.

Nothing else: no expressions, helpers, partials, triple braces, dotted paths or delimiter changes. A tag that isn't one of these is a save error with its line and column. A variable that isn't declared is an error, and names like `constructor` or `__proto__` can never be declared.

Kinds:

| Kind | Value at send time | Where it may stand |
|---|---|---|
| `text` | string | anywhere (no line breaks in the subject; invisible characters are removed from the subject) |
| `number` | finite number or bigint | anywhere |
| `boolean` | boolean | as a section only |
| `url` | `https:`, `http:` or `mailto:` URL, at most 2,048 characters | anywhere; the only kind that may start an `href` or `src` |
| `html` | `SafeHtml` (from `trustedHtml()` in your code) | the HTML part only; sanitised again on every render |
| `list` | array of objects with the declared fields, at most `maxListItems` | as a section only |

## Where placeholders may stand in HTML

In text and inside quoted attribute values. Never in a tag or attribute name, an unquoted value, a `style` attribute, or directly after `<`; an `html` variable never inside an attribute. An `href` or `src` with a placeholder must start with a `url` variable, or with a literal that fixes where it points: `https://host/` (scheme, host and a `/`, `?` or `#`), `mailto:`, `cid:` or `#`. So `href="https://example.com/orders/{{ id }}"` is fine, `href="https:{{ x }}"` is not (the value would choose the host). The check reads the link after character references are decoded, so `&#64;` or `&#47;` can't hide an `@` or `/`.

Elements nested deeper than 256 are reported like any other removed markup, so the save is refused; a closing tag that closes nothing is dropped.

## Which wording is sent

Teams edit only allowed locales: with `locales: null` (the default), the locales the template has a code default in; with a list, those. Every (key, locale) keeps up to `maxVersions` versions, so the set is bounded.

For each locale in the chain (the mailable's locale, its language, `defaultLocale`, `fallbackLocale`): the team's published version, then your code default. A database error never stops a mail: the package logs a warning (the error's name only) and uses your default.

## HTTP API (under `path`, default `/api/_mail-templates`)

| Route | Needs |
|---|---|
| `GET /` | `viewAny`; lists templates the user may `view` |
| `GET /{key}` | `view` (404 otherwise) |
| `GET /{key}/{locale}/versions?cursor=&limit=` | `view` |
| `GET /{key}/{locale}/versions/{n}` | `view` |
| `POST /{key}/{locale}/versions` `{ subject, html, text?, baseVersion?, publish? }` | `update` (and `publish` with `publish: true`); `baseVersion` gives a 409 on a concurrent save |
| `POST /{key}/{locale}/preview` `{}` / `{ version }` / `{ subject, html, text? }` | `view`; renders with the sample data |
| `POST /{key}/{locale}/publish` `{ version }` | `publish` (rollback = an older version) |
| `POST /{key}/{locale}/unpublish` | `publish` (back to the code default) |
| `POST /{key}/{locale}/test` `{ to, version? }` | `view` and `sendTest` (which sees `to`, with the domain lower-cased and in punycode); rate-limited per user |
| `GET /history?cursor=&limit=&key=&locale=&published=` | `viewAny`; entries the user may `view` |
| `GET /history/{id}` | `view` on its key |

Errors are RFC 9457 problems with a stable `code` (`mail_templates_*`) and, for a 422, `issues` with `field`, `code` and a catalog message.
