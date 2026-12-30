// api/_lib/resend.ts
// Server-side email sending via Resend.
// All API keys stay server-side — never exposed to the browser.

import { Resend } from 'resend'

const resendApiKey = process.env.RESEND_API_KEY

export const resend = resendApiKey ? new Resend(resendApiKey) : null

const DEFAULT_FROM = process.env.RESEND_FROM_EMAIL ?? 'BookDrop <noreply@bookdrop.io>'

export interface SendEmailOptions {
  to: string
  subject: string
  html: string
  replyTo?: string
  /** Resend deduplicates keys (up to 256 characters) for 24 hours. */
  idempotencyKey?: string
}

type SendEmailResult =
  | { success: true; emailId: string; error?: never }
  | { success: false; emailId?: never; error: string; definitivelyRejected: boolean }

// These responses explicitly refuse the request. A conflict, timeout, or
// server failure can leave an earlier acceptance unconfirmed.
const rejectionStatuses = new Set([400, 401, 403, 422, 429])

export async function sendEmail(options: SendEmailOptions): Promise<SendEmailResult> {
  if (!resend) {
    console.warn('[Email] Resend not configured')
    return { success: false, error: 'Resend API key not configured', definitivelyRejected: true }
  }

  try {
    const { data, error } = await resend.emails.send({
      from: DEFAULT_FROM,
      to: options.to,
      subject: options.subject,
      html: options.html,
      replyTo: options.replyTo,
    }, options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : undefined)

    if (error) {
      console.error('[Email] Resend error:', error.name, error.statusCode)
      return {
        success: false,
        error: error.message,
        definitivelyRejected: error.statusCode !== null && rejectionStatuses.has(error.statusCode),
      }
    }

    if (!data?.id) {
      return { success: false, error: 'Resend response had no email ID', definitivelyRejected: false }
    }
    return { success: true, emailId: data.id }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown email error'
    console.error('[Email] Resend request threw')
    return { success: false, error: message, definitivelyRejected: false }
  }
}
