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
import { RequirementRow, type RequirementQuestion } from '../src/components/client/RequirementRow'
import { AmountQuestion } from '../src/components/shared/AmountQuestion'
import { ReadingNotes } from '../src/components/shared/ReadingNotes'
import { parseCSVText, type CsvReview } from '../src/lib/parse-csv-statement'
import type { DocumentUpload, RequirementWithUploads } from '../src/types'

const UNCLEAR = 'Date,Description,Alpha,Beta\n2026-11-02,RENT,1021,1500.00'
const CLEAR = 'Date,Description,Type,Amount\n2026-11-02,RENT,Debit,-1500.00'
// Only plus and minus: this may be 80 in and 20 out, or 80 spent and 20 paid back
const SIGNS = 'Date,Description,Amount\n11/02/2026,STORE,80.00\n11/03/2026,REFUND,-20.00'
// Ten rows fall by 10, but one of them says 9
const ONE_WRONG = 'Date,Description,Type,Amount,Balance\n' + Array.from({ length: 11 }, (_, i) =>
  `11/${String(i + 1).padStart(2, '0')}/2026,SHOP ${i + 1},Debit,-${i === 5 ? '9.00' : '10.00'},${990 - i * 10}.00`).join('\n')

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

const file = (text: string) => new File([text], 'export.csv')
const NOT_CONFIRMED = /No totals are shown until a person confirms this/

it('a file with only plus and minus gives the statement panel no totals', async () => {
  await expect(parseCSVStatement(file(SIGNS))).rejects.toMatchObject({
    message: expect.stringMatching(NOT_CONFIRMED),
    review: { direction: true, rows: [] },
  })
})

it('the upload step asks which way round plus and minus are, and uses the answer', async () => {
  const ask = vi.fn<(review: CsvReview) => Promise<'as_written' | 'reversed' | null>>().mockResolvedValue(null)

  await expect(autoCategorizeUpload(file(SIGNS), 'bank', { ask })).resolves.toEqual({ problem: expect.stringMatching(NOT_CONFIRMED) })
  expect(ask).toHaveBeenCalledTimes(1)

  ask.mockResolvedValueOnce('as_written')
  await expect(autoCategorizeUpload(file(SIGNS), 'bank', { ask })).resolves.toMatchObject({
    parsedSummary: { totalDebits: 20, totalCredits: 80, amountsConfirmed: 'as_written' },
    lines: [{ amount_cents: 8000, amount_sign: 'credit' }, { amount_cents: 2000, amount_sign: 'debit' }],
  })

  ask.mockResolvedValueOnce('reversed')
  await expect(autoCategorizeUpload(file(SIGNS), 'credit_card', { ask })).resolves.toMatchObject({
    parsedSummary: { totalDebits: 80, totalCredits: 20, amountsConfirmed: 'reversed' },
    lines: [{ amount_cents: 8000, amount_sign: 'debit' }, { amount_cents: 2000, amount_sign: 'credit' }],
  })
})

it('the upload step never uses such a file when it cannot ask', async () => {
  await expect(autoCategorizeUpload(file(SIGNS), 'bank')).resolves.toEqual({ problem: expect.stringMatching(NOT_CONFIRMED) })
})

it('a client is not asked about rows that do not fit, and a clear file asks nothing', async () => {
  const ask = vi.fn(async () => 'as_written' as const)
  await expect(autoCategorizeUpload(file(ONE_WRONG), 'bank', { ask }))
    .resolves.toEqual({ problem: expect.stringMatching(/row 7 .*9\.00.* does not fit the running balance/) })
  const clear = await autoCategorizeUpload(file(CLEAR), 'bank', { ask })
  expect(clear).toMatchObject({ parsedSummary: { totalDebits: 1500 } })
  expect(clear).not.toHaveProperty('parsedSummary.amountsConfirmed')
  expect(ask).not.toHaveBeenCalled()
})

it('server prep uses an answer given at upload, and only for the direction', async () => {
  download.mockImplementation(async (path: string) => ({ data: new Blob([path === 'signs' ? SIGNS : ONE_WRONG]), error: null }))
  const row = (storage_path: string, amounts_confirmed?: 'as_written' | 'reversed') =>
    ({ id: storage_path, storage_path, filename_original: 'a.csv', doc_type: 'bank', amounts_confirmed })
  const [open, asWritten, reversed, oneWrong] = await parseClientUploadsFromStorage([
    row('signs'), row('signs', 'as_written'), row('signs', 'reversed'), row('rows', 'as_written'),
  ])
  expect(open).toMatchObject({ parseKind: 'failed', error: expect.stringMatching(NOT_CONFIRMED), summary: { transactions: [], totalDebits: 0 } })
  expect(asWritten).toMatchObject({ parseKind: 'csv', summary: { totalDebits: 20, totalCredits: 80 } })
  expect(reversed).toMatchObject({ parseKind: 'csv', summary: { totalDebits: 80, totalCredits: 20 } })
  expect(oneWrong).toMatchObject({ parseKind: 'failed', error: expect.stringMatching(/row 7 /), summary: { transactions: [] } })
})

const question = (text: string): RequirementQuestion =>
  ({ filename: 'export.csv', review: parseCSVText(text).review!, onAnswer: () => {} })

it('the client sees both readings with their totals, and can say that they are not sure', () => {
  const html = renderToStaticMarkup(createElement(RequirementRow, {
    requirement: { id: 'r1', label: 'Bank statement', doc_type: 'bank', required: true, uploads: [] } as unknown as RequirementWithUploads,
    onUpload: async () => {},
    uploading: true,
    question: question(SIGNS),
  }))
  expect(html).toMatch(/Minus is money out, plus is money in.*STORE \$80\.00: money in.*Total out \$20\.00, total in \$80\.00/)
  expect(html).toMatch(/Minus is money in, plus is money out.*STORE \$80\.00: money out.*Total out \$80\.00, total in \$20\.00/)
  expect(html).toContain('I am not sure, do not use the numbers')
  expect(html).not.toContain('Uploading...')
})

it('the bookkeeper sees which rows do not fit before the numbers are used', () => {
  const html = renderToStaticMarkup(createElement(AmountQuestion, question(ONE_WRONG)))
  expect(html).toMatch(/Row 7: 11\/06\/2026 SHOP 6 -9\.00 does not fit the running balance/)
  expect(html).toContain('I checked these rows and they are right')
  expect(html).not.toContain('Minus is money')
})

it('totals that were used without a question say how plus and minus were read, with a switch', async () => {
  const { lists } = await parseCSVStatement(new File(['Date,Description,Amount,Balance\n1/1,Store,-15,985.00\n1/2,Payroll,20.50,1005.50'], 'bank.csv'))
  const shown = (props: object) => renderToStaticMarkup(createElement(ReadingNotes, { lists, ...props }))
  expect(shown({ onSwitch: () => {} })).toMatch(/Amounts without a minus were counted as money in, amounts with a minus as money out\..*<button[^>]*>Switch money in and out/)
  expect(shown({ filename: 'bank.csv' })).toMatch(/bank\.csv: Amounts without a minus/)
  expect(shown({ filename: 'bank.csv' })).not.toContain('<button')
  expect(shown({ lists: undefined })).toBe('')
})
