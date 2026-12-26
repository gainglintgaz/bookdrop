import { expect, it, vi } from 'vitest'

const { download } = vi.hoisted(() => ({ download: vi.fn() }))
vi.mock('../api/_lib/supabase.js', () => ({
  supabaseAdmin: { storage: { from: () => ({ download }) } },
}))
vi.mock('../api/_lib/pdf-extract.js', () => ({ extractPdfTextLines: vi.fn() }))
vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, getDocument: vi.fn() }))

import { parseClientUploadsFromStorage } from '../api/_lib/storage-parse'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { autoCategorizeUpload } from '../src/lib/auto-categorize-upload'
import { parseCSVStatement } from '../src/lib/parse-bank-statement'
import { RequirementRow } from '../src/components/client/RequirementRow'
import type { DocumentUpload, RequirementWithUploads } from '../src/types'

const UNCLEAR = 'Date,Description,Alpha,Beta\n2026-11-02,RENT,1021,1500.00'
const CLEAR = 'Date,Description,Amount\n2026-11-02,RENT,-1500.00'

it('the statement panel gets an error instead of totals', async () => {
  await expect(parseCSVStatement(new File([UNCLEAR], 'bank.csv'))).rejects.toThrow(/no totals are shown/)
  await expect(parseCSVStatement(new File([CLEAR], 'bank.csv'))).resolves.toMatchObject({ totalDebits: 1500 })
})

it('server prep marks the file as failed and keeps the reason', async () => {
  download.mockImplementation(async (path: string) => ({
    data: new Blob([path === 'unclear' ? UNCLEAR : CLEAR]),
    error: null,
  }))
  const [unclear, clear] = await parseClientUploadsFromStorage([
    { id: '1', storage_path: 'unclear', filename_original: 'a.csv' },
    { id: '2', storage_path: 'clear', filename_original: 'b.csv' },
  ])
  expect(unclear).toMatchObject({ parseKind: 'failed', error: expect.stringMatching(/no totals are shown/) })
  expect(unclear.summary.transactions).toEqual([])
  expect(clear).toMatchObject({ parseKind: 'csv', summary: { totalDebits: 1500 } })
})

it('the upload step hands the reason back instead of only logging it', async () => {
  await expect(autoCategorizeUpload(new File([UNCLEAR], 'bank.csv'), 'bank'))
    .resolves.toEqual({ problem: expect.stringMatching(/no totals are shown/) })
  await expect(autoCategorizeUpload(new File([CLEAR], 'bank.csv'), 'bank'))
    .resolves.toMatchObject({ parsedSummary: { totalDebits: 1500 } })
  await expect(autoCategorizeUpload(new File([UNCLEAR], 'photo.csv'), 'receipt')).resolves.toBeNull()
})

it('the client sees that the file arrived and why it could not be read', () => {
  const show = (readProblem?: string) => renderToStaticMarkup(createElement(RequirementRow, {
    requirement: {
      id: 'r1', label: 'Bank statement', doc_type: 'bank', required: true,
      uploads: [{ id: 'u1', filename_original: 'bank.csv', file_size_bytes: 10, readProblem } as DocumentUpload],
    } as RequirementWithUploads,
    onUpload: async () => {},
    uploading: false,
  }))
  expect(show('Could not read the date in 1 row.')).toMatch(/was uploaded.*Could not read the date in 1 row\./)
  expect(show()).not.toContain('was uploaded')
})
