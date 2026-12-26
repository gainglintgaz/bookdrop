import { expect, it, vi } from 'vitest'
import { parseBankStatementPDF } from '../src/lib/parse-bank-statement'

const { lines } = vi.hoisted(() => ({ lines: [] as string[] }))
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({ promise: Promise.resolve({
    numPages: 1,
    getPage: async () => ({
      getTextContent: async () => ({
        items: lines.map((str, i) => ({ str, transform: [1, 0, 0, 1, 0, 800 - i] })),
      }),
    }),
  }) }),
}))

function parse(...rows: string[]) {
  lines.splice(0, lines.length, ...rows)
  return parseBankStatementPDF(new File([], 'statement.pdf'))
}

it.each(['-1234.56', '−1234.56', '-$1,234.56', '$-1234.56', '− $ 1234.56'])(
  'preserves the entire signed amount %s in transactions and balances', async amount => {
    const result = await parse('Opening balance ' + amount, '12/01 Shop ' + amount + ' 12345.67', 'Closing balance 12345.67')
    expect(result).toMatchObject({
      openingBalance: -1234.56, closingBalance: 12345.67,
      totalDebits: 1234.56, totalCredits: 0,
      transactions: [{ description: 'Shop', amount: -1234.56, balance: 12345.67 }],
    })
  },
)

it('uses the first amount and last balance in multi-column credit card rows', async () => {
  const result = await parse('Credit card statement', 'Minimum payment', '12/02 Refund 12345.67 0.00 12,345.67')
  expect(result.statementType).toBe('credit_card')
  expect(result.transactions).toMatchObject([{ amount: 12345.67, balance: 12345.67 }])
})

it.each([
  '-12,34.56 400.00',
  '1234.567',
  '-1234.5 400.00',
  '-1 234.56 400.00',
  '−$1 234.56 400.00',
])('rejects malformed amount %s before posting any rows', async amount => {
  await expect(parse('12/01 Shop ' + amount)).rejects.toThrow('Malformed amount')
})
