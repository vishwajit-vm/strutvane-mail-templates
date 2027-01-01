/**
 * Row-level security on PostgreSQL (PGlite) as a non-owner runtime role (ADR-0007 rule 4), and the
 * composite foreign key on both engines: even SQL that forgets the tenant, or names the other one,
 * sees and links nothing outside the transaction's tenant.
 */
import { runWithoutTenant, sql, unsafeRaw } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import { actor, mailApp, TENANT_A, TENANT_B, WELCOME_DATA, welcome } from './helpers/app.ts'

const PARTS = { subject: 'Team {{ name }}', html: '<p>Team</p>' }

describe('row-level security (PGlite, runtime role)', () => {
  it('saves and reads per tenant under RLS', async () => {
    const t = await mailApp({ engine: 'pglite', tenancy: true, runtimeRole: true })
    const who = await t.connection.run(sql`SELECT current_user AS u`)
    expect(who.rows[0]?.['u']).toBe('app_runtime')
    for (const tenant of [TENANT_A, TENANT_B])
      await t.as(tenant, (service) =>
        service.save(
          'account.welcome',
          'en',
          {
            parts: { ...PARTS, subject: `Team ${tenant.slice(-1)} {{ name }}` },
            baseVersion: 0,
            publish: true,
          },
          null,
        ),
      )
    const list = await t.json('GET', '/api/_mail-templates/history', {
      actor: actor('1', ['admin'], TENANT_A),
    })
    expect(list.status).toBe(200)
    expect(JSON.stringify(list.body)).toContain('Team a')
    expect(JSON.stringify(list.body)).not.toContain('Team b')
    const rendered = await t.as(TENANT_B, async (service) =>
      service.render(welcome, await service.resolve(welcome, 'en'), WELCOME_DATA),
    )
    expect(rendered.subject).toBe('Team b Grace')
  })

  it('hides every row from SQL that names no tenant, and refuses writes into another tenant', async () => {
    const t = await mailApp({ engine: 'pglite', tenancy: true, runtimeRole: true })
    await t.as(TENANT_A, (service) =>
      service.save('account.welcome', 'en', { parts: PARTS, baseVersion: 0, publish: true }, null),
    )
    const run = (statement: ReturnType<typeof sql>, tenantId?: string) =>
      t.app.run(() =>
        runWithoutTenant('attack test', () =>
          t.connection.run(
            unsafeRaw('attack test', statement),
            tenantId === undefined ? {} : { tenantId },
          ),
        ),
      )
    for (const table of ['mail_templates', 'mail_template_versions']) {
      const count = async (tenantId?: string) =>
        Number(
          (await run(sql`SELECT COUNT(*) AS n FROM ${sql.id(table)}`, tenantId)).rows[0]?.['n'],
        )
      // RLS would show the runtime role no rows without a tenant, so framework 0.8 refuses the
      // statement instead of answering 0 (framework#188).
      await expect(count()).rejects.toMatchObject({ code: 'tenant_bypass_blocked_by_rls' })
      expect(await count(TENANT_A)).toBe(1)
      expect(await count(TENANT_B)).toBe(0)
    }
    const [template] = (await run(sql`SELECT id FROM mail_templates`, TENANT_A)).rows
    await expect(
      run(
        sql`INSERT INTO mail_templates (tenant_id, key, locale, latest_version) VALUES (${TENANT_A}, 'x.y', 'en', 0)`,
        TENANT_B,
      ),
    ).rejects.toThrow()
    await expect(
      run(
        sql`INSERT INTO mail_template_versions (tenant_id, template_id, version, subject, html) VALUES (${TENANT_B}, ${template?.['id']}, 9, 's', 'h')`,
        TENANT_B,
      ),
    ).rejects.toThrow()
    await expect(
      run(sql`UPDATE mail_template_versions SET html = '<script>pwned</script>'`, TENANT_B),
    ).resolves.toMatchObject({ rowsAffected: 0 })
  })
})

describe('composite tenant foreign key (every engine)', () => {
  for (const engine of ['sqlite', 'pglite'] as const)
    it(`refuses a version of one tenant pointing at another tenant’s template, even in raw SQL (${engine})`, async () => {
      const t = await mailApp({ engine, tenancy: true })
      await t.as(TENANT_A, (service) =>
        service.save(
          'account.welcome',
          'en',
          { parts: PARTS, baseVersion: 0, publish: false },
          null,
        ),
      )
      const [template] = await t.raw(sql`SELECT id FROM mail_templates`)
      const insert = (tenant: string, version: number) =>
        t.app.run(() =>
          runWithoutTenant('attack test', () =>
            t.connection.run(
              unsafeRaw(
                'attack test',
                sql`INSERT INTO mail_template_versions (tenant_id, template_id, version, subject, html, created_at, updated_at) VALUES (${tenant}, ${template?.['id']}, ${version}, 's', 'h', '2026-12-28', '2026-12-28')`,
              ),
              { tenantId: tenant },
            ),
          ),
        )
      await expect(insert(TENANT_B, 2)).rejects.toThrow()
      // The control: the same row in the template's own tenant is accepted.
      await expect(insert(TENANT_A, 3)).resolves.toBeDefined()
    })
})
