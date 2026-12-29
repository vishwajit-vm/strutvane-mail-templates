---
"@strutvane/mail-templates": patch
---

`install:mail-templates` now installs into a teams app made by `npm create strutvane` (acceptance A-16). That installer writes `config/tenancy.ts` as JSON (`"enabled": true`, `"column": "tenant_id"`), and 0.1.0 read only a bare `enabled:` key, so it stopped with "does not say enabled: true or enabled: false plainly" and asked for `--tenancy`. A bare, `'single'` or `"double"` quoted key is now read the same way, for `enabled` and for `column` (a quoted custom column such as `"column": "team_id"` was silently ignored before, giving `tenant_id`). Anything the installer can't be sure of still stops it: a computed value, a spread, a computed or template-literal key, or the key written twice.
