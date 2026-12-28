# NEXT.md: `feat/mail-templates-0.1`

Branch progress for `@strutvane/mail-templates` 0.1 (hub RFC-0036, draft hub#89).

## Done

- Scaffold: synced library files (tooling `origin/main`, through a temporary manifest target: this repo is not a target in tooling's `manifest.json` yet), package.json with the `strutvane` block, a `minor` changeset.
- Implementation per RFC-0036 (`src/`): definitions and registry, the template engine (parse, check, render), the HTML tokenizer and allowlist sanitiser, placeholder position rules, parts compilation, the service (versions, publish, rollback, unpublish, history, resolution with locale chain), `TemplatedMailable`, the JSON API with policies and rate limit, screens, provider, installer.
- Independent review at fc96f90 (8 items), all fixed with regression tests in `test/send-safety.test.ts`: output bytes in the render budget and a save-time bound on a template's own markup with full lists (`too_large_with_lists`, 256,000 bytes for HTML); `html` values sanitised on insertion; send-time fallback to the default when a team version fails with real data; `list_in_subject`; defaults re-checked with the app's settings at `register()`; a mailable's rendering kept per tenant; draft-parts preview needs `update`; invisible characters as references refused; values in links percent-encoded; class names prefixed `mt-`, negative CSS lengths dropped, `PREVIEW_SANDBOX` in the editor screen contract; per-recipient test-mail limit; history cursor always a visible row.
- Security review of that delta (security-reviewer): 2 medium, 2 low, 1 info, all fixed with regression tests (`test/send-safety.test.ts` "follow-up review"): text escaping and invisible-character removal in one pass; text values made well-formed and any render failure mapped to `mail_templates_render_failed`; negative lengths through `calc()` refused for margins, indent and spacing; the per-recipient limiter key folds case and `+suffix`; only the template's own text is charged to the budget (values are bounded by bytes). Also: `@` stays readable in link values; more default-ignorable characters refused.
- Security review (security-reviewer agent), two rounds: every finding fixed with a regression test for its class (`test/dos-and-hardening.test.ts`, `test/service.test.ts`), except the MySQL publish/prune race (documented limit, framework gap 8).
- Tests (*agent-reported* until the coordinator re-runs them): 11 files, unit, attack-style, fuzz (parse5 as the reference parser), SQLite + PGlite, RLS as a runtime role, HTTP through a real app, installer through the devkit kit, type-level.
- README, `docs/usage.md`, `docs/threat-model.md`.

## Implementation details that differ from the RFC draft (fold into RFC-0036 before acceptance)

- The config key in `config/index.ts` is `mailTemplates` (config keys must be identifiers), the file is `config/mail-templates.ts`.
- `sendTest` also sees `to` (RFC says so in §7; the policy stub documents it).
- A placeholder directly after `<` or `</` is refused (`placeholder_position`).
- `mail_template_versions` uses `t.timestamps()` (`created_at` and `updated_at`), not `created_at` only.
- `GET /history` also takes `published=true|false`.
- `locales: null` means the locales each template has a code default in (not any well-formed tag): bounded storage.
- A list section inside a list section is refused (`nested_list`); one 250,000-step render budget per mail (nodes and list items) with a save-time worst-case estimate (`too_much_work`).
- An `html` variable inside an attribute is refused (`html_in_attribute`); an http(s) link with a placeholder must fix `scheme://host[:port]` first, checked after references are decoded; placeholder kinds resolve in their list scope.
- Nesting deeper than 256 is reported by the sanitiser (save refused); a closing tag that closes nothing is dropped in O(1).
- Invisible characters (bidi controls, zero-width, fillers, tag characters) are refused in template sources and removed from values in the rendered subject.
- The test recipient's domain is lower-cased and punycode-encoded before the policy sees it.
- Lists (versions, history) never load bodies; compiled published versions are cached for sends only (bounded by count and size, verified against the stored parts).
- Known limit: on MySQL/MariaDB (REPEATABLE READ) a publish racing a prune can still point at a deleted version (fallback to the default with a warning) until the ORM has a row lock (gap 8).

## Framework gaps (RFC-0036 §10)

1. No `MailTemplateResolver` token (F9): only `TemplatedMailable` mails are editable.
2. The framework's mail template renderer is not exported and has no sections: own engine.
3. No shared HTML sanitiser (F20): own allowlist sanitiser.
4. ui has no form/editor screen type: the `template-editor` screen entry is inert.
5. Tenant helpers / `TenantRequiredError` (RFC-0029) not exported: matched by name.
6. `MailQueueToken` unbound: test mails are sent synchronously.
7. No `packageModel` (RFC-0029 item 8): one audited cast in `src/orm.ts`.
8. No row lock in the ORM: concurrent saves rely on the unique `(template_id, version)` index (409).
9. No request locale: the editor passes the locale in the path.

## Next

1. Done: gate `npm ci` + `npm run ci` 3x green on d0ac481 (lane a, 29 Dec 04:13–04:21 IST): 361/361 each, coverage 96.8/92.9/96.5/97.9, build OK (*agent-reported*). The coordinator re-runs it.
2. PR #1 "feat: @strutvane/mail-templates 0.1 (RFC-0036)" is open, held until RFC-0036 (hub#89) is accepted; don't merge before.
3. Add the repo to tooling's `manifest.json` (then `sync.mjs` keeps the synced files current).

## How to verify

`npm ci && npm run ci` (no Docker: SQLite and PGlite run in process).
