import { expect, it, vi } from 'vitest'

vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, getDocument: vi.fn() }))

import { parseCSVStatement } from '../src/lib/parse-bank-statement'
import { switchList } from '../src/lib/parse-csv-statement'
import { analyzeStatements, NO_RESULTS } from '../src/lib/statement-results'

it('every result follows the amounts after a switch, and none is left without statements', async () => {
  const s = await parseCSVStatement(new File(['Date,Description,Amount,Balance\n1/1/2026,Store,-15,985.00\n1/2/2026,Payroll,20.50,1005.50'], 'bank.csv'))
  const before = await analyzeStatements([s], 2026, 1)
  const after = await analyzeStatements([switchList(s, 0)], 2026, 1)
  expect(before.insights!.cashFlow).toMatchObject({ totalIncome: 20.5, totalExpenses: 15 })
  expect(after.insights!.cashFlow).toMatchObject({ totalIncome: 15, totalExpenses: 20.5 })
  for (const [name, result] of Object.entries(after)) expect(result, name).not.toBeNull()
  expect(await analyzeStatements([], 2026, 1)).toEqual(NO_RESULTS)
})
