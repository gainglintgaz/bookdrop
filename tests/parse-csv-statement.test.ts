import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseCSVText, isCsvFilename } from '../src/lib/parse-csv-statement'

const SAMPLE = `Date,Description,Amount
2026-07-01,AWS SERVICES,-49.99
2026-07-02,CLIENT PAYMENT,1200.00
2026-07-03,OFFICE DEPOT,-32.10
`

describe('parseCSVText', () => {
  it('parses transactions and totals', () => {
    const s = parseCSVText(SAMPLE)
    expect(s.transactions).toHaveLength(3)
    expect(s.totalDebits).toBeCloseTo(82.09, 1)
    expect(s.totalCredits).toBeCloseTo(1200, 1)
    expect(s.transactions[0].category).toBeTruthy()
  })

  it('returns empty on garbage (no fabrication)', () => {
    const s = parseCSVText('not,a,statement\nfoo,bar,baz')
    expect(s.transactions).toHaveLength(0)
  })

  it('detects csv filenames', () => {
    expect(isCsvFilename('chase.csv')).toBe(true)
    expect(isCsvFilename('stmt.PDF')).toBe(false)
  })
})

const rows = (text: string) =>
  parseCSVText(text).transactions.map(t => [t.date, t.description, t.amount])
const totals = (text: string) => {
  const s = parseCSVText(text)
  return { in: s.totalCredits, out: s.totalDebits }
}

describe('parseCSVText reads amounts by column heading', () => {
  it('counts a Debit column as money out and a Credit column as money in', () => {
    const csv = `Date,Description,Debit,Credit
2026-11-02,RENT,1500.00,
2026-11-05,CLIENT PAYMENT,,2000.00`
    expect(rows(csv)).toEqual([
      ['2026-11-02', 'RENT', -1500],
      ['2026-11-05', 'CLIENT PAYMENT', 2000],
    ])
    expect(totals(csv)).toEqual({ in: 2000, out: 1500 })
  })

  it('handles other names, zero fillers and minus signs in debit and credit columns', () => {
    const csv = `Date,Description,Withdrawals (-),Deposits (+),Balance
11/02/2026,RENT,"$1,500.00",0.00,500.00
11/03/2026,FEE,-12.50,0.00,487.50
11/05/2026,CLIENT PAYMENT,0.00,"$2,000.00","2,487.50"`
    expect(totals(csv)).toEqual({ in: 2000, out: 1512.5 })
  })

  it('never uses a check number as an amount', () => {
    const csv = `Date,Check No.,Description,Amount
2026-11-02,1021,RENT,-1500.00
2026-11-03,,COFFEE,-4.50`
    expect(rows(csv)).toEqual([
      ['2026-11-02', 'RENT', -1500],
      ['2026-11-03', 'COFFEE', -4.5],
    ])
  })

  it('reads brackets and trailing minus as money out', () => {
    const csv = `Date,Description,Amount
2026-11-02,SUPPLIES,(45.00)
2026-11-03,RENT,"($1,500.00)"
2026-11-04,FEE,5.00-
2026-11-05,CLIENT PAYMENT,2000.00`
    expect(totals(csv)).toEqual({ in: 2000, out: 1550 })
  })

  it('uses the first date when a file has two date columns', () => {
    const csv = `Transaction Date,Post Date,Description,Category,Type,Amount
11/02/2026,11/03/2026,RENT,Bills,Sale,-1500.00`
    expect(rows(csv)).toEqual([['11/02/2026', 'RENT', -1500]])
  })

  it('uses a Debit or Credit label when the amounts carry no sign', () => {
    const csv = `Account Number,Transaction Description,Transaction Date,Transaction Type,Transaction Amount,Balance
1234,RENT,11/02/26,Debit,1500.00,500.00
1234,CLIENT PAYMENT,11/05/26,Credit,2000.00,2500.00`
    expect(totals(csv)).toEqual({ in: 2000, out: 1500 })
  })

  it('does not count a balance-only row as money in', () => {
    const csv = `Date,Description,Amount,Balance
04/01/2026,OPENING BALANCE,,24680.50
04/01/2026,SUPPLIES,-2340.00,22340.50`
    expect(totals(csv)).toEqual({ in: 0, out: 2340 })
  })

  it('finds the heading below a summary block', () => {
    const csv = `Description,,Summary Amt.
Beginning balance as of 04/01/2026,,"1,000.00"
Total credits,,"200.00"

Date,Description,Amount,Running Bal.
04/01/2026,Beginning balance as of 04/01/2026,,"1,000.00"
04/02/2026,DEPOSIT,"200.00","1,200.00"`
    expect(rows(csv)).toEqual([['04/02/2026', 'DEPOSIT', 200]])
  })
})

describe('parseCSVText says so when it cannot be sure', () => {
  const refused = (csv: string) => {
    const s = parseCSVText(csv)
    expect(s.transactions).toEqual([])
    expect(s.totalCredits).toBe(0)
    expect(s.totalDebits).toBe(0)
    return s.problem
  }

  it('gives no totals for headings it does not understand', () => {
    const csv = `Date,Description,Alpha,Beta
2026-11-02,RENT,1021,1500.00`
    expect(refused(csv)).toMatch(/could not tell which column/i)
    expect(refused(csv)).toContain('Alpha')
  })

  it('does not read a payroll report as bank transactions', () => {
    const csv = readFileSync(
      'public/test-data/riverside-cafe/april-2026/payroll-report-april-2026.csv',
      'utf8',
    )
    expect(refused(csv)).toBeTruthy()
  })

  it('gives no totals when an amount cannot be read', () => {
    const csv = `Date,Description,Amount
2026-11-02,RENT,"1.500,00"
2026-11-05,CLIENT PAYMENT,2000.00`
    expect(refused(csv)).toMatch(/1 row/)
  })

  it('gives no totals when a thousands comma was not quoted', () => {
    const csv = `Date,Description,Amount
2026-11-02,RENT,-1,500.00`
    expect(refused(csv)).toMatch(/1 row/)
  })

  it('gives no totals when there is no heading and two money columns take turns', () => {
    const csv = `11/02/2026,RENT,1500.00,,500.00
11/05/2026,CLIENT PAYMENT,,2000.00,2500.00`
    expect(refused(csv)).toBeTruthy()
  })
})

describe('parseCSVText keeps files that already worked', () => {
  it('reads a file without a heading', () => {
    const csv = `"11/02/2026","-1500.00","*","","RENT"
"11/03/2026","-20.00","*","1021","CHECK # 1021"
"11/05/2026","2000.00","*","","CLIENT PAYMENT"`
    expect(totals(csv)).toEqual({ in: 2000, out: 1520 })
    expect(parseCSVText(csv).problem).toBeUndefined()
  })

  it('reads a row whose description has an unquoted comma', () => {
    const csv = `Date,Description,Amount
2026-11-02,RENT, MAIN ST,-1500.00
2026-11-05,CLIENT PAYMENT,2000.00,`
    expect(rows(csv)).toEqual([
      ['2026-11-02', 'RENT, MAIN ST', -1500],
      ['2026-11-05', 'CLIENT PAYMENT', 2000],
    ])
  })

  it('reads the sample card statement with the same totals', () => {
    const csv = readFileSync(
      'public/test-data/riverside-cafe/april-2026/credit-card-chase-ink-april-2026.csv',
      'utf8',
    )
    const s = parseCSVText(csv)
    expect(s.problem).toBeUndefined()
    expect(s.transactions.length).toBe(csv.trim().split('\n').length - 1)
    expect({ in: s.totalCredits, out: s.totalDebits }).toEqual({ in: 4500, out: 7625.3 })
  })
})
