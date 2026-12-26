import type { VercelRequest, VercelResponse } from '@vercel/node'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>
const { tables, failInsert, sendEmail } = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  failInsert: { on: false },
  sendEmail: vi.fn(),
}))

// Small in-memory stand-in for the database client: filters, inserts and updates.
vi.mock('../api/_lib/supabase.js', () => ({
  supabaseAdmin: {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = []
      let patch: Row | null = null
      const rows = () => (tables[table] ?? []).filter(r => filters.every(f => f(r)))
      const settle = () => {
        if (patch) rows().forEach(r => Object.assign(r, patch))
        return { data: rows(), count: rows().length, error: null }
      }
      const query = {
        select: () => query,
        update: (p: Row) => { patch = p; return query },
        eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return query },
        gte: (k: string, v: number) => { filters.push(r => (r[k] as number) >= v); return query },
        lte: (k: string, v: number) => { filters.push(r => (r[k] as number) <= v); return query },
        limit: () => query,
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        insert: async (row: Row) => {
          if (failInsert.on) return { error: { message: 'insert refused' } }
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
const refused = { success: false, error: 'Too many requests' }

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
  failInsert.on = false
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, {
    reminder_schedules: [{ client_id: 'c', reminder_number: 1, day_of_month: 10, is_active: true }],
    reminder_log: [],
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
  expect(result.errors[0]).toContain('Too many requests')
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
  failInsert.on = true
  const result = await run(autoReminders)
  expect(result).toMatchObject({ success: false, sent: 1 })
  expect(result.errors[0]).toMatch(/sent but not recorded/)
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
