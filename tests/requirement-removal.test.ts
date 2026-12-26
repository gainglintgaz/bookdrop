import { beforeEach, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>
const { db, uploadLookupError } = vi.hoisted(() => ({
  db: { document_requirements: [] as Row[], document_uploads: [] as Row[] },
  uploadLookupError: { message: '' },
}))
vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: (table: 'document_requirements' | 'document_uploads') => ({
      select: () => ({
        eq: async (column: string, value: string) => {
          if (table === 'document_uploads' && uploadLookupError.message) {
            return { data: null, count: null, error: uploadLookupError }
          }
          const rows = db[table].filter(r => r[column] === value)
          return { data: rows, count: rows.length, error: null }
        },
      }),
    }),
  },
}))

import { findRemovableRequirements } from '../src/lib/requirement-removal'

beforeEach(() => {
  uploadLookupError.message = ''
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
