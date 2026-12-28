# Threat model: `@strutvane/mail-templates` 0.1

Who writes what: **developers** write definitions and defaults in code (trusted). **Team admins** write template sources through the API (untrusted: they may be malicious, or their account may be taken over). **Recipients** see rendered mail in any mail client, including web mail that renders HTML inside its own page. **Other admins** see previews and history.

| # | Threat | Defence | Tests |
|---|---|---|---|
| T1 | Template injection / SSTI: a template runs code or reads objects it shouldn't | Logic-less grammar parsed by a linear scanner; only declared variables, looked up in a `Map` built from own properties; forbidden names (`__proto__`, `constructor`, …); no `eval`, `new Function` or dynamic property access on caller objects | `test/template.test.ts`, code-rules grep in `test/units.test.ts` |
| T2 | XSS in the HTML part: scripts, handlers, `javascript:` links, CSS tricks, parser differentials | Values escaped; markup rebuilt by an allowlist sanitiser on save (refused with `unsafe_html` if anything would be removed) and again on every render; placeholder positions limited; fuzzed against parse5 | `test/sanitize.test.ts` (fuzz 3,000 runs), `test/compose.test.ts` |
| T3 | Header injection in the subject (and test-mail recipient) | Subject source and rendered subject refuse CR, LF and other control characters; `to` must be one plain address (`isValidAddress`) | `test/compose.test.ts`, `test/http.test.ts` |
| T4 | Cross-tenant read or write | Every query in the tenant transaction; PostgreSQL row-level security as a non-owner role; composite `(tenant, template_id)` foreign key; ids from another team answer 404 | `test/rls.test.ts`, `test/http.test.ts` (tenancy) |
| T5 | Editing without permission, or learning which templates exist | Deny-by-default policy written by the installer; only a literal `true` allows; `view` denial and unknown keys give the same 404; history filtered per key | `test/http.test.ts` |
| T6 | Resource exhaustion: huge templates, deep nesting, huge lists, many versions | `maxTemplateBytes`, `MAX_DEPTH` 8, `MAX_TAGS` 2,000, `maxRenderedBytes`, `maxListItems`, `maxVersions` pruning, page sizes ≤ 100, issue lists ≤ 20 | `test/template.test.ts`, `test/service.test.ts` |
| T7 | Test mails as a spam relay or phishing tool | `sendTest` policy sees the recipient; sample data only; `[Test]` subject prefix; per-user rate limit; the recipient is never logged | `test/http.test.ts` |
| T8 | A broken or stale database row stops real mail | Resolution falls back to the code default and logs a warning (error name only) | `test/service.test.ts` |
| T9 | Secrets or personal data in logs | Logs only through the framework logger; no template sources, data or addresses in log fields | `test/http.test.ts` |
