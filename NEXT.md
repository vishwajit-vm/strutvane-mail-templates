# NEXT.md: `feat/mail-templates-0.1`

Branch progress for `@strutvane/mail-templates` 0.1 (hub RFC-0036, draft hub#89).

## Done

- Scaffold: synced library files (tooling `origin/main`, through a temporary manifest target: this repo is not a target in tooling's `manifest.json` yet), package.json with the `strutvane` block, a `minor` changeset.

## Half-done / next

1. Implementation per RFC-0036 (src/).
2. Tests (unit, fuzz, SQLite + PGlite, HTTP, type-level).
3. Gate 3x, security review, PR (held until RFC-0036 is accepted).

## How to verify

`npm ci && npm run ci` (no Docker: SQLite and PGlite run in process).
