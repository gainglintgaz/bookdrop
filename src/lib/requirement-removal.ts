// requirement-removal.ts — which checklist items an edit removes, and whether that is safe.

import { supabase } from '@/lib/supabase'
import type { DocType, DocumentRequirement } from '@/types'

/** Raised when an item that already has uploads would be removed. */
export class RequirementHasUploadsError extends Error {
  readonly requirements: DocumentRequirement[]

  constructor(requirements: DocumentRequirement[]) {
    const names = requirements.map(r => `"${r.label}"`).join(', ')
    super(
      `${names} already has uploaded files, so it was put back on the list. ` +
        'Checklist items with upload history cannot be removed. ' +
        'To stop reminders for it, untick Required. Nothing was saved yet.',
    )
    this.requirements = requirements
  }
}

/**
 * Items saved for this client that are missing from `keptIds`.
 * Throws RequirementHasUploadsError if any of them has uploads. Changes nothing itself.
 */
export async function findRemovableRequirements(
  clientId: string,
  keptIds: ReadonlySet<string>,
): Promise<DocumentRequirement[]> {
  const { data, error } = await supabase
    .from('document_requirements')
    .select('*')
    .eq('client_id', clientId)
  if (error) throw new Error(error.message)

  const removed = ((data ?? []) as DocumentRequirement[]).filter(r => !keptIds.has(r.id))

  // Counted one item at a time: a single list of uploads is cut off at 1,000 rows.
  const uploads = await Promise.all(
    removed.map(r =>
      supabase
        .from('document_uploads')
        .select('id', { count: 'exact', head: true })
        .eq('requirement_id', r.id),
    ),
  )
  for (const { count, error: countError } of uploads) {
    if (countError || count === null) {
      throw new Error(countError?.message ?? 'Could not check for uploaded files')
    }
  }
  const inUse = removed.filter((_, i) => (uploads[i].count ?? 0) > 0)
  if (inUse.length > 0) throw new RequirementHasUploadsError(inUse)

  return removed
}

interface EditedRequirement {
  /** Null for an item that is not saved yet. */
  id: string | null
  label: string
  doc_type: DocType
  required: boolean
}

/**
 * Save the client form: the client's details and the checklist, in the order shown.
 * Throws RequirementHasUploadsError before anything is saved.
 */
export async function saveClientEdits(
  clientId: string,
  details: Record<string, string | boolean | null>,
  requirements: EditedRequirement[],
): Promise<void> {
  // The initial check names items with uploads. The database also checks at delete time.
  const keptIds = new Set(requirements.flatMap(r => (r.id ? [r.id] : [])))
  const toDelete = (await findRemovableRequirements(clientId, keptIds)).map(r => r.id)

  if (toDelete.length > 0) {
    const { error } = await supabase.rpc('remove_unused_document_requirements', {
      p_client_id: clientId,
      p_requirement_ids: toDelete,
    })
    if (error?.code === '23503') {
      // A concurrent upload won the race. Reload the affected items for the form.
      await findRemovableRequirements(clientId, keptIds)
    }
    if (error) throw new Error(error.message)
  }

  const { error: updateErr } = await supabase.from('clients').update(details).eq('id', clientId)
  if (updateErr) throw new Error(updateErr.message)

  const filled = requirements.filter(r => r.label.trim())
  for (const [i, r] of filled.entries()) {
    const values = { label: r.label.trim(), doc_type: r.doc_type, required: r.required, sort_order: i }
    const { error } = r.id
      ? await supabase.from('document_requirements').update(values).eq('id', r.id)
      : await supabase.from('document_requirements').insert({ client_id: clientId, ...values })
    if (error) throw new Error(error.message)
  }
}
