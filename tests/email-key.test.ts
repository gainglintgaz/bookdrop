import { afterEach, expect, it, vi } from 'vitest'

// The real email library runs here. Only the network is replaced.
vi.hoisted(() => { process.env.RESEND_API_KEY = 'made-up' })
import { sendEmail } from '../api/_lib/resend'

afterEach(() => { vi.unstubAllGlobals() })

it('passes the key to the email service, and sends none when there is none', async () => {
  const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ id: 'e1' }), {
    headers: { 'content-type': 'application/json' },
  }))
  vi.stubGlobal('fetch', request)
  const email = { to: 'a@example.com', subject: 's', html: 'h' }
  expect(await sendEmail({ ...email, idempotencyKey: 'k1' })).toEqual({ success: true, emailId: 'e1' })
  await sendEmail(email)
  const keys = request.mock.calls.map(([, init]) => new Headers(init?.headers).get('Idempotency-Key'))
  expect(keys).toEqual(['k1', null])
})
