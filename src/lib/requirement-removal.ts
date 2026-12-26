// requirement-removal.ts — which checklist items an edit removes, and whether that is safe.
// Deleting an item also deletes the records of every file uploaded for it, for all months.

import { supabase } from '@/lib/supabase'
import type { DocumentRequirement } from '@/types'

/** Raised when an item that already has uploads would be removed. */
export class RequirementHasUploadsError extends Error {
  readonly requirements: DocumentRequirement[]

  constructor(requirements: DocumentRequirement[]) {
    const names = requirements.map(r => `"${r.label}"`).join(', ')
    super(
      `${names} already has uploaded files, so it was put back on the list. ` +
        'Removing it would erase the upload history for every month. ' +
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
