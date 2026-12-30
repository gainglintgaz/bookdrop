// api/cron/auto-reminders.ts
// Vercel cron job: Runs daily, sends scheduled reminders to clients
// who haven't completed their uploads for the current period.
// Configured in vercel.json with schedule.

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { supabaseAdmin } from '../_lib/supabase.js'
import { sendEmail } from '../_lib/resend.js'
import { reminderEmailHtml } from '../_lib/email-templates.js'

/** A reminder that could not be sent is tried again for this many more days, within the same month. */
const RETRY_DAYS = 3

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Verify cron secret (Vercel sends this automatically)
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret) {
    return res.status(500).json({ error: 'CRON_SECRET not configured' })
  }
  if (req.headers.authorization !== `Bearer ${cronSecret}`) {
    return res.status(401).json({ error: 'Unauthorized' })
  }

  const today = new Date()
  const dayOfMonth = today.getDate()
  const currentYear = today.getFullYear()
  const currentMonth = today.getMonth() + 1

  const monthNames = ['', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
  const periodLabel = `${monthNames[currentMonth]} ${currentYear}`

  try {
    // Find active reminder schedules due today, plus recent ones that may still need a retry
    const { data: schedules, error: schedErr } = await supabaseAdmin
      .from('reminder_schedules')
      .select('client_id, reminder_number, day_of_month')
      .gte('day_of_month', dayOfMonth - RETRY_DAYS)
      .lte('day_of_month', dayOfMonth)
      .eq('is_active', true)

    if (schedErr) throw new Error(schedErr.message)

    // One email per client per run: only the newest reminder that is due
    const newest = new Map<string, NonNullable<typeof schedules>[number]>()
    for (const s of schedules ?? []) {
      const current = newest.get(s.client_id)
      if (!current || s.day_of_month > current.day_of_month) newest.set(s.client_id, s)
    }
    const dueSchedules = [...newest.values()]

    if (dueSchedules.length === 0) {
      return res.status(200).json({ success: true, message: 'No reminders due today', sent: 0 })
    }

    let sentCount = 0
    let failCount = 0
    let skipCount = 0
    const errors: string[] = []

    for (const schedule of dueSchedules) {
      try {
        // Check if reminder already sent this period for this number
        const { data: existing, error: logErr } = await supabaseAdmin
          .from('reminder_log')
          .select('id')
          .eq('client_id', schedule.client_id)
          .eq('period_year', currentYear)
          .eq('period_month', currentMonth)
          .eq('reminder_number', schedule.reminder_number)
          .limit(1)

        if (logErr) throw new Error(`could not check earlier reminders: ${logErr.message}`)
        if (existing && existing.length > 0) {
          skipCount++
          continue // Already sent this reminder
        }

        // Fetch client with bookkeeper
        const { data: client } = await supabaseAdmin
          .from('clients')
          .select('*, bookkeepers(*)')
          .eq('id', schedule.client_id)
          .eq('is_active', true)
          .maybeSingle()

        if (!client || !client.bookkeepers) {
          skipCount++
          continue
        }

        // A retry is only for clients who were here by the end of the reminder day
        const dayAfterDue = new Date(currentYear, currentMonth - 1, schedule.day_of_month + 1)
        if (schedule.day_of_month < dayOfMonth && new Date(client.created_at) >= dayAfterDue) {
          skipCount++
          continue
        }

        const bookkeeper = client.bookkeepers as Record<string, unknown>

        // Check if client already completed all uploads
        const { data: requirements } = await supabaseAdmin
          .from('document_requirements')
          .select('id, label, required')
          .eq('client_id', client.id)

        const { data: uploads } = await supabaseAdmin
          .from('document_uploads')
          .select('requirement_id')
          .eq('client_id', client.id)
          .eq('period_year', currentYear)
          .eq('period_month', currentMonth)

        const requiredReqs = (requirements ?? []).filter((r: { required: boolean }) => r.required)
        const uploadedReqIds = new Set((uploads ?? []).map((u: { requirement_id: string }) => u.requirement_id))
        const allComplete = requiredReqs.length > 0 && requiredReqs.every((r: { id: string }) => uploadedReqIds.has(r.id))

        if (allComplete) {
          skipCount++
          continue // No reminder needed
        }

        const missingDocs = requiredReqs
          .filter((r: { id: string }) => !uploadedReqIds.has(r.id))
          .map((r: { label: string }) => r.label)

        const baseUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL
          ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
          : 'https://bookkeeper-portal.vercel.app'

        const portalUrl = `${baseUrl}/upload/${client.portal_token}`

        const idempotencyKey = `auto-reminder/${client.id}/${currentYear}-${String(currentMonth).padStart(2, '0')}/${schedule.reminder_number}`
        const email = {
          to: client.contact_email,
          subject: `${(bookkeeper.practice_name as string) || (bookkeeper.full_name as string)} — Document reminder for ${periodLabel}`,
          html: reminderEmailHtml({
            clientName: client.contact_name ?? client.business_name,
            businessName: client.business_name,
            practitionerName: bookkeeper.full_name as string,
            practiceName: bookkeeper.practice_name as string,
            portalUrl,
            periodLabel,
            missingDocs,
            reminderNumber: schedule.reminder_number,
            tone: (bookkeeper.reminder_tone as 'friendly' | 'professional' | 'firm') ?? 'professional',
          }),
          replyTo: bookkeeper.reply_to_email as string,
          idempotencyKey,
        }

        // The unique database claim outlives Resend's 24-hour idempotency window.
        const { error: claimError } = await supabaseAdmin.from('auto_reminder_claims').insert({
          idempotency_key: idempotencyKey,
          client_id: client.id,
        })
        if (claimError?.code === '23505') {
          skipCount++
          continue
        }
        if (claimError) throw new Error(`could not claim reminder (${claimError.code})`)

        const emailResult = await sendEmail(email)
        if (!emailResult.success) {
          if (!emailResult.definitivelyRejected) {
            throw new Error('reminder delivery outcome unknown; claim retained')
          }
          const { error: releaseError } = await supabaseAdmin
            .from('auto_reminder_claims').delete().eq('idempotency_key', idempotencyKey)
          if (releaseError) throw new Error(`reminder rejected; could not release claim (${releaseError.code})`)
          throw new Error('provider rejected the reminder; eligible for retry')
        }
        sentCount++

        const { error: insertErr } = await supabaseAdmin.from('reminder_log').insert({
          client_id: client.id,
          bookkeeper_id: bookkeeper.id as string,
          period_year: currentYear,
          period_month: currentMonth,
          reminder_number: schedule.reminder_number,
          triggered_by: 'auto',
          resend_email_id: emailResult.emailId ?? null,
        })

        if (insertErr) {
          errors.push(`Client ${schedule.client_id}, reminder ${schedule.reminder_number}: sent but not recorded; claim retained (${insertErr.code})`)
        }
      } catch (innerErr) {
        failCount++
        const msg = innerErr instanceof Error ? innerErr.message : 'Unknown error'
        errors.push(`Client ${schedule.client_id}, reminder ${schedule.reminder_number}: ${msg}`)
      }
    }

    if (errors.length > 0) console.error('[AutoReminders] Problems:', errors)

    return res.status(200).json({
      success: errors.length === 0,
      date: today.toISOString(),
      dayOfMonth,
      schedulesChecked: dueSchedules.length,
      sent: sentCount,
      failed: failCount,
      skipped: skipCount,
      errors: errors.length > 0 ? errors : undefined,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    console.error('[AutoReminders] Error:', message)
    return res.status(500).json({ error: message })
  }
}
