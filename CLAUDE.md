# CLAUDE.md: Strutvane Mail templates (`@strutvane/mail-templates`)

Project memory for Claude Code in this repository. Keep it short, accurate and current.

## Ecosystem memory (shared by every Strutvane repo)

@.claude/ECOSYSTEM.md

## What this repo is

Editable, per-tenant transactional mail templates for Strutvane apps (spatie/laravel-database-mail-templates): templates declared in code with typed variables and per-locale defaults, per-team overrides with immutable versions, publish and rollback, a logic-less template language, an allowlist HTML sanitiser, preview and send-test, a policy-checked JSON API under `/api/_mail-templates`. An **add-on**: depends only on `@strutvane/framework` (peer + dev, `^0.5.0`; dev pinned to 0.5.8) through its public subpaths, never on another add-on. Design: hub RFC-0036 (`docs/rfcs/0036-mail-templates.md`).

## Status

- 0.1 in development on `feat/mail-templates-0.1` (version `0.0.0` + a minor changeset → `0.1.0`). Not on npm. See `NEXT.md` and `RELEASE-READINESS.md`.
- Not yet a target in strutvane-tooling's `manifest.json`: the synced files were written by tooling's `sync.mjs` from `origin/main` through a temporary target (see NEXT.md).

## Commands

- `npm run ci`: Biome → tsc → Vitest with coverage (90/90/85/90) → tsdown. No Docker: SQLite (`node:sqlite`) and PGlite run in process.
