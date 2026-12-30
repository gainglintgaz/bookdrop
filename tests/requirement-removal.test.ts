import { beforeEach, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>
type Table = 'clients' | 'document_requirements' | 'document_uploads'
const { db, uploadLookupError, missingRpc, steps } = vi.hoisted(() => ({
  db: { clients: [] as Row[], document_requirements: [] as Row[], document_uploads: [] as Row[] },
  uploadLookupError: { message: '' },
  missingRpc: { on: false },
  /** Every request in order, with something that may happen just before one is handled. */
  steps: { log: [] as string[], before: {} as Record<string, () => void> },
}))
vi.mock('@/lib/supabase', () => ({
  supabase: {
    rpc: async (name: string, args: { p_client_id: string; p_requirement_ids: string[] }) => {
      if (name !== 'remove_unused_document_requirements') throw new Error(`Unexpected RPC: ${name}`)
      steps.log.push('rpc remove_unused_document_requirements')
      if (missingRpc.on) return { error: { code: 'PGRST202', message: 'Checklist removal is unavailable' } }

      steps.before['delete document_requirements']?.()
      const removed = db.document_requirements.filter(r =>
        r.client_id === args.p_client_id && args.p_requirement_ids.includes(String(r.id)),
      )
      // The foreign key rejects the whole deletion if any row has uploads.
      if (db.document_uploads.some(u => removed.some(r => r.id === u.requirement_id))) {
        return { error: { code: '23503', message: 'Foreign key violation' } }
      }
      db.document_requirements = db.document_requirements.filter(r => !removed.includes(r))
      return { error: null }
    },
    from: (table: Table) => {
      const run = (action: string, match: (r: Row) => boolean, change?: (rows: Row[]) => void) => {
        steps.log.push(`${action} ${table}`)
        steps.before[`${action} ${table}`]?.()
        if (action === 'select' && table === 'document_uploads' && uploadLookupError.message) {
          return { data: null, count: null, error: uploadLookupError }
        }
        const rows = db[table].filter(match)
        change?.(rows)
        return { data: rows, count: rows.length, error: null }
      }
      return {
        select: () => ({ eq: async (k: string, v: unknown) => run('select', r => r[k] === v) }),
        update: (patch: Row) => ({
          eq: async (k: string, v: unknown) => run('update', r => r[k] === v, rows => rows.forEach(r => Object.assign(r, patch))),
        }),
        insert: async (row: Row) => run('insert', () => false, () => db[table].push({ id: 'new', ...row })),
        delete: () => ({
          in: async (k: string, ids: unknown[]) => run('delete', r => ids.includes(r[k]), rows => {
            db[table] = db[table].filter(r => !rows.includes(r))
            // The database also removes the uploads of a removed item.
            db.document_uploads = db.document_uploads.filter(u => !rows.some(r => r.id === u.requirement_id))
          }),
        }),
      }
    },
  },
}))

import { findRemovableRequirements, saveClientEdits } from '../src/lib/requirement-removal'

beforeEach(() => {
  uploadLookupError.message = ''
  missingRpc.on = false
  steps.log = []
  steps.before = {}
  db.clients = [{ id: 'c', business_name: 'Acme' }]
  db.document_requirements = [
    { id: 'bank', client_id: 'c', label: 'Bank statement' },
    { id: 'payroll', client_id: 'c', label: 'Payroll report' },
    { id: 'other', client_id: 'someone-else', label: 'Bank statement' },
  ]
  db.document_uploads = [{ id: 'u', requirement_id: 'payroll', period_year: 2026, period_month: 1 }]
})

it('refuses to remove an item that has uploads from an earlier month, and names it', async () => {
  await expect(findRemovableRequirements('c', new Set(['bank']))).rejects.toMatchObject({
    message: expect.stringContaining('"Payroll report" already has uploaded files'),
    requirements: [{ id: 'payroll' }],
  })
})

it('allows an item without uploads to be removed', async () => {
  await expect(findRemovableRequirements('c', new Set(['payroll']))).resolves.toMatchObject([{ id: 'bank' }])
})

it('removes nothing when everything is kept', async () => {
  await expect(findRemovableRequirements('c', new Set(['bank', 'payroll']))).resolves.toEqual([])
})

it('refuses when it cannot find out whether there are uploads', async () => {
  uploadLookupError.message = 'offline'
  await expect(findRemovableRequirements('c', new Set(['payroll']))).rejects.toThrow('offline')
})

const item = (id: string | null, label: string) => ({ id, label, doc_type: 'bank' as const, required: true })

it('never erases an upload that arrives while the client details are being saved', async () => {
  const accepted: string[] = []
  steps.before['update clients'] = () => {
    if (!db.document_requirements.some(r => r.id === 'bank')) return // the item is gone, so the upload is refused
    db.document_uploads.push({ id: 'late', requirement_id: 'bank' })
    accepted.push('late')
  }
  await saveClientEdits('c', { business_name: 'Acme 2' }, [item('payroll', 'Payroll report')])
  expect(db.document_uploads.map(u => u.id)).toEqual(['u', ...accepted])
})

it('keeps a file accepted immediately before checklist deletion', async () => {
  steps.before['delete document_requirements'] = () => {
    db.document_uploads.push({ id: 'late', requirement_id: 'bank' })
  }

  let error: unknown
  try {
    await saveClientEdits('c', { business_name: 'Acme 2' }, [item('payroll', 'Payroll report')])
  } catch (caught) {
    error = caught
  }

  expect(db.document_uploads.map(u => u.id)).toEqual(['u', 'late'])
  expect(db.document_requirements.map(r => r.id)).toContain('bank')
  expect(db.clients[0].business_name).toBe('Acme')
  expect(error).toMatchObject({ requirements: [{ id: 'bank' }] })
})

it('uses the migration-backed deletion before editing client details', async () => {
  await saveClientEdits('c', { business_name: 'Acme 2' }, [item('payroll', 'Payroll report')])
  expect(steps.log.slice(0, 3)).toEqual([
    'select document_requirements', 'select document_uploads', 'rpc remove_unused_document_requirements',
  ])
})

it('stops before making edits when the protected deletion endpoint is missing', async () => {
  missingRpc.on = true
  await expect(saveClientEdits('c', { business_name: 'Acme 2' }, [item('payroll', 'Payroll report')]))
    .rejects.toThrow('Checklist removal is unavailable')
  expect(db.document_requirements.map(r => r.id)).toContain('bank')
  expect(db.clients[0].business_name).toBe('Acme')
  expect(steps.log).not.toContain('delete document_requirements')
})

it('saves nothing at all when an item with uploads would be removed', async () => {
  await expect(saveClientEdits('c', { business_name: 'Acme 2' }, [item('bank', 'Bank statement'), item(null, 'New item')]))
    .rejects.toThrow('Nothing was saved yet')
  expect(steps.log.filter(s => !s.startsWith('select'))).toEqual([])
})

it('saves the details, removed, changed and new items', async () => {
  await saveClientEdits('c', { business_name: 'Acme 2' }, [item('payroll', ' Payroll '), item(null, 'Tax form'), item(null, ' ')])
  expect(db.clients[0].business_name).toBe('Acme 2')
  expect(db.document_requirements.filter(r => r.client_id === 'c')).toMatchObject([
    { id: 'payroll', label: 'Payroll', sort_order: 0 },
    { id: 'new', label: 'Tax form', sort_order: 1 },
  ])
})
