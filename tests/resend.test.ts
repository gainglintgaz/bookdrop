import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { send } = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock('resend', () => ({ Resend: class { emails = { send } } }))

const email = { to: 'recipient@example.com', subject: 'Test', html: '<p>Test</p>' }

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('RESEND_API_KEY', 'synthetic-test-key')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  send.mockReset()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it.each([
  ['rate_limit_exceeded', 429, true],
  ['validation_error', 400, true],
  ['concurrent_idempotent_requests', 409, false],
  ['internal_server_error', 500, false],
  ['application_error', null, false],
])('classifies Resend %s (%s) for claim release', async (name, statusCode, definitivelyRejected) => {
  send.mockResolvedValue({ data: null, error: { name, statusCode, message: 'Synthetic provider response' } })
  const { sendEmail } = await import('../api/_lib/resend')
  expect(await sendEmail(email)).toMatchObject({ success: false, definitivelyRejected })
})

it('treats a thrown request as an unknown outcome', async () => {
  send.mockRejectedValue(new Error('Synthetic timeout'))
  const { sendEmail } = await import('../api/_lib/resend')
  expect(await sendEmail(email)).toMatchObject({ success: false, definitivelyRejected: false })
})
