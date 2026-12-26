import { expect, it, vi } from 'vitest'

const { download } = vi.hoisted(() => ({ download: vi.fn() }))
vi.mock('../api/_lib/supabase.js', () => ({
  supabaseAdmin: { storage: { from: () => ({ download }) } },
}))
vi.mock('../api/_lib/pdf-extract.js', () => ({ extractPdfTextLines: vi.fn() }))
vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, getDocument: vi.fn() }))

import { parseClientUploadsFromStorage } from '../api/_lib/storage-parse'
import { parseCSVStatement } from '../src/lib/parse-bank-statement'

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
