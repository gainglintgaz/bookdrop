import type { StatementSummary } from '../src/lib/parse-bank-statement'

export function makeStatement(): StatementSummary {
  return {
    bankName: 'Chase',
    statementType: 'bank',
    startDate: '2026-07-01',
    endDate: '2026-07-31',
    openingBalance: 1000,
    closingBalance: 1100,
    totalCredits: 500,
    totalDebits: 400,
    pageCount: 1,
    transactions: [
      {
        date: '2026-07-05',
        description: 'AWS SERVICES',
        amount: -50,
        balance: 950,
        category: 'Software',
        raw: 'AWS SERVICES -50.00',
      },
      {
        date: '2026-07-06',
        description: 'OFFICE DEPOT',
        amount: -30,
        balance: 920,
        category: 'Office',
        raw: 'OFFICE DEPOT -30.00',
      },
    ],
  }
}
