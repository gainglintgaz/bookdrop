import { describe, expect, it } from 'vitest'
import { parseCSVText } from '../src/lib/parse-csv-statement'

/**
 * Common export layouts with made-up rows. The headings follow what banks, credit unions
 * and cards are known to use. None is a real export.
 *
 * `amounts` is the truth: money in is plus. `asks` is what a person has to confirm before
 * the totals are used. `noted`: the totals are used, with a note that says how plus and
 * minus were read. No ordinary file may be refused.
 */
type Asks = 'direction' | 'rows' | 'direction and rows'
export interface Layout { name: string; csv: string; amounts: number[]; asks?: Asks; noted?: true; plusIsOut?: true; readAs?: number[] }

const lines = (...l: string[]) => l.join('\n') + '\n'

export const LAYOUTS: Layout[] = [
  // ── Large banks
  { name: 'Bank with Details, Type, Balance and a trailing comma', amounts: [-1500, 2000, -12.5], csv: lines(
    'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #',
    'DEBIT,11/03/2026,"RENT",-1500.00,ACH_DEBIT,3500.00,,',
    'CREDIT,11/04/2026,"CLIENT PAYMENT",2000.00,ACH_CREDIT,5500.00,,',
    'DEBIT,11/05/2026,"FEE",-12.50,FEE_TRANSACTION,5487.50,,') },
  { name: 'The same bank, newest first', amounts: [-12.5, 2000, -1500], csv: lines(
    'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #',
    'DEBIT,11/05/2026,"FEE",-12.50,FEE_TRANSACTION,5487.50,,',
    'CREDIT,11/04/2026,"CLIENT PAYMENT",2000.00,ACH_CREDIT,5500.00,,',
    'DEBIT,11/03/2026,"RENT",-1500.00,ACH_DEBIT,3500.00,,') },
  { name: 'Bank with a summary above the list and a running balance', amounts: [-1500, 2000, -45.1], noted: true, csv: lines(
    'Description,,Summary Amt.',
    'Beginning balance as of 11/01/2026,,"5,000.00"',
    'Total credits,,"2,000.00"',
    'Total debits,,"-1,545.10"',
    'Ending balance as of 11/30/2026,,"5,454.90"',
    '',
    'Date,Description,Amount,Running Bal.',
    '11/01/2026,Beginning balance as of 11/01/2026,,"5,000.00"',
    '11/03/2026,"RENT","-1,500.00","3,500.00"',
    '11/04/2026,"CLIENT PAYMENT","2,000.00","5,500.00"',
    '11/06/2026,"PHONE","-45.10","5,454.90"') },
  { name: 'Bank without headings, amount second', amounts: [-1500, 2000, -45.1], asks: 'direction', csv: lines(
    '"11/03/2026","-1500.00","*","","RENT"',
    '"11/04/2026","2000.00","*","","CLIENT PAYMENT"',
    '"11/06/2026","-45.10","*","","PHONE"') },
  { name: 'Bank with Status, Debit and Credit', amounts: [-1500, 2000], csv: lines(
    '"Status","Date","Description","Debit","Credit"',
    '"Cleared","11/03/2026","RENT","1500.00",""',
    '"Cleared","11/04/2026","CLIENT PAYMENT","","2000.00"') },
  { name: 'Bank with unsigned amounts, Transaction Type and Balance', amounts: [-1500, 2000, -45.1], csv: lines(
    'Account Number,Transaction Description,Transaction Date,Transaction Type,Transaction Amount,Balance',
    '1234,RENT,11/03/26,Debit,1500.00,3500.00',
    '1234,CLIENT PAYMENT,11/04/26,Credit,2000.00,5500.00',
    '1234,PHONE,11/06/26,Debit,45.10,5454.90') },
  { name: 'Bank with DEBIT or CREDIT in Transaction and signed amounts', amounts: [-1500, 2000], csv: lines(
    '"Date","Transaction","Name","Memo","Amount"',
    '"2026-11-03","DEBIT","RENT","Download from bank.","-1500.00"',
    '"2026-11-04","CREDIT","CLIENT PAYMENT","Download from bank.","2000.00"') },
  { name: 'Bank with Withdrawals, Deposits and dollar signs', amounts: [-1500, 2000], csv: lines(
    'Date,Description,Withdrawals,Deposits,Category,Balance',
    '11/03/2026,RENT,"$1,500.00",,Housing,"$3,500.00"',
    '11/04/2026,CLIENT PAYMENT,,"$2,000.00",Income,"$5,500.00"') },
  { name: 'Bank with routing number, account and check number', amounts: [-1500, 2000, -250], csv: lines(
    'Date,Bank RTN,Account Number,Transaction Type,Description,Debit,Credit,Check Number,Account Running Balance',
    '2026-11-03,111000025,1234567,DEBIT,RENT,1500.00,,,3500.00',
    '2026-11-04,111000025,1234567,CREDIT,CLIENT PAYMENT,,2000.00,,5500.00',
    '2026-11-06,111000025,1234567,CHECK,CHECK,250.00,,1041,5250.00') },
  { name: 'Bank with brackets for money out and a daily balance', amounts: [-1500, -20, 2000], csv: lines(
    'Posted Date,Transaction Date,Transaction Type,Check/Serial #,Description,Amount,Daily Posted Balance',
    '11/03/2026,11/02/2026,Debit,,RENT,"($1,500.00)","$3,480.00"',
    '11/03/2026,11/02/2026,Debit,,FEE,($20.00),"$3,480.00"',
    '11/04/2026,11/04/2026,Credit,,CLIENT PAYMENT,"$2,000.00","$5,480.00"') },
  { name: 'Online bank with RunningBalance and a status', amounts: [-1500, 2000], csv: lines(
    '"Date","Status","Type","CheckNumber","Description","Withdrawal","Deposit","RunningBalance"',
    '"11/03/2026","Posted","ACH","","RENT","$1,500.00","","$3,500.00"',
    '"11/04/2026","Posted","ACH","","CLIENT PAYMENT","","$2,000.00","$5,500.00"') },
  { name: 'Online bank with a time and Withdrawal or Deposit in Type', amounts: [-1500, 2000], csv: lines(
    'Date, Time, Amount, Type, Description',
    '2026-11-03,04:15:21,-1500.00,Withdrawal,RENT',
    '2026-11-04,07:02:10,2000.00,Deposit,CLIENT PAYMENT') },
  { name: 'Business bank with many text columns', amounts: [-1500, 2000], asks: 'direction', csv: lines(
    'Date (UTC),Description,Amount,Status,Source Account,Bank Description,Reference,Note',
    '11/03/2026,Landlord,-1500.00,Sent,Checking ••1234,RENT,,',
    '11/04/2026,Client,2000.00,Sent,Checking ••1234,CLIENT PAYMENT,,') },
  { name: 'UK style bank with Paid out and Paid in', amounts: [-1500, 2000], csv: lines(
    'Date,Type,Description,Paid out,Paid in,Balance',
    '03/11/2026,DD,RENT,1500.00,,3500.00',
    '14/11/2026,BGC,CLIENT PAYMENT,,2000.00,5500.00') },

  // ── Credit unions
  { name: 'Credit union with Amount Debit and Amount Credit', amounts: [-1500, 2000], csv: lines(
    'Account Name : Business Checking',
    'Account Number : 1234',
    'Date Range : 11/01/2026-11/30/2026',
    'Transaction Number,Date,Description,Memo,Amount Debit,Amount Credit,Balance,Check Number,Fees  ',
    '"20261103",11/03/2026,"RENT","",-1500.00,,3500.00,,',
    '"20261104",11/04/2026,"CLIENT PAYMENT","",,2000.00,5500.00,,') },
  { name: 'Credit union with Amount and Balance', amounts: [-1500, 2000, -45.1], noted: true, csv: lines(
    'Date,Description,Amount,Balance',
    '11/03/2026,RENT,"($1,500.00)","$3,500.00"',
    '11/04/2026,CLIENT PAYMENT,"$2,000.00","$5,500.00"',
    '11/06/2026,PHONE,($45.10),"$5,454.90"') },
  { name: 'Credit union with Credit Debit Indicator', amounts: [-1500, 2000], csv: lines(
    'Posting Date,Transaction Date,Amount,Credit Debit Indicator,type,Type Group,Reference,Instructed Currency,Description',
    '11/03/2026,11/02/2026,1500.00,Debit,ACH,Transfers,,USD,RENT',
    '11/04/2026,11/04/2026,2000.00,Credit,ACH,Deposits,,USD,CLIENT PAYMENT') },
  { name: 'Credit union with Account ID, tags and a check number', amounts: [-1500, -250, 2000], noted: true, csv: lines(
    'Account ID,Transaction ID,Date,Description,Check Number,Category,Tags,Amount,Balance',
    '12-S1,9001,2026-11-03,RENT,,Housing,,-1500.00,3500.00',
    '12-S1,9002,2026-11-03,CHECK 1041,1041,,,-250.00,3250.00',
    '12-S1,9003,2026-11-04,CLIENT PAYMENT,,Income,,2000.00,5250.00') },
  { name: 'Credit union with the balance on the last row of a day only', amounts: [-1500, -20, 2000], noted: true, csv: lines(
    'Date,Description,Amount,Balance',
    '11/03/2026,RENT,-1500.00,',
    '11/03/2026,FEE,-20.00,3480.00',
    '11/04/2026,CLIENT PAYMENT,2000.00,5480.00') },

  // ── Cards
  { name: 'Card with Sale and Payment in Type', amounts: [-80, 500], asks: 'direction', csv: lines(
    'Transaction Date,Post Date,Description,Category,Type,Amount,Memo',
    '11/02/2026,11/03/2026,STORE,Shopping,Sale,-80.00,',
    '11/10/2026,11/10/2026,Payment Thank You-Mobile,,Payment,500.00,') },
  { name: 'Card with Card No., Debit and Credit', amounts: [-80, 500], csv: lines(
    'Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit',
    '2026-11-02,2026-11-03,1234,STORE,Merchandise,80.00,',
    '2026-11-10,2026-11-10,1234,AUTOPAY PYMT,Payment/Credit,,500.00') },
  { name: 'Card with a reference number and an address', amounts: [-80, 500], asks: 'direction', csv: lines(
    'Posted Date,Reference Number,Payee,Address,Amount',
    '11/03/2026,24000000000000000000001,"STORE","CITY TX ",-80.00',
    '11/10/2026,24000000000000000000002,"PAYMENT","",500.00') },
  { name: 'Card that writes purchases with a plus', amounts: [-80, 500], asks: 'direction', plusIsOut: true, csv: lines(
    'Date,Description,Card Member,Account #,Amount',
    '11/02/2026,STORE,A PERSON,-1001,80.00',
    '11/10/2026,ONLINE PAYMENT - THANK YOU,A PERSON,-1001,-500.00') },
  { name: 'Card with Trans. Date and a category', amounts: [-80, 500], asks: 'direction', plusIsOut: true, csv: lines(
    'Trans. Date,Post Date,Description,Amount,Category',
    '11/02/2026,11/03/2026,"STORE",80.00,"Merchandise"',
    '11/10/2026,11/10/2026,"INTERNET PAYMENT - THANK YOU",-500.00,"Payments and Credits"') },
  { name: 'Card with Amount (USD) and Purchased By', amounts: [-80, 500], asks: 'direction', plusIsOut: true, csv: lines(
    'Transaction Date,Clearing Date,Description,Merchant,Category,Type,Amount (USD),Purchased By',
    '11/02/2026,11/03/2026,"STORE CITY TX","Store","Shopping","Purchase","80.00","A Person"',
    '11/10/2026,11/10/2026,"ACH DEPOSIT","Ach Deposit","Payment","Payment","-500.00","A Person"') },
  { name: 'Card that writes credits with a minus in the Credit column', amounts: [-80, 500], asks: 'rows', readAs: [-80, -500], csv: lines(
    'Status,Date,Description,Debit,Credit',
    'Cleared,11/02/2026,STORE,80.00,',
    'Cleared,11/10/2026,PAYMENT,,-500.00') },
  // Without any word this looks exactly like a bank account, so only the note can help
  { name: 'Card with the amount owed as balance, and no word that says so', amounts: [-80, 500], noted: true, plusIsOut: true, csv: lines(
    'Date,Description,Amount,Balance',
    '11/02/2026,STORE,80.00,580.00',
    '11/10/2026,PAYMENT,-500.00,80.00') },

  // ── Forms that any of them may use
  { name: 'Three columns and nothing else', amounts: [-1500, 2000], asks: 'direction', csv: lines(
    'Date,Description,Amount',
    '11/03/2026,RENT,-1500.00',
    '11/04/2026,CLIENT PAYMENT,2000.00') },
  { name: 'Whole amounts with a balance', amounts: [-500, 200, -45], noted: true, csv: lines(
    'Date,Description,Amount,Balance',
    '11/03/2026,RENT,-500,500',
    '11/04/2026,CLIENT PAYMENT,200,700',
    '11/06/2026,PHONE,-45,655') },
  { name: 'Whole amounts in Debit and Credit', amounts: [-500, 200], csv: lines(
    'Date,Description,Debit,Credit',
    '11/03/2026,RENT,500,',
    '11/04/2026,CLIENT PAYMENT,,200') },
  { name: 'Whole amounts next to a balance of three digits with cents', amounts: [-15, 20.5], noted: true, csv: lines(
    'Date,Description,Amount,Balance',
    '1/1,Store,-15,985.00',
    '1/2,Payroll,20.50,1005.50') },
  { name: 'Quoted thousands and an empty last column in every row', amounts: [-1500, 12000], csv: lines(
    'Date,Description,Debit,Credit,Balance',
    '11/03/2026,RENT,"1,500.00",,"3,500.00",',
    '11/04/2026,CLIENT PAYMENT,,"12,000.00","15,500.00",') },
  { name: 'Trailing commas in the heading and the rows', amounts: [-1500, 2000], csv: lines(
    'Date,Description,Withdrawal,Deposit,,',
    '11/03/2026,RENT,1500.00,,,',
    '11/04/2026,CLIENT PAYMENT,,2000.00,,') },
  { name: 'Credit before Debit', amounts: [-1500, 2000], csv: lines(
    'Posted,Description,Credit,Debit',
    '11/03/2026,RENT,,1500.00',
    '11/04/2026,CLIENT PAYMENT,2000.00,') },
  { name: 'DR and CR behind the amount', amounts: [-1500, 2000], csv: lines(
    'Date,Particulars,Amount,Balance',
    '11/03/2026,RENT,1500.00 DR,3500.00 CR',
    '11/04/2026,CLIENT PAYMENT,2000.00 CR,5500.00 CR') },
  { name: 'Opening and closing balance as rows', amounts: [-1500, 2000], noted: true, csv: lines(
    'Date,Description,Amount,Balance',
    '11/01/2026,Opening balance,,5000.00',
    '11/03/2026,RENT,-1500.00,3500.00',
    '11/04/2026,CLIENT PAYMENT,2000.00,5500.00',
    '11/30/2026,Closing balance,,5500.00') },
  { name: 'A comma in the description without quotes', amounts: [-80, 2000], csv: lines(
    'Date,Description,Debit,Credit',
    '11/03/2026,STORE, INC,80.00,',
    '11/04/2026,CLIENT PAYMENT,,2000.00') },
  { name: 'A comma in the description without quotes, and a balance of three digits', amounts: [-15, -20.5], noted: true, csv: lines(
    'Date,Description,Amount,Balance',
    '11/03/2026,STORE, INC,-15,985.00',
    '11/04/2026,FUEL,-20.50,964.50') },
  { name: 'Windows line ends and a byte order mark', amounts: [-1500, 2000], csv: '\uFEFF' + [
    'Date,Description,Debit,Credit', '11/03/2026,RENT,1500.00,', '11/04/2026,CLIENT PAYMENT,,2000.00'].join('\r\n') },
  { name: 'Amount (USD) next to a fee', amounts: [-80, 500], asks: 'direction', csv: lines(
    'Date,Description,Amount (USD),Fee Amount',
    '11/02/2026,STORE,-80.00,1.50',
    '11/10/2026,CLIENT PAYMENT,500.00,0.00') },
  { name: 'Checking account with labels and a card without, in one list', amounts: [-1500, 2000, -80], asks: 'direction', readAs: [-1500, 2000, 80], csv: lines(
    'Date,Account,Description,Type,Amount',
    '11/03/2026,Checking,RENT,Debit,-1500.00',
    '11/04/2026,Checking,CLIENT PAYMENT,Credit,2000.00',
    '11/05/2026,Visa Credit Card,STORE,Sale,80.00') },
  { name: 'Two accounts, each with its own balance', amounts: [-1500, 300, 2000, -45], noted: true, csv: lines(
    'Date,Account Number,Description,Amount,Balance',
    '11/03/2026,1111,RENT,-1500.00,3500.00',
    '11/03/2026,2222,TRANSFER,300.00,1300.00',
    '11/04/2026,1111,CLIENT PAYMENT,2000.00,5500.00',
    '11/06/2026,2222,PHONE,-45.00,1255.00') },
  { name: 'Amount in the currency of the account next to the transaction amount', amounts: [-110, 220], csv: lines(
    'Date,Description,Type,Amount (Account Currency),Transaction Amount (USD)',
    '11/02/2026,STORE,Debit,-110.00,-80.00',
    '11/10/2026,CLIENT PAYMENT,Credit,220.00,160.00') },
  { name: 'Two amounts, and no heading says which is meant', amounts: [-110, 220], asks: 'rows', csv: lines(
    'Date,Description,Type,Amount,Net Amount',
    '11/02/2026,STORE,Debit,-110.00,-80.00',
    '11/10/2026,CLIENT PAYMENT,Credit,220.00,160.00') },
  { name: 'Two accounts under Source Account', amounts: [-1500, 300, 2000, -45], asks: 'direction', csv: lines(
    'Date,Source Account,Description,Amount',
    '11/03/2026,Checking,RENT,-1500.00',
    '11/03/2026,Savings,TRANSFER,300.00',
    '11/04/2026,Checking,CLIENT PAYMENT,2000.00',
    '11/06/2026,Savings,PHONE,-45.00') },
  { name: 'A dash for empty in Debit, Credit and Balance', amounts: [500, -80, -20], csv: lines(
    'Date,Description,Debit,Credit,Balance',
    '11/03/2026,Payroll,-,500.00,-',
    '11/04/2026,STORE,80.00,–,1420.00',
    '11/05/2026,FEE,$20.00,$ -,1400.00') },
  { name: 'A dash for an empty amount', amounts: [-80, 500], asks: 'rows', csv: lines(
    'Date,Description,Type,Amount',
    '11/03/2026,STORE,Debit,-80.00',
    '11/04/2026,CARD CHECK,Debit,—',
    '11/05/2026,CLIENT PAYMENT,Credit,500.00') },
  { name: 'Only money in, no signs', amounts: [2000, 300], asks: 'direction', csv: lines(
    'Date,Description,Amount',
    '11/03/2026,CLIENT PAYMENT,2000.00',
    '11/04/2026,CLIENT PAYMENT,300.00') },
]

describe('ordinary export layouts', () => {
  it.each(LAYOUTS.map(l => [l.name, l] as const))('%s', (_, { csv, amounts, asks, noted, plusIsOut, readAs }) => {
    const s = parseCSVText(csv)
    expect(s.problem !== undefined && !s.review, `refused: ${s.problem}`).toBe(false)
    const asked = s.review ? [s.review.direction && 'direction', s.review.rows.length > 0 && 'rows'].filter(Boolean).join(' and ') : undefined
    expect(asked, s.problem).toBe(asks)
    expect(!s.review && (s.lists ?? []).length > 0, 'has a note').toBe(noted ?? false)
    const found = (s.review?.reading ?? s).transactions.map(t => t.amount)
    expect(plusIsOut ? found.map(a => -a) : found).toEqual(readAs ?? amounts)
  })
})

/** Every heading word the reader knows for an account, an amount, a fee or another currency, in every layout it fits. */
describe('ordinary export layouts with other heading words', () => {
  const OWN = ['Account Amount', 'Amount (Account Currency)', 'Acct Amt', 'Billing Amount', 'Billed Amount', 'Posted Amount', 'Settled Amount', 'Settlement Amount']
  const PLAIN = ['Amount', 'Transaction Amount', 'Amount (USD)', 'Amt', 'Value', 'Net Amount']
  const SIDE = ['Fee Amount', 'Fees Amount', 'Tax Amount', 'VAT Amount', 'Foreign Amount', 'Foreign Currency Amount', 'Original Amount', 'Original Currency Amount', 'Transaction Currency Amount', 'Exchange Amount', 'FX Amount']
  const ACCOUNT = ['Account', 'Acct', 'Account Number', 'Acct No.', 'Account Name', 'Account Type', 'Account ID', 'Source Account', 'Bank Account', 'From Account', 'Account Nickname']
  const NO_ACCOUNT = ['Account Currency', 'Account Limit', 'Payee Account', 'Counterparty Account', 'Counter Party Account', 'Beneficiary Account', 'Recipient Account', 'Destination Account', 'To Account', 'Other Account']

  interface Table { layout: Layout; heading: string[]; rows: string[][]; amount: number; date: number }
  const cells = (line: string) => (line.match(/("[^"]*"|[^,]*)(,|$)/g) ?? []).slice(0, line.endsWith(',') ? undefined : -1).map(c => c.replace(/,$/, ''))
  const tables = LAYOUTS.flatMap((layout): Table[] => {
    const all = layout.csv.replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/)
    const at = all.findIndex(l => /\bdate\b/i.test(l) && l.split(',').length >= 3)
    if (at !== 0 || /without quotes/.test(layout.name)) return []
    const [heading, ...rows] = all.map(cells)
    const amounts = heading.flatMap((h, i) => (/\b(amount|amt)\b/i.test(h) && !/debit|credit|fee/i.test(h) ? [i] : []))
    if (rows.some(r => r.length !== rows[0].length)) return []
    return [{ layout, heading, rows, amount: amounts.length === 1 ? amounts[0] : -1, date: heading.findIndex(h => /date/i.test(h)) }]
  })
  const text = (heading: string[], rows: string[][]) => [heading, ...rows].map(r => r.join(',')).join('\n')
  /** Never refused, never other numbers. Asks what the layout asks, or more if `more`. */
  const check = ({ layout }: Table, csv: string, more = false) => {
    const s = parseCSVText(csv)
    const reading = s.review?.reading ?? s
    expect(s.problem !== undefined && !s.review, `refused: ${s.problem}\n${csv}`).toBe(false)
    const sign = layout.plusIsOut ? -1 : 1
    expect(reading.transactions.map(t => t.amount * sign), csv).toEqual(layout.readAs ?? layout.amounts)
    if (more) expect(s.review, csv).toBeDefined()
    else expect([s.review?.direction ?? false, (s.review?.rows.length ?? 0) > 0], `${s.problem}\n${csv}`).toEqual([/direction/.test(layout.asks ?? ''), /rows/.test(layout.asks ?? '')])
    return reading
  }
  const withAmount = tables.filter(t => t.amount >= 0)
  const rename = (t: Table, name: string) => t.heading.map((h, i) => (i === t.amount ? name : h))
  const other = (_: string[], i: number) => (i % 2 ? '7.77' : '3.33')
  /** The extra column in front of the amount, and behind everything. */
  const both = (t: Table, heading: string[], name: string, value: (r: string[], i: number) => string) => [
    text([...heading.slice(0, t.amount), name, ...heading.slice(t.amount)], t.rows.map((r, i) => [...r.slice(0, t.amount), value(r, i), ...r.slice(t.amount)])),
    ...(t.rows[0].length === heading.length ? [text([...heading, name], t.rows.map((r, i) => [...r, value(r, i)]))] : []),
  ]

  it('finds enough layouts to try', () => {
    expect(tables.length).toBeGreaterThan(35)
    expect(withAmount.length).toBeGreaterThan(20)
  })

  it('every word for the amount', () => {
    for (const t of withAmount) for (const name of [...OWN, ...PLAIN, ...SIDE]) {
      // A fee next to another fee: neither is the amount for sure
      check(t, text(rename(t, name), t.rows), SIDE.includes(name) && t.heading.some(h => /fee/i.test(h)))
    }
  })

  it('a fee, tax or other currency next to it', () => {
    for (const t of withAmount) for (const name of [...OWN, ...PLAIN]) for (const side of SIDE) {
      for (const csv of both(t, rename(t, name), side, other)) check(t, csv)
    }
    for (const t of tables.filter(t => t.amount < 0 && t.heading.length === t.rows[0].length)) for (const side of SIDE) {
      check(t, text([...t.heading, side], t.rows.map((r, i) => [...r, other(r, i)])))
    }
  })

  it('the transaction amount next to the amount of the account', () => {
    for (const t of withAmount) for (const name of OWN) for (const side of ['Transaction Amount', 'Transaction Amount (USD)']) {
      for (const csv of both(t, rename(t, name), side, other)) check(t, csv)
    }
  })

  it('two amounts that may both be meant: asks, unless they are the same or the balance settles it', () => {
    for (const t of withAmount) for (const [name, second] of [['Amount', 'Net Amount'], ['Amount', 'Transaction Amount'], ['Amount', 'Amount (USD)'], ['Billing Amount', 'Amount'], ['Local Amount', 'Net Amount'], ['Local Amount', 'Transaction Amount'], ['Local Currency Amount', 'Transaction Amount'], ['Posted Amount', 'Billed Amount']]) {
      for (const csv of both(t, rename(t, name), second, other)) {
        const s = parseCSVText(csv)
        const chosen = s.review?.reading ?? s
        expect(s.problem !== undefined && !s.review, `${s.problem}\n${csv}`).toBe(false)
        const right = JSON.stringify(chosen.transactions.map(a => a.amount * (t.layout.plusIsOut ? -1 : 1))) === JSON.stringify(t.layout.readAs ?? t.layout.amounts)
        expect(s.review !== undefined && s.review.rows.length > 0 || (right && t.heading.some(h => /bal/i.test(h))), csv).toBe(true)
      }
      for (const csv of both(t, rename(t, name), second, r => r[t.amount])) check(t, csv)
    }
  })

  it('every word for an account: two accounts are two lists, one account changes nothing', () => {
    for (const t of tables.filter(t => !t.heading.some(h => /account/i.test(h)) && t.heading.length === t.rows[0].length)) {
      for (const name of [...ACCOUNT, ...NO_ACCOUNT]) check(t, text([...t.heading, name], t.rows.map(r => [...r, 'Main'])))
      for (const name of NO_ACCOUNT) check(t, text([...t.heading, name], t.rows.map((r, i) => [...r, `N${i}`])))
      for (const name of ACCOUNT) {
        const twice = [...t.rows.map(r => [...r, 'First']), ...t.rows.map(r => [...r, 'Second'])]
        const s = parseCSVText(text([...t.heading, name], twice))
        const reading = s.review?.reading ?? s
        const alone = parseCSVText(t.layout.csv)
        const lists = (alone.review?.reading ?? alone).lists?.length ?? 0
        expect(reading.transactions, `${s.problem}`).toHaveLength(2 * t.layout.amounts.length)
        expect(reading.lists?.map(l => l.name) ?? []).toEqual(lists ? ['Account First', 'Account Second'] : [])
      }
    }
  })
})
