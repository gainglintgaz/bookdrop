import type { VercelRequest, VercelResponse } from '@vercel/node'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>
const { tables, failInsert, sendEmail } = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  failInsert: { table: '' },
  sendEmail: vi.fn(),
}))

// Small in-memory stand-in for the database client: filters, inserts and updates.
vi.mock('../api/_lib/supabase.js', () => ({
  supabaseAdmin: {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = []
      let patch: Row | null = null
      let deleting = false
      const rows = () => (tables[table] ?? []).filter(r => filters.every(f => f(r)))
      const settle = () => {
        if (patch) rows().forEach(r => Object.assign(r, patch))
        if (deleting) tables[table] = tables[table].filter(r => !filters.every(f => f(r)))
        return { data: rows(), count: rows().length, error: null }
      }
      const query = {
        select: () => query,
        update: (p: Row) => { patch = p; return query },
        delete: () => { deleting = true; return query },
        eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return query },
        gte: (k: string, v: number) => { filters.push(r => (r[k] as number) >= v); return query },
        lte: (k: string, v: number) => { filters.push(r => (r[k] as number) <= v); return query },
        limit: () => query,
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        insert: async (row: Row) => {
          if (failInsert.table === table) return { error: { code: 'PGRST205', message: 'insert refused' } }
          if (table === 'auto_reminder_claims' && tables[table].some(r => r.idempotency_key === row.idempotency_key)) {
            return { error: { code: '23505', message: 'duplicate claim' } }
          }
          ;(tables[table] ??= []).push(row)
          return { error: null }
        },
        then: (done: (v: unknown) => unknown) => Promise.resolve(settle()).then(done),
      }
      return query
    },
  },
}))
vi.mock('../api/_lib/resend.js', () => ({ sendEmail }))

import autoReminders from '../api/cron/auto-reminders'
import engagementEmails from '../api/cron/engagement-emails'

const accepted = { success: true, emailId: 'e1' }
const refused = { success: false, error: 'Too many requests', definitivelyRejected: true }

async function run(handler: typeof autoReminders) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() }
  await handler(
    { headers: { authorization: 'Bearer test-secret' } } as VercelRequest,
    res as unknown as VercelResponse,
  )
  return res.json.mock.calls[0][0]
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-10T14:00:00Z'))
  vi.stubEnv('CRON_SECRET', 'test-secret')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  sendEmail.mockReset().mockResolvedValue(accepted)
  failInsert.table = ''
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, {
    reminder_schedules: [{ client_id: 'c', reminder_number: 1, day_of_month: 10, is_active: true }],
    reminder_log: [],
    auto_reminder_claims: [],
    clients: [{
      id: 'c', is_active: true, bookkeeper_id: 'b', business_name: 'Acme', contact_email: 'acme@example.com',
      portal_token: 't', created_at: '2026-01-01T00:00:00Z',
      bookkeepers: { id: 'b', full_name: 'Bo', practice_name: 'Bo Books', reply_to_email: 'bo@example.com' },
    }],
    document_requirements: [{ id: 'r', client_id: 'c', label: 'Bank statement', required: true }],
    document_uploads: [],
    bookkeepers: [{ id: 'b', email: 'bo@example.com', full_name: 'Bo', plan: 'starter', created_at: '2026-10-11T00:00:00Z' }],
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('does not record a refused reminder and reports it', async () => {
  sendEmail.mockResolvedValue(refused)
  const result = await run(autoReminders)
  expect(tables.reminder_log).toHaveLength(0)
  expect(result).toMatchObject({ success: false, sent: 0, failed: 1 })
  expect(result.errors[0]).toContain('provider rejected the reminder')
  expect(tables.auto_reminder_claims).toHaveLength(0)
})

it('sends a refused reminder on the next daily run, once', async () => {
  sendEmail.mockResolvedValueOnce(refused)
  await run(autoReminders)
  vi.setSystemTime(new Date('2026-11-11T14:00:00Z'))
  expect(await run(autoReminders)).toMatchObject({ success: true, sent: 1 })
  expect(tables.reminder_log).toHaveLength(1)
  vi.setSystemTime(new Date('2026-11-12T14:00:00Z'))
  expect(await run(autoReminders)).toMatchObject({ sent: 0 })
  expect(sendEmail).toHaveBeenCalledTimes(2)
})

it('stops retrying after three days', async () => {
  vi.setSystemTime(new Date('2026-11-14T14:00:00Z'))
  await run(autoReminders)
  expect(sendEmail).not.toHaveBeenCalled()
})

it('sends only the newest reminder when two are waiting', async () => {
  tables.reminder_schedules.push({ client_id: 'c', reminder_number: 2, day_of_month: 11, is_active: true })
  vi.setSystemTime(new Date('2026-11-11T14:00:00Z'))
  await run(autoReminders)
  expect(tables.reminder_log.map(r => r.reminder_number)).toEqual([2])
})

it('does not chase a client who was added after the reminder day', async () => {
  tables.clients[0].created_at = '2026-11-11T09:00:00Z'
  vi.setSystemTime(new Date('2026-11-11T14:00:00Z'))
  await run(autoReminders)
  expect(sendEmail).not.toHaveBeenCalled()
})

it('says so when a sent reminder could not be recorded', async () => {
  failInsert.table = 'reminder_log'
  const result = await run(autoReminders)
  expect(result).toMatchObject({ success: false, sent: 1 })
  expect(result.errors[0]).toMatch(/sent but not recorded/)
})

it('does not resend an accepted reminder after an audit failure and the provider window expires', async () => {
  const acceptedAt = new Map<string, number>()
  let deliveries = 0
  sendEmail.mockImplementation(async ({ idempotencyKey }: { idempotencyKey: string }) => {
    const previous = acceptedAt.get(idempotencyKey)
    if (previous === undefined || Date.now() - previous >= 24 * 60 * 60 * 1000) {
      acceptedAt.set(idempotencyKey, Date.now())
      deliveries++
    }
    return accepted
  })

  failInsert.table = 'reminder_log'
  expect(await run(autoReminders)).toMatchObject({ success: false, sent: 1 })
  expect(tables.reminder_log).toHaveLength(0)

  failInsert.table = ''
  vi.setSystemTime(new Date('2026-11-11T14:01:00Z'))
  const retry = await run(autoReminders)
  expect(deliveries).toBe(1)
  expect(retry.sent).toBe(0)
})

it('does not count a refused engagement email, or downgrade a person who was not told', async () => {
  sendEmail.mockResolvedValue(refused) // account is 30 days old with no uploads
  expect(await run(engagementEmails)).toMatchObject({ ok: false, sent: 0, failed: 1 })
  expect(tables.bookkeepers[0].plan).toBe('starter')
})

it('counts an accepted engagement email as before', async () => {
  expect(await run(engagementEmails)).toMatchObject({ ok: true, sent: 1 })
  expect(tables.bookkeepers[0].plan).toBe('free')
})

it('retries a client who was added on the reminder day itself', async () => {
  tables.clients[0].created_at = '2026-11-10T09:00:00' // the run is later that day
  sendEmail.mockResolvedValueOnce(refused)
  await run(autoReminders)
  vi.setSystemTime(new Date('2026-11-11T14:00:00Z'))
  expect(await run(autoReminders)).toMatchObject({ success: true, sent: 1 })
})

it('lets only one concurrent run call the email provider', async () => {
  const runs = await Promise.all([run(autoReminders), run(autoReminders)])
  expect(runs.map(result => result.sent).sort()).toEqual([0, 1])
  expect(sendEmail).toHaveBeenCalledTimes(1)
  expect(tables.auto_reminder_claims).toHaveLength(1)
  expect(tables.reminder_log).toHaveLength(1)
})

it('keeps the claim when the send outcome is unknown', async () => {
  sendEmail.mockResolvedValueOnce({ success: false, error: 'connection reset', definitivelyRejected: false })
  const result = await run(autoReminders)
  expect(result).toMatchObject({ success: false, sent: 0, failed: 1 })
  expect(result.errors[0]).toContain('delivery outcome unknown; claim retained')
  expect(tables.reminder_log).toHaveLength(0)

  vi.setSystemTime(new Date('2026-11-11T14:01:00Z'))
  expect(await run(autoReminders)).toMatchObject({ sent: 0, skipped: 1 })
  expect(sendEmail).toHaveBeenCalledTimes(1)
})

it('does not send when it cannot claim the reminder', async () => {
  failInsert.table = 'auto_reminder_claims'
  const result = await run(autoReminders)
  expect(result).toMatchObject({ success: false, sent: 0, failed: 1 })
  expect(result.errors[0]).toContain('could not claim reminder (PGRST205)')
  expect(sendEmail).not.toHaveBeenCalled()
})

it('uses another key for another client, month and reminder number', async () => {
  tables.clients.push({ ...tables.clients[0], id: 'd' })
  tables.reminder_schedules.push({ client_id: 'd', reminder_number: 1, day_of_month: 10, is_active: true })
  await run(autoReminders)
  vi.setSystemTime(new Date('2026-12-10T14:00:00Z'))
  await run(autoReminders)
  tables.reminder_schedules[0].reminder_number = 2
  await run(autoReminders)
  const keys = sendEmail.mock.calls.map(([email]) => email.idempotencyKey)
  expect(keys).toEqual([
    'auto-reminder/c/2026-11/1', 'auto-reminder/d/2026-11/1',
    'auto-reminder/c/2026-12/1', 'auto-reminder/d/2026-12/1',
    'auto-reminder/c/2026-12/2',
  ])
})
