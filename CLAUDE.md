# CLAUDE.md: Strutvane Mail templates (`@strutvane/mail-templates`)

Project memory for Claude Code in this repository. Keep it short, accurate and current.

## Ecosystem memory (shared by every Strutvane repo)

@.claude/ECOSYSTEM.md

## What this repo is

Editable, per-tenant transactional mail templates for Strutvane apps (spatie/laravel-database-mail-templates): templates declared in code with typed variables and per-locale defaults, per-team overrides with immutable versions, publish and rollback, a logic-less template language, an allowlist HTML sanitiser, preview and send-test, a policy-checked JSON API under `/api/_mail-templates`. An **add-on**: depends only on `@strutvane/framework` (peer + dev, `^0.5.8`; dev pinned to 0.5.8) through its public subpaths, never on another add-on. Design: hub RFC-0036 (`docs/rfcs/0036-mail-templates.md`), accepted in hub#89 (decision #172) with nine package follow-ups (RFC §17), done on this branch.

## Status

- 0.1 in development on `feat/mail-templates-0.1` (version `0.0.0` + a minor changeset → `0.1.0`). Not on npm. See `NEXT.md` and `RELEASE-READINESS.md`.
- Not yet a target in strutvane-tooling's `manifest.json`: the synced files were written by tooling's `sync.mjs` from `origin/main` through a temporary target (see NEXT.md).

## Commands

- `npm run ci`: Biome → tsc → Vitest with coverage (90/90/85/90) → tsdown. No Docker: SQLite (`node:sqlite`) and PGlite run in process.

## Code map

- `src/definition.ts`, `src/variables.ts`, `src/names.ts`, `src/registry.ts`: what a template is (code side).
- `src/template/`: the logic-less language (`parse.ts` → `check.ts` → `render.ts`).
- `src/html/`: tokenizer, entities, CSS allowlist, the sanitiser, and the placeholder position rules.
- `src/compose.ts`: checks and renders the three parts together (save-time and send-time rules).
- `src/service.ts` (+ `src/orm.ts`): versions, publish, rollback, history, resolution.
- `src/mailable.ts`: `TemplatedMailable` and the test mail.
- `src/http/`: the JSON API (handlers, query parsing, responses); `src/policy.ts`, `src/rate-limit.ts`.
- `src/provider.ts`, `src/screens.ts` (history screen only), `src/messages.ts` (the one English catalog; every user-facing text is a `mail-templates.*` key), `src/settings.ts`; `src/installer.ts` + `src/install/stubs.ts` + `src/install/clash.ts` (table-name clash scan).
- MySQL/MariaDB are unsupported in 0.1 (README); `http:` is refused unless `allowHttp`.
- Tests: `test/follow-ups.test.ts` covers the RFC §17 follow-ups; `test/helpers/app.ts` boots a real app on SQLite or PGlite (optionally as a non-owner runtime role for RLS).
