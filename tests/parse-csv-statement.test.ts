import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { confirmReading, isCsvFilename, isOneQuestion, parseCSVText, readingNotes, switchList } from '../src/lib/parse-csv-statement'

/**
 * The numbers as a person gets them. If only the direction is asked, the person says that
 * minus is money out. "Asks for confirmation", further down, tests when it asks.
 */
const parsed = (csv: string) => {
  const s = parseCSVText(csv)
  return s.review && s.review.rows.length === 0 ? confirmReading(s.review, 'as_written') : s
}
/** What a person is asked, and what the file says if the answer is yes. Nothing may be usable before that. */
const asked = (csv: string, options = {}) => {
  const s = parseCSVText(csv, options)
  expect({ n: s.transactions.length, in: s.totalCredits, out: s.totalDebits }).toEqual({ n: 0, in: 0, out: 0 })
  expect(s.problem).toMatch(/until a person confirms/)
  const { direction, rows, reading } = s.review!
  return { direction, rows: rows.map(r => r.row), in: reading.totalCredits, out: reading.totalDebits }
}

const SAMPLE = `Date,Description,Amount
2026-07-01,AWS SERVICES,-49.99
2026-07-02,CLIENT PAYMENT,1200.00
2026-07-03,OFFICE DEPOT,-32.10
`

describe('parseCSVText', () => {
  it('parses transactions and totals', () => {
    const s = parsed(SAMPLE)
    expect(s.transactions).toHaveLength(3)
    expect(s.totalDebits).toBeCloseTo(82.09, 1)
    expect(s.totalCredits).toBeCloseTo(1200, 1)
    expect(s.transactions[0].category).toBeTruthy()
  })

  it('returns empty on garbage (no fabrication)', () => {
    const s = parsed('not,a,statement\nfoo,bar,baz')
    expect(s.transactions).toHaveLength(0)
  })

  it('detects csv filenames', () => {
    expect(isCsvFilename('chase.csv')).toBe(true)
    expect(isCsvFilename('stmt.PDF')).toBe(false)
  })
})

const rows = (text: string) =>
  parsed(text).transactions.map(t => [t.date, t.description, t.amount])
const totals = (text: string) => {
  const s = parsed(text)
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
    const s = parsed(csv)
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
    expect(parsed(csv).problem).toBeUndefined()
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
    const s = parsed(csv)
    expect(s.problem).toBeUndefined()
    expect(s.transactions.length).toBe(csv.trim().split('\n').length - 1)
    expect({ in: s.totalCredits, out: s.totalDebits }).toEqual({ in: 4500, out: 7625.3 })
  })
})

describe('parseCSVText: review findings', () => {
  /** Refused means: a reason, no rows and no totals. */
  const reason = (csv: string) => {
    const s = parsed(csv)
    expect({ n: s.transactions.length, in: s.totalCredits, out: s.totalDebits }).toEqual({ n: 0, in: 0, out: 0 })
    expect(s.problem).toBeTruthy()
    return s.problem!
  }
  const clean = (csv: string) => {
    expect(parsed(csv).problem).toBeUndefined()
    return totals(csv)
  }

  describe('1a: records, not lines', () => {
    it('keeps a row whose quoted text runs over two lines', () => {
      const csv = 'Date,Description,Amount\n1/1,"Store\nEast",-20\n1/2,"Say ""hi""\r\nagain",50'
      expect(clean(csv)).toEqual({ in: 50, out: 20 })
      expect(rows(csv).map(r => r[1])).toEqual(['Store East', 'Say "hi" again'])
    })
    it('reads an inch mark inside unquoted text', () => {
      expect(clean('Date,Description,Amount\n1/1,PIPE 5" STEEL,-20\n1/2,DEPOSIT,50')).toEqual({ in: 50, out: 20 })
    })
    it('refuses when a quote is never closed or closes in an odd place', () => {
      reason('Date,Description,Amount\n1/1,"Store,-20\n1/2,DEPOSIT,50')
      reason('Date,Description,Amount\n1/1,"Store,-20\n1/2,"DEPOSIT",50')
    })
    it('reads a file with one row and no heading, or says why not', () => {
      expect(clean('1/1/2026,RENT,-20.00')).toEqual({ in: 0, out: 20 })
    })
  })

  describe('1b: balance rows are not money in or out', () => {
    it.each([
      'Opening Balance', 'CLOSING BALANCE', 'Beginning balance as of 04/01/2026', 'Ending Balance on Apr 30',
      'Balance forward', 'Balance brought forward', 'Previous balance', 'Available Balance', 'Closing ledger balance',
    ])('skips "%s"', label => {
      expect(clean(`Date,Description,Amount\n1/1,${label},1000\n1/2,Rent,-100`)).toEqual({ in: 0, out: 100 })
    })
    it.each([
      'Balance transfer', 'Credit card balance payment', 'Payment of closing balance', 'Current balance payment',
      'NEW BALANCE STORE 0123', 'Balance Yoga Studio',
    ])('counts "%s"', label => {
      expect(clean(`Date,Description,Amount\n1/1,${label},-1000\n1/2,Rent,-100`)).toEqual({ in: 0, out: 1100 })
    })
    it('refuses when a row may or may not be a balance', () => {
      expect(reason('Date,Description,Amount\n1/1,Opening balance checking 1234,1000\n1/2,Rent,-100')).toMatch(/balance/i)
      expect(reason('Date,Description,Amount\n1/1,New balance,1000\n1/2,Rent,-100')).toMatch(/balance/i)
    })
    it('skips balance rows in debit and credit files too', () => {
      expect(clean('Date,Description,Debit,Credit\n1/1,Opening Balance,,1000\n1/2,Rent,100,')).toEqual({ in: 0, out: 100 })
    })
  })

  describe('1c: no heading', () => {
    it('refuses two number columns when nothing shows which is the balance', () => {
      reason('1/1,Rent,900.00,-100.00')
      reason('1/1,Rent,900.00,-100.00\n1/2,Fee,850.00,-20.00')
      reason('1/1,Deposit,100,900.50\n1/2,Deposit,100,1200.50')
    })
    it('uses them when every balance follows from the amount, in either column order', () => {
      const amountFirst = '1/1,Rent,-100.00,900.00\n1/2,Fee,-20.00,880.00\n1/3,Pay,50.00,930.00'
      const balanceFirst = '1/1,Rent,900.00,-100.00\n1/2,Fee,880.00,-20.00\n1/3,Pay,930.00,50.00'
      const newestFirst = '1/3,Pay,50.00,930.00\n1/2,Fee,-20.00,880.00\n1/1,Rent,-100.00,900.00'
      for (const csv of [amountFirst, balanceFirst, newestFirst]) expect(clean(csv)).toEqual({ in: 50, out: 120 })
    })
    it('asks about one column of amounts without any sign', () => {
      expect(asked('1/1/2026,RENT,1500.00\n1/2/2026,PAY,2000.00')).toMatchObject({ direction: true })
    })
  })

  describe('1d: a second heading', () => {
    it('reads the columns again when they are swapped', () => {
      const csv = 'Date,Description,Debit,Credit\n1/1,Rent,100,\nDate,Description,Credit,Debit\n1/2,Pay,500,\n1/3,Fee,,20'
      expect(clean(csv)).toEqual({ in: 500, out: 120 })
    })
    it('refuses a second heading it does not understand', () => {
      expect(reason('Date,Description,Amount\n1/1,Rent,-100\nDate,Description,Alpha,Beta\n1/2,Pay,500,1')).toMatch(/heading/i)
      expect(reason('Date,Description,Debit,Credit\n1/1,Rent,100,\nWhen,Description,Credit,Debit\n1/2,Pay,500,')).toMatch(/heading/i)
    })
    it('refuses when transactions stand above the first heading', () => {
      reason('1/1,Rent,-100.00\nDate,Description,Amount\n1/2,Pay,500')
    })
  })

  describe('1e: a column that says debit or credit', () => {
    it.each(['Debit/Credit', 'D/C', 'Type', 'CR/DR', 'Credit Debit Indicator'])('uses "%s"', heading => {
      expect(clean(`Date,Description,Amount,${heading}\n1/1,Rent,100,D\n1/2,Pay,500,C`)).toEqual({ in: 500, out: 100 })
      expect(clean(`Date,Description,Amount,${heading}\n1/1,Rent,100,Debit\n1/2,Pay,500,Credit`)).toEqual({ in: 500, out: 100 })
    })
    it.each(['Debit/Credit', 'D/C', 'Type'])('refuses unclear values under "%s"', heading => {
      expect(reason(`Date,Description,Amount,${heading}\n1/1,Rent,100,D\n1/2,Pay,500,X`)).toMatch(/debit or credit/i)
      reason(`Date,Description,Amount,${heading}\n1/1,Rent,100,D\n1/2,Pay,500,`)
    })
    it('refuses when the label and the sign disagree', () => {
      reason('Date,Description,Amount,Type\n1/1,Rent,-100,Debit\n1/2,Refund,30,Debit')
      reason('Date,Description,Amount,D/C\n1/1,Rent,-100,C')
    })
    it('keeps signed amounts when the type is only a kind of payment', () => {
      expect(clean('Details,Posting Date,Description,Amount,Type,Balance\nDEBIT,1/1/2026,Rent,-100,ACH_DEBIT,900\nCREDIT,1/2/2026,Pay,500,DEPOSIT,1400'))
        .toEqual({ in: 500, out: 100 })
      expect(clean('Date,Description,Type,Amount\n1/1,Rent,Sale,-100\n1/2,Thanks,Payment,500')).toEqual({ in: 500, out: 100 })
    })
  })

  it('refuses when a row has an amount but no readable date', () => {
    expect(reason('Date,Description,Amount\n1/1,Rent,-100\nPending,Fuel,-40')).toMatch(/date/i)
    expect(clean('Date,Description,Amount\n1/1,Rent,-100\nTotal,,-100')).toEqual({ in: 0, out: 100 })
  })
})

describe('parseCSVText: second review', () => {
  const read = (csv: string) => {
    const s = parsed(csv)
    return s.problem ? { problem: s.problem } : { in: s.totalCredits, out: s.totalDebits }
  }
  const refused = (match = /no totals are shown/i) => ({ problem: expect.stringMatching(match) })

  describe('3a: a debit or credit column is known by its values', () => {
    it.each(['DC', 'D/C', 'Dr./Cr.', 'Posting', 'Side', ''])('under the heading "%s"', heading => {
      for (const [d, c] of [['D', 'C'], ['dr', 'cr'], ['D.R.', 'C.R.'], ['Debit', 'CREDIT'], ['DBIT', 'CRDT']]) {
        expect(read(`Date,Description,Amount,${heading}\n1/1,Rent,100,${d}\n1/2,Pay,500,${c}`)).toEqual({ in: 500, out: 100 })
      }
    })
    it('reads a column of plus and minus signs', () => {
      expect(read('Date,Description,Sign,Amount\n1/1,Rent,-,100\n1/2,Pay,+,500')).toEqual({ in: 500, out: 100 })
    })
    it.each(['DC', 'Posting', 'Category'])('asks about other values or blanks between them under "%s"', heading => {
      const { direction, rows } = asked(`Date,Description,Amount,${heading}\n1/1,Rent,100,D\n1/2,Pay,500,X`)
      expect(direction || rows.includes(3)).toBe(true)
      expect(asked(`Date,Description,Amount,${heading}\n1/1,Rent,100,D\n1/2,Pay,500,C\n1/3,Fee,5,`)).toEqual({ direction: true, rows: [4], in: 505, out: 100 })
    })
    it('does not take a cleared mark, or the kind of card or account, for a label', () => {
      for (const heading of ['Clr', 'Card Type', 'Account Type', 'Mark']) {
        expect(asked(`Date,Description,Amount,${heading}\n1/1,Rent,100,C\n1/2,Fuel,50,C`)).toMatchObject({ direction: true })
        expect(read(`Date,Description,Amount,${heading}\n1/1,Rent,-100,C\n1/2,Pay,500,C`)).toEqual({ in: 500, out: 100 })
      }
    })
    it('asks about amounts without any sign or label', () => {
      expect(asked('Date,Description,Amount\n1/1,Rent,100\n1/2,Pay,500')).toEqual({ direction: true, rows: [], in: 600, out: 0 })
    })
    it('accepts them when the running balance explains every one', () => {
      expect(read('Date,Description,Amount,Balance\n1/1,Opening balance,,1000\n1/2,Pay,500,1500\n1/3,Pay,20,1520')).toEqual({ in: 520, out: 0 })
      expect(read('Date,Description,Amount,Balance\n1/1,Rent,100,900\n1/2,Pay,500,1400')).toEqual(refused())
    })
  })

  describe('3b: balance rows', () => {
    const words = ['Opening', 'Beginning', 'Starting', 'Previous', 'Closing', 'Ending']
    it.each([
      ...words.flatMap(w => [`${w} Balance`, `${w} Bal`, `${w} Bal.`, `${w.toUpperCase()} LEDGER BALANCE`, `Balance - ${w}`, `${w} account bal 04/01/2026`]),
      ...['Balance', 'Bal', 'Bal.'].flatMap(b => ['Forward', 'Forwarded', 'Fwd', 'Brought Forward', 'Carried Forward', 'B/F', 'C/F', 'b/fwd', 'Brought Down', 'Carried Down'].map(f => `${b} ${f}`)),
      'B/F', 'C/F', 'Brought forward', 'Carried forward 1/31',
    ])('"%s" is not money', label => {
      expect(read(`Date,Description,Amount\n1/1,${label},1000\n1/2,Rent,-100`)).toEqual({ in: 0, out: 100 })
    })
    it.each([
      'Balance transfer', 'Balance transfer fee', 'Credit card balance payment', 'Payment - previous balance', 'Interest on opening balance',
      'BF Goodrich Tires', 'CF Moto Parts', 'New Balance Store 12', 'Forward Air Freight', 'Starting Line Gym', 'Balboa Park Parking', 'Total Wine & More',
    ])('"%s" counts', label => {
      expect(read(`Date,Description,Amount\n1/1,${label},-1000\n1/2,Rent,-100`)).toEqual({ in: 0, out: 1100 })
    })
    it.each(['Balance at start of period', 'Your opening balance checking', 'Balance from last statement', 'Opening balance adjustment', 'Total deposits this period'])(
      '"%s" is refused', label => {
        expect(read(`Date,Description,Amount\n1/1,${label},1000\n1/2,Rent,-100`)).toEqual(refused(/balance/))
      })
  })

  describe('3c: a plus or minus needs no label', () => {
    it.each(['ACH', 'Sale', 'Transfer', ''])('Type "%s"', type => {
      expect(read(`Date,Description,Type,Amount\n1/1,Pay,${type},+1000.00`)).toEqual({ in: 1000, out: 0 })
      expect(read(`Date,Description,Type,Amount\n1/1,Pay,${type},+1000.00\n1/2,Rent,${type},-20`)).toEqual({ in: 1000, out: 20 })
      expect(read(`Date,Description,Type,Amount\n1/1,Pay,${type},1000.00CR\n1/2,Rent,${type},20.00DR`)).toEqual({ in: 1000, out: 20 })
    })
    it('refuses a bare amount in a file that marks money in with a plus', () => {
      expect(read('Date,Description,Amount\n1/1,Pay,+1000\n1/2,Rent,20')).toEqual(refused())
      expect(read('Date,Description,Amount\n1/1,Pay,1000 CR\n1/2,Rent,20')).toEqual(refused())
    })
  })

  describe('3d: the running balance has to agree', () => {
    const file = (...lines: string[]) => ['Date,Description,Amount,Balance', ...lines].join('\n')
    const good = ['1/1,Rent,-100,900', '1/2,Pay,500,1400', '1/3,Fee,-5,1395']
    it('accepts it in file order and newest first', () => {
      expect(read(file(...good))).toEqual({ in: 500, out: 105 })
      expect(read(file(...[...good].reverse()))).toEqual({ in: 500, out: 105 })
    })
    it('accepts missing balances, and asks about rows after the last one', () => {
      for (const blank of [[0], [1], [2], [0, 1], [1, 2], [0, 1, 2]]) {
        const lines = good.map((l, i) => (blank.includes(i) ? l.replace(/,[^,]*$/, ',') : l))
        for (const ordered of [lines, [...lines].reverse()]) {
          if (blank.includes(2) && blank.length === 1) {
            expect(asked(file(...ordered))).toEqual({ direction: false, rows: [ordered === lines ? 4 : 2], in: 500, out: 105 })
          } else expect(read(file(...ordered))).toEqual({ in: 500, out: 105 })
        }
      }
    })
    it('asks about a pending row that is not in the balance yet', () => {
      expect(asked(file('1/1,Rent,-100,900', '1/2,Pending fuel,-40,', '1/2,Pay,500,1400'))).toEqual({ direction: false, rows: [3], in: 500, out: 140 })
    })
    it('accepts one balance repeated on every row, and separate accounts in one file', () => {
      expect(read(file('1/1,Rent,-100.00,900.00', '1/2,Pay,500.00,900.00', '1/3,Fee,-5.00,900.00'))).toEqual({ in: 500, out: 105 })
      expect(read('Account Number,Date,Description,Amount,Balance\n1,1/1,Rent,-100,900\n1,1/2,Pay,50,950\n2,1/1,Fee,-5,20\n2,1/2,Pay,5,25'))
        .toEqual({ in: 55, out: 105 })
    })
    it('asks about one gap in a long file, and refuses one amount that went the other way', () => {
      const long = (change: (n: number, i: number) => [number, number]) => {
        let balance = 1000
        return file(...Array.from({ length: 21 }, (_, i) => {
          const [amount, moved] = change(i % 3 ? -10 - i : 50, i)
          balance += moved
          return `1/${i + 1},Row,${amount},${balance}`
        }))
      }
      const { in: moneyIn, out } = read(long(n => [n, n])) as { in: number; out: number }
      expect(asked(long((n, i) => [n, i === 9 ? n + 777 : n]))).toEqual({ direction: false, rows: [11], in: moneyIn, out })
      expect(read(long((n, i) => [i === 10 ? -n : n, n]))).toEqual(refused(/running balance/))
    })
    it('asks about the three gaps in the sample bank statement', () => {
      const csv = readFileSync('public/test-data/riverside-cafe/april-2026/bank-statement-chase-april-2026.csv', 'utf8')
      expect(asked(csv)).toEqual({ direction: false, rows: [16, 42, 43], in: 82933.7, out: 38316.33 })
    })
    it('asks when the balance says something else', () => {
      expect(read(file('1/1,Rent,-100.00,900.00', '1/2,Fuel,50.00,850.00', '1/3,Fee,-5.00,845.00'))).toEqual(refused(/row 3 .*running balance/))
      expect(read(file('1/1,Rent,-100,900', '1/3,Fee,-5,1395'))).toEqual(refused(/row 3 .*running balance/))
      // The columns are the wrong way round, or it is a loan
      expect(asked('Date,Description,Debit,Credit,Balance\n1/1,Pay,500,,1500\n1/2,Rent,,100,1400')).toEqual({ direction: true, rows: [], in: 100, out: 500 })
    })
  })

  it('asks about a Debit or Credit column whose own signs differ', () => {
    expect(asked('Date,Description,Debit,Credit\n1/1,Rent,100,\n1/2,Refund,-30,')).toMatchObject({ direction: false, rows: [3] })
    expect(asked('Date,Description,Debit,Credit\n1/1,Rent,100,\n1/2,Pay,,-500')).toMatchObject({ direction: false, rows: [3] })
    expect(asked('Date,Description,Debit,Credit,Balance\n1/1,Rent,100,,900\n1/2,Refund,-30,,930')).toMatchObject({ rows: [3] })
  })

  it('needs evidence for the first row too when there is no heading', () => {
    expect(read('1/1,Rent,100.00,900.00\n1/2,Pay,50.00,950.00\n1/3,Pay,50.00,1000.00')).toEqual(refused())
  })
})

describe('parseCSVText: third review', () => {
  const refused = (csv: string, why = /no totals are shown/) => {
    const s = parseCSVText(csv)
    expect({ review: s.review, n: s.transactions.length, in: s.totalCredits, out: s.totalDebits }).toEqual({ review: undefined, n: 0, in: 0, out: 0 })
    expect(s.problem).toMatch(why)
  }
  const accepted = (csv: string) => {
    const s = parseCSVText(csv)
    expect(s.problem).toBeUndefined()
    return s.transactions.map(t => t.amount)
  }

  describe('1: columns that contradict each other', () => {
    const both = /both debit and credit/
    it('refuses them, whichever is filled completely', () => {
      refused('Date,Description,Amount,D/C,Type\n1/1,Rent,100,D,Credit', both)
      refused('Date,Description,Amount,D/C,Type\n1/1,Rent,100,D,Credit\n1/2,Pay,500,C,', both)
      refused('Date,Description,Amount,D/C,Type\n1/1,Rent,100,D,\n1/2,Pay,500,C,Debit\n1/3,Pay,5,C,Credit', both)
      refused('Date,Description,Amount,D/C,Type\n1/1,Rent,100,D,ACH\n1/2,Pay,500,C,Debit', both)
      refused('Date,Description,Amount,D/C,Category\n1/1,Rent,100,D,Credit\n1/2,Pay,500,C,Sales', both)
    })
    it('refuses a word or a DR or CR that contradicts the sign or the column', () => {
      refused('Date,Description,Amount,Type\n1/1,Rent,-100,Credit\n1/2,Pay,500,', both)
      refused('Date,Description,Debit,Credit,Type\n1/1,Rent,100,,Credit\n1/2,Pay,,500,Credit', both)
      refused('Date,Description,Amount\n1/1,Rent,-100 CR\n1/2,Pay,500 CR')
    })
    it('reads columns that agree, or say something else', () => {
      expect(accepted('Date,Description,Amount,D/C,Type\n1/1,Rent,100,D,Debit\n1/2,Pay,500,C,')).toEqual([-100, 500])
      expect(accepted('Date,Description,Amount,D/C,Type\n1/1,Rent,100,D,ACH\n1/2,Pay,500,C,Wire')).toEqual([-100, 500])
    })
  })

  describe('2: asks for confirmation when signs are the only evidence', () => {
    const card = 'Date,Description,Amount\n1/1,Shop,80\n1/2,Paid,-20'
    it('gives both readings, and nothing usable before the answer', () => {
      expect(asked(card)).toEqual({ direction: true, rows: [], in: 80, out: 20 })
      const review = parseCSVText(card).review!
      expect(confirmReading(review, 'as_written').transactions.map(t => t.amount)).toEqual([80, -20])
      expect(confirmReading(review, 'reversed')).toMatchObject({ totalCredits: 20, totalDebits: 80, transactions: [{ amount: -80 }, { amount: 20 }] })
    })
    it.each([
      ['minus', '-100.00', '500.00'], ['brackets', '(100.00)', '500.00'], ['plus and minus', '-100.00', '+500.00'], ['trailing minus', '100.00-', '500.00'],
    ])('asks for %s', (_, debit, credit) => {
      expect(asked(`Date,Description,Amount\n1/1,Rent,${debit}\n1/2,Pay,${credit}`)).toEqual({ direction: true, rows: [], in: 500, out: 100 })
      expect(asked(`Date,Description,Amount\n1/1,Rent,${debit}`)).toMatchObject({ direction: true })
    })
    it('does not ask when a label, DR or CR, two columns or the running balance show it', () => {
      for (const csv of [
        'Date,Description,Amount,Type\n1/1,Rent,-100,Debit\n1/2,Pay,500,ACH',
        'Date,Description,Amount\n1/1,Rent,100 DR\n1/2,Pay,500 CR',
        'Date,Description,Debit,Credit\n1/1,Rent,100,\n1/2,Pay,,500',
        'Date,Description,Amount,Balance\n1/1,Rent,-100.00,900.00\n1/2,Pay,500.00,1400.00',
      ]) expect(accepted(csv)).toEqual([-100, 500])
    })
    it('asks for a card, where the balance may be what is owed', () => {
      const owed = 'Date,Description,Amount,Balance\n1/1,Shop,80.00,80.00\n1/2,Shop,20.00,100.00\n1/3,Paid,-50.00,50.00'
      expect(asked(owed, { card: true })).toEqual({ direction: true, rows: [], in: 100, out: 50 })
      expect(asked(owed.replace('Paid', 'PAYMENT - THANK YOU'))).toMatchObject({ direction: true })
      expect(asked(owed.replace(/80.00,80/, '-80.00,80').replace('20.00,100', '-20.00,100').replace('-50.00', '50.00'), { card: true }))
        .toEqual({ direction: true, rows: [], in: 50, out: 100 })
    })
    it('uses the dates to see which way the balance runs', () => {
      const file = (...dates: string[]) => ['Date,Description,Amount,Balance', ...dates.map((d, i) => `${d},Row,+10.00,${990 - i * 10}.00`)].join('\n')
      expect(asked(file('1/1', '1/2', '1/3'))).toMatchObject({ direction: true }) // the money went out, or the balance is owed
      expect(accepted(file('1/3', '1/2', '1/1'))).toEqual([10, 10, 10])
      expect(asked(file('1/1', '1/1', '1/1'))).toMatchObject({ direction: true }) // could be either
    })
  })

  describe('3: a row that does not fit the balance is never dropped', () => {
    const eleven = (odd: string) => ['Date,Description,Amount,Balance', ...Array.from({ length: 11 }, (_, i) =>
      `1/${i + 1},Row,${i === 6 ? odd : '-10.00'},${990 - i * 10}.00`)].join('\n')
    it('names the row, also when only one in ten is wrong', () => {
      expect(accepted(eleven('-10.00'))).toHaveLength(11)
      const csv = eleven('-9.00')
      expect(asked(csv)).toEqual({ direction: false, rows: [8], in: 0, out: 109 })
      expect(parseCSVText(csv).problem).toMatch(/1 row must be checked: row 8 \(1\/7 Row -9\.00\) does not fit/)
      expect(asked(eleven('19.00'))).toMatchObject({ rows: [8] })
    })
    it('names all of them when more do not fit, and trusts the balance for nothing else', () => {
      expect(asked(eleven('-9.00').replace('1/3,Row,-10.00', '1/3,Row,-9.00'))).toEqual({ direction: true, rows: [4, 8], in: 0, out: 108 })
    })
    it('counts rows like a spreadsheet, and asks about rows without an amount or with an unreadable balance', () => {
      expect(asked('Date,Description,Amount,Type\n\n1/1,Rent,-100,Debit\n1/2,Transfer,,')).toMatchObject({ rows: [4] })
      expect(asked('Date,Description,Amount,Balance\n1/1,Rent,-100.00,900.00\n1/2,Fee,-5.00,895.00\n1/3,Fee,-5.00,"8.90,00"')).toMatchObject({ rows: [4] })
    })
  })

  describe('4: an amount that was cut at its thousands comma', () => {
    const file = (...lines: string[]) => ['Date,Description,Amount,Balance', ...lines].join('\n')
    it('is never used in silence', () => {
      const open = (csv: string) => {
        const s = parseCSVText(csv)
        expect({ n: s.transactions.length, in: s.totalCredits, out: s.totalDebits }).toEqual({ n: 0, in: 0, out: 0 })
        expect(s.problem).toMatch(/thousands comma|could not read the amount/i)
      }
      for (const odd of ['1/2,Equipment,-1,200.00,', '1/2,Equipment,-1,200.00', '1/2,Equipment,$1,200.00,', '1/2,Equipment,(1,200.00),', '1/2,Equipment,-1,200.00,600.00']) {
        open(file('1/1,Rent,-100.00,1900.00', odd, '1/3,Fee,-5.00,'))
        open(file(odd))
      }
      open('Date,Description,Debit,Credit,Balance\n1/1,Rent,100.00,,900.00\n1/2,Pay,,1,200.00,')
      open('Date,Amount,Description\n1/1,-100.00,Rent\n1/2,-1,200.00,Equipment')
      open('Date,Description,Amount,Balance\n1/1,Rent,-20.00,1,200.00\n1/2,Fee,-5.00,995.00')
    })
    it('is not suspected when the balance confirms the row, or the column has whole amounts', () => {
      expect(accepted(file('1/1,Rent,-100.00,1201.00', '1/2,Fee,-1,200.00', '1/3,Pay,50.00,250.00').replace('1201.00', '201.00'))).toEqual([-100, -1, 50])
      expect(accepted(file('1/1,Fee,-5,995.00', '1/2,Pay,500,1495.00'))).toEqual([-5, 500])
      expect(accepted(file('1/1,Fee,-5.00,995.00,', '1/2,Pay,500.00,1495.00,'))).toEqual([-5, 500])
    })
    it('refuses an amount like 1.500, which may be one and a half or fifteen hundred', () => {
      refused('Date,Description,Amount\n1/1,Rent,-1.500\n1/2,Pay,500.00')
    })
  })

  describe('5: first and last date', () => {
    const period = (...dates: string[]) => {
      const s = parsed(['Date,Description,Amount', ...dates.map(d => `${d},Row,-1.00`)].join('\n'))
      return [s.startDate, s.endDate]
    }
    it('are the earliest and the latest, whatever the order in the file', () => {
      expect(period('11/20/2026', '11/02/2026', '11/28/2026', '11/05/2026')).toEqual(['11/02/2026', '11/28/2026'])
      expect(period('2026-11-05', '2026-11-02', '2026-11-09')).toEqual(['2026-11-02', '2026-11-09'])
      expect(period('1/15/27', '12/20/26')).toEqual(['12/20/26', '1/15/27'])
    })
    it('are left empty when the file does not show whether the day or the month comes first', () => {
      expect(period('11/02/2026', '11/05/2026')).toEqual([null, null])
      expect(period('12/30', '1/2')).toEqual([null, null])
      expect(period('05/05/2026')).toEqual(['05/05/2026', '05/05/2026'])
    })
    it('are turned round when the day must come first', () => {
      const s = parsed('Date,Description,Amount\n28/11/2026,Row,-1.00\n05/11/2026,Row,-2.00')
      expect([s.startDate, s.endDate]).toEqual(['11/05/2026', '11/28/2026'])
      expect(s.transactions.map(t => t.date)).toEqual(['11/28/2026', '11/05/2026'])
    })
  })
})

describe('parseCSVText: fourth review', () => {
  const refused = (csv: string, why: RegExp) => {
    const s = parseCSVText(csv)
    expect({ review: s.review, n: s.transactions.length, in: s.totalCredits, out: s.totalDebits }).toEqual({ review: undefined, n: 0, in: 0, out: 0 })
    expect(s.problem).toMatch(why)
  }
  const accepted = (csv: string) => {
    const s = parseCSVText(csv)
    expect(s.problem).toBeUndefined()
    return s.transactions.map(t => t.amount)
  }
  const both = (csv: string) => {
    const { review } = parseCSVText(csv)
    return (['as_written', 'reversed'] as const).map(a => confirmReading(review!, a)).map(r => [r.transactions.map(t => t.amount), r.totalDebits, r.totalCredits])
  }

  describe('1: a file that says it is a card, wherever it says so', () => {
    // 100 spent and 50 paid back. The balance is what is owed, and rises with a purchase.
    const list = ['Date,Description,Amount,Balance', '1/1,Shop,60.00,60.00', '1/2,Shop,40.00,100.00', '1/3,Paid,-50.00,50.00']
    const file = (...lines: string[]) => lines.join('\n')
    const column = (heading: string, value: string) => list.map((l, i) => `${l},${i ? value : heading}`).join('\n')
    it('is trusted as a bank file only when nothing says card', () => {
      expect(accepted(file(...list))).toEqual([60, 40, -50])
      expect(accepted(file('Checking Account Statement', '', ...list))).toEqual([60, 40, -50])
      expect(accepted(file('Visa Debit Card Statement', ...list))).toEqual([60, 40, -50])
      expect(accepted(column('Account Type', 'Checking'))).toEqual([60, 40, -50])
    })
    it.each([
      ['title', file('Credit Card Statement', ...list)],
      ['title next to a date', file('Card ending in 1234,1/31/2026', '', ...list)],
      ['name of the card', file('Account:,Visa Platinum', ...list)],
      ['loan', file('Line of Credit', ...list)],
      ['last line', file(...list, 'Credit Card Statement')],
      ['account type', column('Account Type', 'Credit Card')],
      ['account name', column('Account', 'MASTERCARD 1234')],
      ['type', column('Type', 'Credit Card')],
      ['no heading', file('Credit Card Statement', ...list.slice(1))],
    ])('asks: %s', (_, csv) => {
      expect(asked(csv)).toEqual({ direction: true, rows: [], in: 100, out: 50 })
      expect(both(csv)[1]).toEqual([[-60, -40, 50], 100, 50])
    })
    it('needs no question when words say debit and credit', () => {
      expect(accepted('Credit Card Statement\nDate,Description,Debit,Credit\n1/1,Shop,60.00,\n1/2,Paid,,50.00')).toEqual([-60, 50])
    })
    it('asks about each account when a card and a bank account share one list', () => {
      const mixed = 'Date,Account Type,Description,Amount\n1/1,Checking,Rent,-100.00\n1/2,Credit Card,Shop,80.00'
      const { review } = parseCSVText(mixed)
      expect(review!.reading.lists).toMatchObject([{ name: 'Account Checking', asked: true }, { name: 'Account Credit Card', asked: true }])
      // One answer cannot be right for both, so only the bookkeeper is asked, who can switch each
      expect(isOneQuestion(review!)).toBe(false)
      expect(switchList(confirmReading(review!, 'as_written'), 1)).toMatchObject({ totalDebits: 180, totalCredits: 0, transactions: [{ amount: -100 }, { amount: -80 }] })
      expect(accepted(mixed.replace('Amount', 'Amount,Type').replace('-100.00', '-100.00,Debit').replace('80.00', '80.00,Credit'))).toEqual([-100, 80])
    })
  })

  describe('2: an amount next to its debit and credit columns', () => {
    const file = (...lines: string[]) => ['Date,Description,Debit,Credit,Amount', ...lines].join('\n')
    it('is accepted when it says the same, or is blank', () => {
      expect(accepted(file('1/1,Rent,10.00,,-10.00', '1/2,Pay,,20.00,20.00'))).toEqual([-10, 20])
      expect(accepted(file('1/1,Rent,10.00,,10.00', '1/2,Pay,,20.00,20.00'))).toEqual([-10, 20])
      expect(accepted(file('1/1,Rent,10.00,,', '1/2,Pay,,20.00,20.00'))).toEqual([-10, 20])
      expect(accepted('Date,Description,Debit,Credit,Foreign Amount\n1/1,Rent,10.00,,9.20')).toEqual([-10])
    })
    it.each([
      ['another amount', '1/2,Rent,10.00,,-100.00'], ['another amount without a sign', '1/2,Pay,,10.00,100.00'],
      ['the other direction', '1/2,Pay,,10.00,-10.00'], ['a plus on a debit', '1/2,Rent,10.00,,+10.00'],
      ['an amount and no debit or credit', '1/2,Rent,,,-10.00'], ['an unreadable amount', '1/2,Rent,10.00,,1.0.0'],
    ])('is refused with the row number: %s', (_, odd) => {
      refused(file('1/1,Rent,5.00,,-5.00', odd, '1/3,Pay,,20.00,20.00'), /amount in row 3 is not the same/)
    })
  })

  describe('4: the answer changes only what was asked', () => {
    const words = 'Date,Description,Amount,Type\n1/1,Rent,100.00,Debit\n1/2,Pay,500.00,Credit'
    const signs = 'Date,Description,Amount\n1/3,Shop,80.00\n1/4,Paid,-20.00'
    it('leaves a list alone that says debit and credit itself', () => {
      for (const [csv, ...expected] of [
        [`${words}\n${signs}`, [-100, 500, 80, -20], [-100, 500, -80, 20]],
        [`${signs}\n${words}`, [80, -20, -100, 500], [-80, 20, -100, 500]],
      ] as Array<[string, number[], number[]]>) {
        expect(asked(csv)).toMatchObject({ direction: true })
        expect(both(csv)).toEqual([[expected[0], 120, 580], [expected[1], 180, 520]])
      }
    })
    it('leaves an account alone whose balance shows the direction', () => {
      const csv = 'Account Number,Date,Description,Amount,Balance\n1,1/1,Rent,-100.00,900.00\n1,1/2,Pay,50.00,950.00\n2,1/1,Shop,80.00,\n2,1/2,Paid,-20.00,'
      expect(both(csv).map(r => r[0])).toEqual([[-100, 50, 80, -20], [-100, 50, -80, 20]])
    })
    it('asks about every list, and leaves files with several to the bookkeeper', () => {
      expect(isOneQuestion(parseCSVText(signs).review!)).toBe(true)
      for (const csv of [`${signs}\n${signs}`, `${signs}\nDate,Payee,Amount\n1/5,Rent,-100.00`, `${signs}\nSavings account\n${signs}`]) {
        expect(asked(csv)).toMatchObject({ direction: true, rows: [] })
        expect(isOneQuestion(parseCSVText(csv).review!)).toBe(false)
      }
    })
  })

  it('asks when the opening balance and one balance on every row do not fit the amounts', () => {
    const file = (opening: string) => `Date,Description,Type,Amount,Balance\n1/1,Opening balance,,,${opening}\n1/2,Rent,Debit,-100.00,900.00\n1/2,Pay,Credit,50.00,900.00`
    expect(accepted(file('950.00'))).toEqual([-100, 50])
    expect(asked(file('1000.00'))).toEqual({ direction: false, rows: [2], in: 50, out: 100 })
  })
})

/*
 * Generated files with known transactions. For every row the direction and the amount are
 * compared, not only the totals. A file may be read right, asked about, or refused.
 * "Silent" means that numbers came out that are not the known ones: never allowed.
 */
describe('parseCSVText: how plus and minus were read is always shown', () => {
  const PLUS_IN = 'Amounts without a minus were counted as money in, amounts with a minus as money out.'
  const PLUS_OUT = 'Amounts without a minus were counted as money out, amounts with a minus as money in.'
  const BANK = 'Date,Description,Amount,Balance\n1/1,Store,-15,985.00\n1/2,Payroll,20.50,1005.50'

  const accepted = (csv: string) => {
    const s = parseCSVText(csv)
    expect(s.problem).toBeUndefined()
    return s.transactions.map(t => t.amount)
  }

  it('says it when the totals are used without a question, and can switch them', () => {
    const s = parseCSVText(BANK)
    expect(s.problem).toBeUndefined()
    expect(readingNotes(s)).toEqual([PLUS_IN])
    const other = switchList(s, 0)
    expect(other).toMatchObject({ totalCredits: 15, totalDebits: 20.5, transactions: [{ amount: 15 }, { amount: -20.5 }] })
    expect(readingNotes(other)).toEqual([PLUS_OUT])
    expect(switchList(other, 0)).toEqual(s)
    expect(switchList(s, 1)).toBe(s)
  })

  it('says it after an answer too', () => {
    const { review } = parseCSVText(SAMPLE)
    expect(readingNotes(confirmReading(review!, 'as_written'))).toEqual([PLUS_IN])
    expect(readingNotes(confirmReading(review!, 'reversed'))).toEqual([PLUS_OUT])
  })

  it('says nothing when words settle it', () => {
    for (const csv of ['Date,Description,Debit,Credit\n1/1,Rent,5.00,\n1/2,Pay,,9.00', 'Date,Description,Type,Amount\n1/1,Rent,Debit,-5.00\n1/2,Pay,Credit,9.00']) {
      expect(readingNotes(parseCSVText(csv))).toEqual([])
    }
  })

  it('has one note and one switch for each account', () => {
    const s = parseCSVText(`Date,Account,Description,Amount,Balance
1/1,A,Rent,-10.00,90.00
1/1,B,Fee,-1.00,49.00
1/2,A,Pay,30.00,120.00
1/2,B,Pay,5.00,54.00`)
    expect(readingNotes(s)).toEqual([`Account A: ${PLUS_IN}`, `Account B: ${PLUS_IN}`])
    expect(switchList(s, 1).transactions.map(t => t.amount)).toEqual([-10, 1, 30, -5])
  })

  it('asks when debit and credit move the balance the other way, as for a loan', () => {
    const csv = 'Date,Description,Debit,Credit,Balance\n1/1,Draw,100.00,,1100.00\n1/2,Paid,,40.00,1060.00\n1/3,Draw,7.00,,1067.00'
    expect(asked(csv)).toEqual({ direction: true, rows: [], in: 40, out: 107 })
    const { review } = parseCSVText(csv)
    expect(readingNotes(confirmReading(review!, 'as_written'))[0]).toMatch(/^Debit and credit were counted as written, but the balance moves the other way/)
    expect(confirmReading(review!, 'reversed')).toMatchObject({ totalCredits: 107, totalDebits: 40 })
  })

  describe('1: a card named anywhere but in a description', () => {
    const file = (product: string, footer = '') =>
      `Date,Description,Product Type,Amount,Balance\n1/1,Store,${product},80.00,580.00\n1/2,Payment,${product},-20.00,560.00${footer}`
    it('is asked about', () => {
      for (const csv of [
        file('Visa Credit Card'), file('MasterCard'), file('American Express'),
        ...['Credit Card Statement,1/31/2026', '1/31/2026,Credit Card Statement,,,', 'Credit Card Statement', 'Card statement as of 1/31/2026'].map(f => file('Standard', `\n${f}`)),
        `Credit Card Statement,1/31/2026\n${file('Standard')}`,
        file('Standard').replace('Product Type', 'Credit Card'),
      ]) expect(asked(csv), csv).toMatchObject({ direction: true, in: 80, out: 20 })
    })
    it('but not for a description or a debit card', () => {
      for (const csv of [file('Standard'), file('Visa Debit Card'), file('Standard').replace('Payment', 'Payment to Visa Credit Card')]) {
        expect(accepted(csv), csv).toEqual([80, -20])
      }
    })
  })

  it('2: asks when money moved but the balance never did', () => {
    const file = (opening: string, balance: string) =>
      `Date,Description,Debit,Credit,Balance\n1/1,Opening balance,,,${opening}\n1/2,Store,10.00,,${balance}\n1/3,Fuel,20.00,,${balance}`
    expect(asked(file('100.00', '100.00'))).toMatchObject({ rows: [2], out: 30 })
    // The balance at the end of the day on every row of that day
    expect(accepted(file('100.00', '70.00').replace('1/3', '1/2'))).toEqual([-10, -20])
  })

  describe('3: a row as long as the heading holds no cut number', () => {
    it('unless the balance says so', () => {
      expect(accepted(BANK)).toEqual([-15, 20.5])
      expect(asked(BANK.replace('1005.50', '1205.50'))).toMatchObject({ rows: [2, 3] })
    })
    it('and an unquoted comma in the description is no cut number either', () => {
      expect(accepted(BANK.replace('Store', 'Store, Inc'))).toEqual([-15, 20.5])
      expect(accepted('Date,Description,Debit,Credit\n1/1,STORE, INC,80.00,\n1/2,PAY,,2000.00')).toEqual([-80, 2000])
    })
    it('but a row that is longer than the others and could mean two things is asked about', () => {
      expect(asked('Date,Description,Debit,Credit\n1/1,RENT,80.00,\n1/2,STORE, 5,,20.00,\n1/3,FEE,1.00,')).toMatchObject({ rows: [3] })
    })
  })

  it('4: a long list with an empty last column takes no longer than one without', () => {
    const file = (n: number, end: string) => {
      let balance = 1e6
      return 'Date,Description,Amount,Balance\n' + Array.from({ length: n }, (_, i) => {
        const amount = i % 3 ? -1 : -2
        balance += amount
        return `1/2/2026,Row ${i},${amount}.00,${balance}.00${end}`
      }).join('\n')
    }
    for (const csv of [file(50_000, ','), file(50_000, ',').replace(',\n', '\n'), file(100_000, ','), file(200_000, ',')]) {
      const start = performance.now()
      expect(accepted(csv)).toHaveLength(csv.split('\n').length - 1)
      // About one second for the longest. Looking at every row again for each row took 17 seconds for 100,000.
      expect(performance.now() - start).toBeLessThan(8_000)
    }
  }, 60_000)
})

describe('parseCSVText: decided for each account', () => {
  const rowsOf = (csv: string) => {
    const s = parseCSVText(csv)
    const { transactions, lists = [] } = s.review?.reading ?? s
    return { asked: lists.filter(l => l.asked).map(l => l.name), noted: lists.filter(l => !l.asked).map(l => l.name), amounts: transactions.map(t => t.amount), lists }
  }

  const accepted = (csv: string) => {
    const s = parseCSVText(csv)
    expect(s.problem).toBeUndefined()
    return s.transactions.map(t => t.amount)
  }

  it('1: labels in one account do not settle another', () => {
    const csv = 'Date,Account,Description,Type,Amount\n1/2,Checking,Rent,Debit,-100.00\n1/3,Visa Credit Card,Store,Sale,80.00'
    expect(asked(csv)).toEqual({ direction: true, rows: [], in: 80, out: 100 })
    const { review } = parseCSVText(csv)
    expect(isOneQuestion(review!)).toBe(true)
    expect(confirmReading(review!, 'reversed')).toMatchObject({ totalDebits: 180, totalCredits: 0 })
    // The same without a card word, and with the card in a column that is not for accounts
    expect(rowsOf(csv.replace('Visa Credit Card', 'Second'))).toMatchObject({ asked: ['Account Second'], noted: [] })
    expect(rowsOf(csv.replace(',Account,', ',Product,')).asked).toHaveLength(1)
  })

  it('rows without a word next to rows with one always have a note', () => {
    const s = parseCSVText('Date,Description,Type,Amount\n1/2,Rent,Debit,-100.00\n1/3,Store,Other,80.00')
    expect(readingNotes(s)).toEqual(['Rows 2 to 3, rows without debit or credit: Amounts without a minus were counted as money in, amounts with a minus as money out.'])
    expect(switchList(s, 0).transactions.map(t => t.amount)).toEqual([-100, -80])
  })

  it('rows that name no account belong to the only one there is', () => {
    const csv = 'Date,Account,Description,Debit,Credit,Balance\n,,Opening balance,,,100.00\n1/2,A,Store,10.00,,100.00\n1/3,A,Fuel,20.00,,100.00'
    expect(asked(csv)).toMatchObject({ rows: [2], out: 30 })
  })

  it('2: a plus or minus in its own column is no more than one on the amount', () => {
    const csv = 'Credit Card Statement\nDate,Description,Sign,Amount\n1/1,Purchase,+,80.00\n1/2,Payment,-,20.00'
    expect(asked(csv)).toEqual({ direction: true, rows: [], in: 80, out: 20 })
    expect(asked(csv.replace('\n1/2,Payment,-,20.00', ''))).toMatchObject({ direction: true, in: 80 })
    expect(asked(csv.replace('Credit Card Statement\n', ''))).toMatchObject({ direction: true })
    expect(asked(csv.replace('Sign', 'DC'))).toMatchObject({ direction: true })
    // With words it is settled
    expect(rowsOf(csv.replace('+', 'Debit').replace('-', 'Credit'))).toMatchObject({ asked: [], noted: [], amounts: [-80, 20] })
  })

  it('3: a fee, tax or other currency is not the amount', () => {
    for (const side of ['Fee Amount', 'Tax Amount', 'Foreign Amount', 'Original Currency Amount']) {
      expect(rowsOf(`Date,Description,Amount (USD),${side}\n1/1,Store,-80.00,1.00\n1/2,Pay,500.00,0.00`).amounts, side).toEqual([-80, 500])
      expect(rowsOf(`Date,Description,${side},Amount USD\n1/1,Store,1.00,-80.00`).amounts, side).toEqual([-80])
    }
    // The only amount there is
    expect(rowsOf('Date,Description,Local Amount\n1/1,Store,-80.00\n1/2,Pay,500.00').amounts).toEqual([-80, 500])
  })

  it('the amount of the account goes before the one in another currency', () => {
    const csv = 'Date,Description,Type,Amount (Account Currency),Transaction Amount (USD)\n1/2,Store,Debit,-110.00,-80.00'
    expect(accepted(csv)).toEqual([-110])
    expect(accepted('Date,Description,Type,Transaction Amount (USD),Amount (Account Currency)\n1/2,Store,Debit,-80.00,-110.00')).toEqual([-110])
    // Not clear: asked, with the other number
    expect(parseCSVText(csv.replace('Transaction Amount (USD)', 'Amount')).problem).toMatch(/row 2 .*-110\.00\) has another amount, -80\.00, in a second amount column/)
    // Only such columns: the fee comes last
    expect(asked('Date,Description,Type,Fee Amount,Foreign Amount\n1/2,Store,Debit,-1.00,-80.00')).toMatchObject({ rows: [2], out: 80 })
  })

  it('two accounts under Source Account have a switch each', () => {
    const csv = 'Date,Source Account,Description,Amount,Balance\n1/1,Checking,Rent,-10.00,90.00\n1/1,Savings,In,5.00,55.00\n1/2,Checking,Pay,30.00,120.00\n1/2,Savings,Fee,-1.00,54.00'
    const s = parseCSVText(csv)
    expect(readingNotes(s)).toHaveLength(2)
    expect(switchList(s, 1).transactions.map(t => t.amount)).toEqual([-10, -5, 30, 1])
  })

  it('a dash on its own is an empty cell', () => {
    for (const dash of ['-', '–', '—', '$ -']) {
      expect(accepted(`Date,Description,Debit,Credit\n1/1,Payroll,${dash},500.00\n1/2,Rent,20.00,${dash}`)).toEqual([500, -20])
      expect(accepted(`Date,Description,Debit,Credit,Amount\n1/1,Payroll,${dash},500.00,500.00\n1/2,Rent,20.00,${dash},${dash}`)).toEqual([500, -20])
      expect(asked(`Date,Description,Debit,Credit\n1/1,Payroll,${dash},500.00\n1/2,Rent,${dash},${dash}`)).toMatchObject({ direction: false, rows: [3] })
      expect(asked(`Date,Description,Type,Amount\n1/1,Payroll,Credit,500.00\n1/2,Rent,Debit,${dash}`)).toMatchObject({ direction: false, rows: [3] })
    }
    // In a column for signs it is still a minus
    expect(asked('Date,Description,Sign,Amount\n1/1,Rent,—,100\n1/2,Pay,+,500')).toEqual({ direction: true, rows: [], in: 500, out: 100 })
  })

  it('4: a long list without a heading is read once', () => {
    for (const n of [50_000, 200_000]) {
      let balance = 1e6
      const csv = Array.from({ length: n }, (_, i) => `1/2/2026,Row ${i},${i % 3 ? -1 : -2}.00,${(balance -= i % 3 ? 1 : 2)}.00`).join('\n')
      const start = performance.now()
      expect(parseCSVText(csv).transactions).toHaveLength(n)
      expect(performance.now() - start).toBeLessThan(8_000)
    }
  }, 60_000)

  it('many accounts take no longer than one', () => {
    const csv = 'Date,Account,Description,Amount\n' + Array.from({ length: 50_000 }, (_, i) => `1/2/2026,A${i % 5000},Row,-1.00`).join('\n')
    const start = performance.now()
    const { review } = parseCSVText(csv)
    expect(review!.reading.lists).toHaveLength(5000)
    expect(confirmReading(review!, 'reversed').totalCredits).toBe(50_000)
    expect(performance.now() - start).toBeLessThan(8_000)
  }, 60_000)

  it('two or three accounts in every mix of labels, signs, balance and card word', () => {
    // Money in is plus. A card that only uses signs writes them the other way round.
    const truth = [-100, 40, -7.5, 60]
    interface Kind { says: 'words and signs' | 'words' | 'signs' | 'sign column' | 'some words'; balance: boolean; card: boolean }
    const kinds: Kind[] = (['words and signs', 'words', 'signs', 'sign column', 'some words'] as const).flatMap(says =>
      [false, true].flatMap(balance => [false, true].map(card => ({ says, balance, card }))))
    const lines = ({ says, balance, card }: Kind, n: number) => {
      const turn = card && says !== 'words and signs' && says !== 'some words' && says !== 'words' ? -1 : 1
      let total = 1000
      return truth.map((t, i) => {
        total += t * turn
        const word = says === 'words' || says === 'words and signs' || (says === 'some words' && i < 2)
        const type = word ? (t < 0 ? 'Debit' : 'Credit') : says === 'sign column' ? (t * turn < 0 ? '-' : '+') : 'Other'
        const amount = says === 'words' || says === 'sign column' ? Math.abs(t) : t * turn
        return `1/${i + 1},${card ? 'Visa Card' : 'Bank'} ${n},Row ${i},${type},${amount.toFixed(2)},${balance ? total.toFixed(2) : ''}`
      })
    }
    const check = (mix: Kind[], together: boolean) => {
      const all = mix.map(lines)
      const body = together ? all.flat() : truth.flatMap((_, i) => all.map(l => l[i]))
      const csv = `Date,Account,Description,Type,Amount,Balance\n${body.join('\n')}`
      const s = parseCSVText(csv)
      const reading = s.review?.reading ?? s
      expect(reading.transactions, `${s.problem}\n${csv}`).toHaveLength(truth.length * mix.length)
      mix.forEach((kind, n) => {
        const name = `Account ${kind.card ? 'Visa Card' : 'Bank'} ${n}`
        const place = body.flatMap((l, i) => (l.split(',')[1] === name.slice(8) ? [i] : []))
        const list = reading.lists?.find(l => l.name === name)
        const got = place.map(i => reading.transactions[i].amount)
        const settled = kind.says === 'words' || kind.says === 'words and signs'
        const why = `${name} ${JSON.stringify(kind)}\n${csv}`
        // Words settle it. Anything else is in a list, and a card or an unproven sign is asked about.
        expect(list?.rows ?? [], why).toEqual(settled ? [] : kind.says === 'some words' ? place.slice(2) : place)
        if (settled) expect(got, why).toEqual(truth)
        else {
          expect(list!.asked, why).toBe(kind.card || !(kind.balance || kind.says === 'some words'))
          const right = kind.card && kind.says !== 'some words' ? switchList(reading, reading.lists!.indexOf(list!)) : reading
          expect(place.map(i => right.transactions[i].amount), why).toEqual(truth)
        }
      })
    }
    for (const a of kinds) for (const b of kinds) {
      check([a, b], true)
      check([a, b], false)
      for (const c of kinds) check([a, b, c], false)
    }
  }, 60_000)
})

describe('generated files', { timeout: 60_000 }, () => {
  type Month = Array<[string, number]>
  const layouts = {
    'Date,Description,Amount': 'amount', 'Posting Date,Payee,Transaction Amount': 'amount', 'Date,Transaction,Value': 'amount',
    'Date,Description,Debit,Credit': 'split', 'Date,Details,Credit,Debit': 'split', 'Date,Description,Withdrawals (-),Deposits (+)': 'split', none: 'amount',
  }
  const abs = (n: number) => Math.abs(n).toFixed(2)
  const signs: Record<string, (n: number) => string> = {
    minus: n => n.toFixed(2), 'plus and minus': n => (n > 0 ? '+' : '-') + abs(n), 'plus only': n => (n > 0 ? '+' : '') + abs(n),
    brackets: n => (n < 0 ? `(${abs(n)})` : abs(n)), 'trailing minus': n => abs(n) + (n < 0 ? '-' : ''), 'dr and cr': n => abs(n) + (n < 0 ? ' DR' : ' CR'),
    'cr only': n => abs(n) + (n < 0 ? '' : ' CR'), 'whole and bare': n => String(Math.abs(n)), bare: abs,
  }
  type Label = [string, (n: number, i: number) => string]
  const label = (heading: string, debit: string, credit: string): Label => [heading, n => (n < 0 ? debit : credit)]
  const balances = ['none', 'every row', 'some rows', 'last row', 'opening row', 'labels in amount', 'first column'] as const

  interface Options {
    month: Month
    heading: string
    sign: string
    labels?: Array<Label | null>
    balance?: (typeof balances)[number]
    newestFirst?: boolean
    /** What the file shows for a row, when that is not what happened. */
    shows?: (n: number, i: number) => number
    /** The amount cell as text, and extra cells at the end of a row. */
    money?: (text: string, i: number) => string
    extra?: (i: number) => string
  }

  function build({ month, heading, sign, labels = [], balance = 'none', newestFirst = false, shows = n => n, money = t => t, extra = () => '' }: Options) {
    const split = layouts[heading as keyof typeof layouts] === 'split'
    const used = labels.filter(l => l !== null)
    const last = month.length - 1
    let running = 1000
    let lines = month.map(([text, n], i) => {
      running += n
      const shown = shows(n, i)
      const cells = split
        ? (heading.includes('Credit,Debit') ? [shown > 0, shown < 0] : [shown < 0, shown > 0]).map(on => (on ? money(sign === 'minus' && shown < 0 ? signs.minus(shown) : abs(shown), i) : ''))
        : [money(signs[sign](shown), i)]
      const hasBalance = ['every row', 'opening row', 'first column'].includes(balance) || (balance === 'some rows' && i % 2 === 0) || (balance === 'last row' && i === last)
      return { i, cells: [`4/${i + 1}/2026`, text, ...cells, ...used.map(l => l[1](n, i))], balance: hasBalance ? running.toFixed(2) : '', extra: extra(i) }
    })
    const blank = (text: string, amount: string, bal: string) => ({
      i: -1, cells: ['4/1/2026', text, amount, ...(split ? [''] : []), ...used.map(() => '')], balance: bal, extra: '',
    })
    if (balance === 'opening row') lines.unshift(blank('Opening Bal', '', '1000.00'))
    if (balance === 'labels in amount') lines = [blank('Balance Forwarded', '1000.00', ''), ...lines, blank('Closing Bal.', running.toFixed(2), '')]
    if (newestFirst) lines.reverse()
    const row = (cells: string[], bal: string) =>
      (balance === 'none' || balance === 'labels in amount' ? cells : balance === 'first column' ? [bal, ...cells] : [...cells, bal]).join(',')
    const top = heading === 'none' ? [] : [row([...heading.split(','), ...used.map(l => l[0])], 'Balance')]
    return {
      csv: [...top, ...lines.map(l => row(l.cells, l.balance) + l.extra)].join('\n'),
      truth: lines.filter(l => l.i >= 0).map(l => month[l.i][1]),
      rowOf: (i: number) => lines.findIndex(l => l.i === i) + 1 + top.length,
    }
  }

  interface Tally { right: number; asked: number; refused: number; silent: string[] }
  const tally = (): Tally => ({ right: 0, asked: 0, refused: 0, silent: [] })
  const same = (a: number[], b: number[]) => a.length === b.length && a.every((n, i) => n === b[i])

  /**
   * `wrongRow`: the file is wrong about this row. When a person is asked, it must be about that row, or about most rows.
   * Used without asking, the numbers must be the known ones all the same.
   * Otherwise one of the two readings must be the known one, or the question must point at rows or say that nothing shows the direction.
   */
  function check(result: Tally, { csv, truth }: { csv: string; truth: number[] }, wrongRow: number | null = null, options = {}) {
    const s = parseCSVText(csv, options)
    const amounts = s.transactions.map(t => t.amount)
    const total = (sign: number) => Math.round(truth.filter(n => n * sign > 0).reduce((t, n) => t + Math.abs(n), 0) * 100) / 100
    if (!s.problem) {
      if (same(amounts, truth) && s.totalCredits === total(1) && s.totalDebits === total(-1)) result.right++
      else result.silent.push(`${amounts} instead of ${truth}\n${csv}`)
    } else if (amounts.length > 0 || s.totalCredits !== 0 || s.totalDebits !== 0) result.silent.push(`numbers next to a problem\n${csv}`)
    else if (!s.review) result.refused++
    else {
      const readings = [confirmReading(s.review, 'as_written'), ...(s.review.direction ? [confirmReading(s.review, 'reversed')] : [])].map(r => r.transactions.map(t => t.amount))
      // Without any sign or word, no reading can be right for a list with both. The question says so.
      const nothing = s.review.reading.lists?.some(l => l.asked && l.shownBy === 'nothing')
      const fits = nothing || (wrongRow === null && readings.some(r => same(r, truth))) ||
        s.review.rows.some(r => wrongRow === null || r.row === wrongRow || r.why.startsWith('and all others')) || s.review.rows.length * 2 >= truth.length
      if (fits) result.asked++
      else result.silent.push(`asked, but not about the problem: ${s.problem}\n${csv}`)
    }
  }
  const done = (name: string, result: Tally) => {
    const { silent, ...counts } = result
    if (process.env.SHOW_LAYOUTS) console.log(name, counts, `silent ${silent.length}`)
    expect(silent.length, silent.slice(0, 3).join('\n\n')).toBe(0)
    return counts
  }

  const months: Month[] = [
    [['Rent', -100], ['Client payment', 500], ['ACH fuel', -40.25], ['Interest', 1.1], ['Supplies', -60]],
    [['Client payment', 500], ['Refund', 20]],
    [['Rent', -100], ['Fuel', -100], ['Fee', -5]],
    [['Client payment', 100], ['Rent', -100], ['Client payment', 100]],
  ]
  const labels: Array<Label | null> = [
    null, label('DC', 'D', 'C'), label('D/C', 'DR', 'CR'), label('Type', 'Debit', 'Credit'), label('Posting', 'debit', 'credit'), label('Sign', '-', '+'),
    label('Type', 'ACH', 'ACH'), label('Type', 'Withdrawal', 'Deposit'), ['Type', (n, i) => (i === 0 ? 'Other' : n < 0 ? 'D' : 'C')], label('Clr', 'C', 'C'),
    ['DC', (n, i) => (i === 1 ? '' : n < 0 ? 'D' : 'C')], label('Check Number', '', '1021'), label('Category', 'Rent', 'Credit'),
  ]
  const all = Object.entries(layouts).flatMap(([heading, kind]) =>
    Object.keys(signs).filter(sign => kind === 'amount' || ['minus', 'bare'].includes(sign)).map(sign => ({ heading, sign })))

  it('every layout, sign, label, balance and order', () => {
    const result = tally()
    for (const month of months) for (const layout of all) for (const lab of labels) for (const balance of balances) for (const newestFirst of [false, true]) {
      check(result, build({ ...layout, month, labels: [lab], balance, newestFirst }))
    }
    expect(done('layouts', result).right).toBeGreaterThan(result.refused)
  })

  it('two label columns, where one says the opposite for one row or is blank in places', () => {
    const result = tally()
    const agreeing = tally()
    const [month] = months
    for (const layout of all) for (const balance of balances) for (const first of labels.slice(1, 6)) for (const second of labels.slice(1, 6)) {
      if (!first || !second || layout.heading === 'none') continue
      for (const odd of [0, 1, 4]) for (const filled of ['all', 'only the odd one', 'not the first']) {
        const shown = (opposite: boolean): Label => [second[0], (n, i) =>
          (filled === 'only the odd one' && i !== odd) || (filled === 'not the first' && i === 0 && odd !== 0) ? '' : second[1](opposite && i === odd ? -n : n, i)]
        // The odd column stands first or last
        for (const pair of [[first, shown(true)], [shown(true), first]]) {
          const file = build({ ...layout, month, labels: pair, balance })
          check(result, file, file.rowOf(odd))
        }
        check(agreeing, build({ ...layout, month, labels: [first, shown(false)], balance }))
      }
    }
    expect(done('contradicting columns', result)).toMatchObject({ right: 0 })
    expect(done('agreeing columns', agreeing).right).toBeGreaterThan(0)
  })

  it('card files: purchases without a minus, or with one, and a balance that is owed', () => {
    const result = tally()
    const month: Month = [['Shop', -80], ['Fuel', -45.5], ['Payment received', 100], ['Shop', -12], ['Refund', 5]]
    for (const { heading, sign } of all) for (const lab of [null, label('Type', 'Sale', 'Payment'), label('Clr', 'C', 'C'), label('Category', 'Food', 'Credit')])
      for (const purchases of [1, -1]) for (const owed of [null, 1, -1]) for (const newestFirst of [false, true]) {
        // Columns and letters for debit and credit are not used the other way round
        if (purchases === 1 && (layouts[heading as keyof typeof layouts] === 'split' || sign.includes('cr'))) continue
        let balance = 200
        // Purchases (n < 0) are shown as they are, or the other way round. The debt grows with each.
        const file = build({
          heading, sign, month, newestFirst, labels: [lab, owed === null ? null : ['Balance', n => ((balance -= n) * owed).toFixed(2)]], shows: n => n * -purchases,
        })
        check(result, file, null, { card: true })
        // The same when only the file says that it is a card
        for (const csv of [`Credit Card Statement\n${file.csv}`, `Account:,Visa 1234\n\n${file.csv}`]) check(result, { ...file, csv })
      }
    expect(done('card files', result).asked).toBeGreaterThan(0)
  })

  it('debit and credit columns next to an amount that says the same, or something else in one row', () => {
    const same = tally()
    const different = tally()
    for (const month of months) for (const { heading, sign } of all) for (const shown of ['minus', 'plus and minus', 'brackets', 'bare']) for (const newestFirst of [false, true]) {
      if (layouts[heading as keyof typeof layouts] !== 'split') continue
      const file = (change: (n: number, i: number) => number, as = shown) =>
        build({ heading, sign, month, newestFirst, labels: [['Amount', (n, i) => signs[as](change(n, i))]] })
      check(same, file(n => n))
      for (const at of month.keys()) for (const change of [(n: number) => n * 10, (n: number) => n + 0.01, (n: number) => -n]) {
        const odd = file((n, i) => (i === at ? change(n) : n))
        // Without any sign in the amounts, a wrong direction is not in the file
        if (odd.csv !== file(n => n, 'bare').csv) check(different, odd, odd.rowOf(at))
      }
    }
    expect(done('repeated amounts', same)).toMatchObject({ asked: 0, refused: 0 })
    expect(done('contradicting amounts', different)).toMatchObject({ right: 0 })
  })

  it('one wrong amount, one wrong sign, or both, in a file with a running balance', () => {
    const result = tally()
    const month: Month = Array.from({ length: 24 }, (_, i) => [`Row ${i}`, [-10, 250, -31.4, -10, -7, 64][i % 6]])
    const short = months[0]
    const wrong: Array<(n: number) => number> = [n => n + 1, n => n * 10, n => -n, n => -n + 3, n => -n * 10]
    for (const m of [month, short]) for (const layout of all) for (const lab of [null, labels[1], labels[3], labels[6]]) for (const newestFirst of [false, true])
      for (const change of wrong) for (const at of [1, Math.floor(m.length / 2), m.length - 1]) {
        if (layout.heading === 'none' && lab) continue
        const file = build({ ...layout, month: m, labels: [lab], balance: 'every row', newestFirst, shows: (n, i) => (i === at ? change(n) : n) })
        // Some layouts show no sign at all: then a wrong sign is not in the file
        const right = build({ ...layout, month: m, labels: [lab], balance: 'every row', newestFirst })
        check(result, file, file.csv === right.csv ? null : file.rowOf(at))
      }
    const counts = done('wrong rows', result)
    expect(counts.asked).toBeGreaterThan(0)
  })

  it('thousands without quotes, with blank cells at the end of rows', () => {
    const result = tally()
    const month: Month = [['Rent', -100], ['Equipment', -1200], ['Client payment', 2345.6], ['Fee', -5]]
    const cut = (text: string) => text.replace(/(\d)(\d{3}\.)/, '$1,$2')
    for (const layout of all) for (const lab of labels) for (const balance of balances) for (const newestFirst of [false, true])
      for (const which of [[1], [2], [1, 2]]) for (const extra of ['', ',', ',,']) for (const everywhere of [false, true]) {
        if (!extra && everywhere) continue
        const make = (money: (t: string, i: number) => string) => build({
          ...layout, month, labels: [lab], balance, newestFirst, money, extra: i => (everywhere || which.includes(i) ? extra : ''),
        })
        const file = make((t, i) => (which.includes(i) ? cut(t) : t))
        // Whole amounts have no comma to lose
        const whole = make(t => t).csv.split('\n')
        const cutRow = file.csv.split('\n').findIndex((l, i) => l !== whole[i]) + 1
        check(result, file, cutRow || null)
      }
    done('cut thousands', result)
  })

  it('blank cells at the end of some or all rows change nothing', () => {
    const result = tally()
    for (const month of months) for (const layout of all) for (const lab of labels) for (const balance of balances) for (const some of [false, true]) {
      check(result, build({ ...layout, month, labels: [lab], balance, extra: i => (some && i % 2 ? '' : ',,') }))
    }
    expect(done('blank cells', result).right).toBeGreaterThan(0)
  })
})
