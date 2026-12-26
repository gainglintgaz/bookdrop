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

describe('parseCSVText: review findings', () => {
  /** Refused means: a reason, no rows and no totals. */
  const reason = (csv: string) => {
    const s = parseCSVText(csv)
    expect({ n: s.transactions.length, in: s.totalCredits, out: s.totalDebits }).toEqual({ n: 0, in: 0, out: 0 })
    expect(s.problem).toBeTruthy()
    return s.problem!
  }
  const clean = (csv: string) => {
    expect(parseCSVText(csv).problem).toBeUndefined()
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
    it('refuses one column of amounts without any sign', () => {
      reason('1/1/2026,RENT,1500.00\n1/2/2026,PAY,2000.00')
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
    const s = parseCSVText(csv)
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
    it.each(['DC', 'Posting', 'Category'])('refuses other values or blanks between them under "%s"', heading => {
      expect(read(`Date,Description,Amount,${heading}\n1/1,Rent,100,D\n1/2,Pay,500,X`)).toEqual(refused(/debit or credit/i))
      expect(read(`Date,Description,Amount,${heading}\n1/1,Rent,100,D\n1/2,Pay,500,C\n1/3,Fee,5,`)).toEqual(refused(/debit or credit/i))
    })
    it('does not take a cleared mark, or the kind of card or account, for a label', () => {
      for (const heading of ['Clr', 'Card Type', 'Account Type', 'Mark']) {
        expect(read(`Date,Description,Amount,${heading}\n1/1,Rent,100,C\n1/2,Fuel,50,C`)).toEqual(refused())
        expect(read(`Date,Description,Amount,${heading}\n1/1,Rent,-100,C\n1/2,Pay,500,C`)).toEqual({ in: 500, out: 100 })
      }
    })
    it('refuses amounts without any sign or label', () => {
      expect(read('Date,Description,Amount\n1/1,Rent,100\n1/2,Pay,500')).toEqual(refused(/debit or credit/i))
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
    it('accepts missing balances, wherever they are', () => {
      for (const blank of [[0], [1], [2], [0, 1], [1, 2], [0, 1, 2]]) {
        const lines = good.map((l, i) => (blank.includes(i) ? l.replace(/,[^,]*$/, ',') : l))
        expect(read(file(...lines))).toEqual({ in: 500, out: 105 })
        expect(read(file(...[...lines].reverse()))).toEqual({ in: 500, out: 105 })
      }
    })
    it('accepts a pending row that is not in the balance yet', () => {
      expect(read(file('1/1,Rent,-100,900', '1/2,Pending fuel,-40,', '1/2,Pay,500,1400'))).toEqual({ in: 500, out: 140 })
    })
    it('accepts one balance repeated on every row, and separate accounts in one file', () => {
      expect(read(file('1/1,Rent,-100,900', '1/2,Pay,500,900', '1/3,Fee,-5,900'))).toEqual({ in: 500, out: 105 })
      expect(read('Account Number,Date,Description,Amount,Balance\n1,1/1,Rent,-100,900\n1,1/2,Pay,50,950\n2,1/1,Fee,-5,20\n2,1/2,Pay,5,25'))
        .toEqual({ in: 55, out: 105 })
    })
    it('accepts one gap in a long file, but not one amount that went the other way', () => {
      const long = (change: (n: number, i: number) => [number, number]) => {
        let balance = 1000
        return file(...Array.from({ length: 21 }, (_, i) => {
          const [amount, moved] = change(i % 3 ? -10 - i : 50, i)
          balance += moved
          return `1/${i + 1},Row,${amount},${balance}`
        }))
      }
      expect(read(long(n => [n, n]))).toHaveProperty('in')
      expect(read(long((n, i) => [n, i === 9 ? n + 777 : n]))).toEqual(read(long(n => [n, n])))
      expect(read(long((n, i) => [i === 10 ? -n : n, n]))).toEqual(refused(/running balance/))
    })
    it('reads the sample bank statement, whose balance has three gaps', () => {
      const csv = readFileSync('public/test-data/riverside-cafe/april-2026/bank-statement-chase-april-2026.csv', 'utf8')
      expect(read(csv)).toEqual({ in: 82933.7, out: 38316.33 })
    })
    it('refuses when the balance says something else', () => {
      expect(read(file('1/1,Rent,-100,900', '1/2,Fuel,50,850', '1/3,Fee,-5,845'))).toEqual(refused(/running balance/))
      expect(read(file('1/1,Rent,-100,900', '1/3,Fee,-5,1395'))).toEqual(refused(/running balance/))
      expect(read('Date,Description,Debit,Credit,Balance\n1/1,Pay,500,,1500\n1/2,Rent,,100,1400')).toEqual(refused(/running balance/))
    })
  })

  it('refuses a Debit or Credit column whose own signs differ', () => {
    expect(read('Date,Description,Debit,Credit\n1/1,Rent,100,\n1/2,Refund,-30,')).toEqual(refused())
    expect(read('Date,Description,Debit,Credit\n1/1,Rent,100,\n1/2,Pay,,-500')).toEqual(refused())
    expect(read('Date,Description,Debit,Credit,Balance\n1/1,Rent,100,,900\n1/2,Refund,-30,,930')).toEqual(refused())
  })

  it('needs evidence for the first row too when there is no heading', () => {
    expect(read('1/1,Rent,100.00,900.00\n1/2,Pay,50.00,950.00\n1/3,Pay,50.00,1000.00')).toEqual(refused())
  })
})

/*
 * Every combination of layout, sign style, label, balance and order for the same
 * month, always in the way a bank writes it. The only allowed results are the
 * right total or a refusal with a reason.
 */
it('generated layouts give the right total or a refusal', () => {
  const months = [
    [['Rent', -100], ['Client payment', 500], ['ACH fuel', -40.25], ['Interest', 1.1], ['Supplies', -60]],
    [['Client payment', 500], ['Refund', 20]],
    [['Rent', -100], ['Fuel', -100], ['Fee', -5]],
    [['Client payment', 100], ['Rent', -100], ['Client payment', 100]],
  ] as Array<Array<[string, number]>>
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
  const labels: Array<Label | null> = [
    null, label('DC', 'D', 'C'), label('D/C', 'DR', 'CR'), label('Type', 'Debit', 'Credit'), label('Posting', 'debit', 'credit'), label('Sign', '-', '+'),
    label('Type', 'ACH', 'ACH'), label('Type', 'Withdrawal', 'Deposit'), ['Type', (n, i) => (i === 0 ? 'Other' : n < 0 ? 'D' : 'C')], label('Clr', 'C', 'C'),
    ['DC', (n, i) => (i === 1 ? '' : n < 0 ? 'D' : 'C')], label('Check Number', '', '1021'), label('Category', 'Rent', 'Credit'),
  ]
  const balances = ['none', 'every row', 'some rows', 'last row', 'opening row', 'labels in amount', 'first column'] as const

  const counts = { right: 0, refused: 0 }
  const wrong: string[] = []
  const refusedBy: Record<string, number> = {}
  for (const month of months) for (const [heading, kind] of Object.entries(layouts)) for (const [signName, sign] of Object.entries(signs))
    for (const lab of labels) for (const balance of balances) for (const newestFirst of [false, true]) {
      if (kind === 'split' && !['minus', 'bare'].includes(signName)) continue
      let running = 1000
      const last = month.length - 1
      let lines = month.map(([text, n], i) => {
        running += n
        const money = kind === 'amount' ? [sign(n)]
          : (heading.includes('Credit,Debit') ? [n > 0, n < 0] : [n < 0, n > 0]).map(on => (on ? (signName === 'minus' && n < 0 ? sign(n) : abs(n)) : ''))
        const shown = balance === 'every row' || balance === 'opening row' || balance === 'first column' || (balance === 'some rows' && i % 2 === 0) || (balance === 'last row' && i === last)
        return { cells: [`4/${i + 1}/2026`, text, ...money, ...(lab ? [lab[1](n, i)] : [])], balance: shown ? running.toFixed(2) : '' }
      })
      const blank = (text: string, amount: string, bal: string) => ({
        cells: ['4/1/2026', text, amount, ...(kind === 'split' ? [''] : []), ...(lab ? [''] : [])], balance: bal,
      })
      if (balance === 'opening row') lines.unshift(blank('Opening Bal', '', '1000.00'))
      if (balance === 'labels in amount') lines = [blank('Balance Forwarded', '1000.00', ''), ...lines, blank('Closing Bal.', running.toFixed(2), '')]
      if (newestFirst) lines.reverse()
      const withBalance = balance !== 'none' && balance !== 'labels in amount'
      const row = (cells: string[], bal: string) => (!withBalance ? cells : balance === 'first column' ? [bal, ...cells] : [...cells, bal]).join(',')
      const csv = [
        ...(heading === 'none' ? [] : [row([...heading.split(','), ...(lab ? [lab[0]] : [])], 'Balance')]),
        ...lines.map(l => row(l.cells, l.balance)),
      ].join('\n')

      const s = parseCSVText(csv)
      const right = [month.filter(m => m[1] > 0), month.filter(m => m[1] < 0)].map(ms => Math.round(ms.reduce((t, m) => t + Math.abs(m[1]), 0) * 100) / 100)
      if (s.problem) {
        counts.refused++
        const key = `${heading === 'none' ? 'no heading' : kind}, ${signName}`
        refusedBy[key] = (refusedBy[key] ?? 0) + 1
        if (s.transactions.length || s.totalCredits || s.totalDebits) wrong.push(csv)
      } else if (s.totalCredits === right[0] && s.totalDebits === right[1]) counts.right++
      else wrong.push(`${s.totalCredits} in, ${s.totalDebits} out, expected ${right.join(', ')}\n${csv}`)
    }
  if (process.env.SHOW_LAYOUTS) console.log(counts, `wrong ${wrong.length}`, refusedBy, wrong.slice(0, 5).join('\n\n'))
  expect(wrong.length, wrong.slice(0, 3).join('\n\n')).toBe(0)
  expect(counts.right).toBeGreaterThan(counts.refused / 2)
})
