import type { VercelRequest, VercelResponse } from '@vercel/node'
import { beforeEach, expect, it, vi } from 'vitest'
import handler from '../api/notify-upload'

const { from, sendEmail } = vi.hoisted(() => ({ from: vi.fn(), sendEmail: vi.fn() }))
vi.mock('../api/_lib/supabase.js', () => ({ supabaseAdmin: { from } }))
vi.mock('../api/_lib/resend.js', () => ({ sendEmail }))

const body = {
  clientId: 'c', bookkeeperId: 'b', fileName: 'doc.pdf', portalToken: 'test', periodYear: 2026, periodMonth: 5,
}
const bookkeeper = { email: 'test@example.com', notify_on_any_upload: false, notify_on_complete: false }
const client = { business_name: 'Acme', contact_name: 'Sam' }
const disabled = { success: true, notified: false, reason: 'Notifications disabled for this event' }
const reads = ['clients', 'bookkeepers', 'clients']
const allReads = [...reads, 'document_requirements', 'document_uploads']

beforeEach(() => {
  vi.resetAllMocks()
  sendEmail.mockResolvedValue({ success: true })
})

async function request({
  method = 'POST', fields = body, token = true, preferences = bookkeeper, complete = true,
  clientResult = { data: client },
}: {
  method?: string
  fields?: typeof body
  token?: boolean
  preferences?: typeof bookkeeper | null
  complete?: boolean
  clientResult?: { data: typeof client | null, error?: { message: string } }
} = {}) {
  const rows = [
    { data: token ? { id: 'c' } : null },
    { data: preferences },
    clientResult,
    { data: [{ id: 'r', required: true }] },
    { data: complete ? [{ requirement_id: 'r' }] : [] },
  ]
  from.mockImplementation(() => ({
    ...rows.shift(),
    select() { return this },
    eq() { return this },
    maybeSingle() { return this },
  }))
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() }
  await handler({ method, body: fields, headers: {} } as VercelRequest, res as unknown as VercelResponse)
  return {
    status: res.status.mock.calls[0][0],
    json: res.json.mock.calls[0][0],
    reads: from.mock.calls.map(([table]) => table),
  }
}

it('skips completion reads when both notifications are disabled', async () => {
  expect(await request()).toEqual({ status: 200, json: disabled, reads })
  expect(sendEmail).not.toHaveBeenCalled()
})

it.each([
  [{ method: 'GET' }, 405, 'Method not allowed', []],
  [{ fields: { ...body, fileName: '' } }, 400, 'Missing required fields', []],
  [{ fields: { ...body, portalToken: '' } }, 403, 'Missing portal token', []],
  [{ token: false }, 403, 'Invalid portal token', ['clients']],
  [{ preferences: null }, 404, 'Bookkeeper not found', ['clients', 'bookkeepers']],
  [{ clientResult: { data: null } }, 404, 'Client not found', reads],
] as const)('preserves validation for %j', async (options, status, error, expectedReads) => {
  expect(await request(options)).toEqual({ status, json: { error }, reads: expectedReads })
  expect(sendEmail).not.toHaveBeenCalled()
})

it('still reports client lookup errors when notifications are disabled', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const clientResult = { data: null, error: { message: 'lookup failed' } }
    expect(await request({ clientResult })).toEqual({
      status: 200, json: { success: true, notified: false, error: 'lookup failed' }, reads,
    })
    expect(sendEmail).not.toHaveBeenCalled()
  } finally {
    log.mockRestore()
  }
})

it.each([
  ['notify_on_any_upload', false, 'Acme — New upload: doc.pdf'],
  ['notify_on_complete', true, 'Acme — All documents received for May 2026'],
  ['notify_on_complete', false, null],
] as const)('checks completion for %s with complete=%s', async (flag, complete, subject) => {
  const result = await request({ preferences: { ...bookkeeper, [flag]: true }, complete })
  const json = subject ? { success: true, notified: true, emailSent: true, isComplete: complete } : disabled
  expect(result).toEqual({ status: 200, json, reads: allReads })
  expect(sendEmail).toHaveBeenCalledTimes(subject ? 1 : 0)
  if (subject) expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: bookkeeper.email, subject }))
})
