// parse-csv-statement.ts — pure CSV bank export parser (Node + browser).
// No PDF.js, no File API required. Used by browser upload path and server prep.

export interface CsvParsedTransaction {
  date: string
  description: string
  amount: number
  balance?: number
  category?: string
  raw: string
}

export interface CsvStatementSummary {
  statementType: 'bank'
  transactions: CsvParsedTransaction[]
  startDate: string | null
  endDate: string | null
  openingBalance: number | null
  closingBalance: number | null
  totalDebits: number
  totalCredits: number
  pageCount: number
  bankName: string | null
  /** Set when the file could not be read safely. No transactions or totals are returned. */
  problem?: string
}

const DATE_PATTERN = /^(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)/

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/** Lightweight vendor categorize for CSV path (subset of full engine). */
function categorizeVendorLite(description: string): string {
  const d = description.toLowerCase()
  if (/aws|amazon web|google cloud|microsoft|adobe|github|slack|zoom|notion/.test(d)) {
    return 'Software'
  }
  if (/office depot|staples|amazon|costco|walmart/.test(d)) return 'Office Supplies'
  if (/uber|lyft|delta|united|southwest|marriott|hilton/.test(d)) return 'Travel'
  if (/starbucks|mcdonald|restaurant|cafe|doordash|grubhub/.test(d)) return 'Meals'
  if (/att|verizon|comcast|utility|electric|gas|water/.test(d)) return 'Utilities'
  return 'Uncategorized'
}

interface CsvRecord {
  fields: string[]
  raw: string
}

/**
 * Split CSV text into records. A quoted field may hold commas and line breaks.
 * Returns null when the quotes do not pair up, because rows could then be lost.
 */
function readRecords(text: string): CsvRecord[] | null {
  const records: CsvRecord[] = []
  let fields: string[] = []
  let current = ''
  let state: 'plain' | 'quoted' | 'closed' = 'plain'
  let start = 0

  const endRecord = (end: number) => {
    fields.push(current)
    if (fields.some(f => f.trim())) records.push({ fields, raw: text.slice(start, end) })
    fields = []
    current = ''
    state = 'plain'
  }

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (state === 'quoted') {
      if (ch !== '"') current += ch
      else if (text[i + 1] === '"') {
        current += '"'
        i++
      } else state = 'closed'
    } else if (ch === ',') {
      fields.push(current)
      current = ''
      state = 'plain'
    } else if (ch === '\n' || ch === '\r') {
      endRecord(i)
      if (ch === '\r' && text[i + 1] === '\n') i++
      start = i + 1
    } else if (state === 'closed') {
      if (ch.trim()) return null
    } else if (ch === '"' && !current.trim()) {
      current = ''
      state = 'quoted'
    } else {
      current += ch
    }
  }
  if (state === 'quoted') return null
  endRecord(text.length)
  return records
}

function emptyCsvSummary(): CsvStatementSummary {
  return {
    statementType: 'bank',
    transactions: [],
    startDate: null,
    endDate: null,
    openingBalance: null,
    closingBalance: null,
    totalDebits: 0,
    totalCredits: 0,
    pageCount: 0,
    bankName: null,
  }
}

// ─── COLUMNS ──────────────────────────────────────────────────────────────

interface CsvColumns {
  dates: number[]
  description: number | null
  amount: number | null
  debit: number | null
  credit: number | null
  /** Columns whose heading says they may hold "Debit" or "Credit" next to the amount. */
  labels: number[]
  /** Columns that never say which way the money went: kind of card or account, cleared marks. */
  notLabels: number[]
  /** Running balance columns. */
  balances: number[]
  /** Account columns: a file with several accounts has several running balances. */
  accounts: number[]
}

const DEBIT_HEADING = /\b(debits?|dr|withdrawals?|money out|paid out)\b/
const CREDIT_HEADING = /\b(credits?|cr|deposits?|money in|paid in)\b/
const NOT_MONEY_HEADING = /\b(balance|bal|limit|card|number|no|score|available)\b/
const DESCRIPTION_HEADINGS = [
  /\bdescription\b/,
  /\b(payee|merchant)\b/,
  /^name$/,
  /\b(narrative|particulars|memo)\b/,
  /^(details|transaction)$/,
]

/** Lowercase words only, so "Withdrawals (-)" and "Amount (USD)" compare cleanly. */
function normalizeHeading(cell: string): string {
  return cell.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

function isDate(cell: string): boolean {
  return DATE_PATTERN.test(cell.trim()) || /^\d{4}-\d{2}-\d{2}/.test(cell.trim())
}

/** Read one money cell. Brackets, a minus on either side and DR mean money out. */
function parseMoney(cell: string): number | null {
  let text = cell.trim().replace(/[−–]/g, '-').replace(/[$£€\s]/g, '').toUpperCase()
  let negative = false
  const bracketed = text.match(/^\((.+)\)$/)
  if (bracketed) {
    negative = true
    text = bracketed[1]
  }
  if (/DR$/.test(text)) negative = true
  text = text.replace(/(DR|CR)$/, '')
  if (/^-|-$/.test(text)) negative = true
  text = text.replace(/^[-+]|-$/g, '')

  if (!/^(\d{1,3}(,\d{3})+|\d+)?(\.\d{1,2}0*)?$/.test(text) || text === '') return null
  const value = parseFloat(text.replace(/,/g, ''))
  return negative && value !== 0 ? -value : value
}

/** Match a heading row to columns. Returns null unless both date and money are clear. */
function readHeading(row: string[]): CsvColumns | null {
  const headings = row.map(normalizeHeading)
  const find = (test: (h: string) => boolean): number[] =>
    headings.flatMap((h, i) => (h && test(h) ? [i] : []))

  const dates = find(h => /\bdate\b/.test(h) || h === 'posted')
  const debits = find(h => DEBIT_HEADING.test(h) && !CREDIT_HEADING.test(h) && !NOT_MONEY_HEADING.test(h))
  const credits = find(h => CREDIT_HEADING.test(h) && !DEBIT_HEADING.test(h) && !NOT_MONEY_HEADING.test(h))
  const amounts = find(h => (/\b(amount|amt)\b/.test(h) || h === 'value') && !NOT_MONEY_HEADING.test(h))
    .filter(i => !debits.includes(i) && !credits.includes(i))
  const exactAmount = amounts.filter(i => headings[i] === 'amount' || headings[i] === 'transaction amount')
  const notLabels = find(h => /\b(card|account|acct|cleared|clr|reconciled)\b/.test(h))
  const labels = find(
    h => /\b(type|indicator|sign)$/.test(h) || h === 'details' || h === 'transaction' ||
      /^(d ?c|c ?d|d ?r ?c ?r|c ?r ?d ?r|d ?b ?c ?r)$/.test(h) || (DEBIT_HEADING.test(h) && CREDIT_HEADING.test(h)),
  ).filter(i => !notLabels.includes(i))
  const balances = find(h => /\b(balance|bal)\b/.test(h) && !/\b(limit|type|date)\b/.test(h))
  const accounts = find(h => /^(account|acct)( (number|no|name|id))?$/.test(h))
  const others = { labels, notLabels, balances, accounts }

  if (dates.length === 0) return null

  let description: number | null = null
  for (const pattern of DESCRIPTION_HEADINGS) {
    const match = find(h => pattern.test(h))
    if (match.length > 0) {
      description = match[0]
      break
    }
  }

  if (debits.length === 1 && credits.length === 1) {
    return { dates, description, amount: null, debit: debits[0], credit: credits[0], ...others }
  }
  const amount = amounts.length === 1 ? amounts[0] : exactAmount.length === 1 ? exactAmount[0] : null
  if (amount === null || debits.length > 0 || credits.length > 0) return null
  return { dates, description, amount, debit: null, credit: null, ...others }
}

const LOOKS_LIKE_MONEY = /\.\d|^[-−+($]|-$/

/**
 * Find the one column that explains another as its running balance, row by row,
 * oldest or newest first. Null unless exactly one column does. Needs three rows:
 * with fewer, two columns can fit by chance.
 */
function amountProvenByBalance(columns: number[], cents: (row: number, column: number) => number, rowCount: number) {
  if (rowCount < 3) return null
  const later = Array.from({ length: rowCount - 1 }, (_, i) => i + 1)
  const proven = columns.flatMap(amount =>
    columns.filter(b => b !== amount && (
      later.every(i => cents(i, b) === cents(i - 1, b) + cents(i, amount)) ||
      later.every(i => cents(i - 1, b) === cents(i, b) + cents(i - 1, amount))
    )).map(balance => ({ amount, balance })),
  )
  return proven.length === 1 ? proven[0] : null
}

/**
 * Column guess for files with no heading row. Returns null unless the cells
 * themselves settle which column is the amount and which way the money went.
 */
function guessColumns(rows: string[][]): CsvColumns | null {
  const dataRows = rows.filter(r => r.some(isDate) && !r.some(c => labelKind(c) === 'balance'))
  const date = dataRows[0]?.findIndex(isDate) ?? -1
  if (date === -1) return null

  const width = Math.max(...dataRows.map(r => r.length))
  const cells = (i: number) => dataRows.map(r => (r[i] ?? '').trim())
  const numeric: number[] = []
  for (let i = 0; i < width; i++) {
    if (i === date) continue
    const filled = cells(i).filter(Boolean)
    if (filled.length > 0 && filled.every(c => parseMoney(c) !== null)) numeric.push(i)
    // Money in some rows and words in others: the columns do not line up.
    else if (filled.some(c => LOOKS_LIKE_MONEY.test(c) && parseMoney(c) !== null)) return null
  }

  const full = numeric.filter(i => cells(i).every(Boolean))
  const cents = (row: number, column: number) => Math.round((parseMoney(cells(column)[row]) ?? 0) * 100)
  const proven = amountProvenByBalance(full, cents, dataRows.length)
  let amount = proven?.amount

  if (amount === undefined) {
    // Without that proof, only one column may hold money. A column of whole
    // unsigned numbers that is blank in some rows is a check number.
    const money = numeric.filter(i => cells(i).some(c => LOOKS_LIKE_MONEY.test(c)))
    const others = numeric.filter(i => !money.includes(i))
    if (money.length !== 1 || others.length > 1 || others.some(i => full.includes(i))) return null
    amount = money[0]
  }

  const text = dataRows[0].findIndex((c, i) => i !== date && !numeric.includes(i) && /[a-z]/i.test(c))
  return {
    dates: [date],
    description: text >= 0 ? text : null,
    amount,
    debit: null,
    credit: null,
    labels: [],
    notLabels: [],
    balances: proven ? [proven.balance] : [],
    accounts: [],
  }
}

/**
 * Put a row back in line with its heading when a comma in the description was
 * not quoted. Returns null when the extra comma may be inside the amount.
 */
function alignRow(row: string[], width: number, description: number | null): string[] | null {
  const extra = row.length - width
  if (extra <= 0 || row.slice(width).every(c => !c.trim())) return row
  if (description === null) return null
  const parts = row.slice(description, description + extra + 1)
  if (/^[-−($£€\s]*\d{1,3}$/.test(parts[parts.length - 1])) return null
  return [...row.slice(0, description), parts.join(','), ...row.slice(description + extra + 1)]
}

/** Signed amount for one row: null = no amount in this row, 'unreadable' = could not be read. */
function readAmount(row: string[], columns: CsvColumns): number | null | 'unreadable' {
  const cell = (i: number | null) => (i === null ? '' : (row[i] ?? '').trim())

  if (columns.debit !== null && columns.credit !== null) {
    const debitText = cell(columns.debit)
    const creditText = cell(columns.credit)
    if (!debitText && !creditText) return null
    const debit = debitText ? parseMoney(debitText) : 0
    const credit = creditText ? parseMoney(creditText) : 0
    if (debit === null || credit === null || (debit !== 0 && credit !== 0)) return 'unreadable'
    return debit !== 0 ? -Math.abs(debit) : credit
  }

  const text = cell(columns.amount)
  if (!text) return null
  const amount = parseMoney(text)
  if (amount === null) return 'unreadable'
  return amount
}

// ─── WHICH WAY THE MONEY WENT ─────────────────────────────────────────────

/** One row under a heading. Rows that only state a balance have no transaction. */
interface SectionRow {
  fields: string[]
  transaction: CsvParsedTransaction | null
}

type Direction = 'debit' | 'credit'

function readLabel(cell: string): Direction | 'other' | null {
  const text = cell.trim()
  if (!text) return null
  if (text === '+') return 'credit'
  if (/^[-−–]$/.test(text)) return 'debit'
  const word = normalizeHeading(text.replace(/\./g, ''))
  if (/^(d|dr|db|dbit|debits?|withdrawals?|money out|paid out)$/.test(word)) return 'debit'
  if (/^(c|cr|crdt|credits?|deposits?|money in|paid in)$/.test(word)) return 'credit'
  return 'other'
}

/**
 * The label of each row: null when it has none or it is not clear.
 * A label column is known by its values, whatever its heading: every filled cell
 * says debit or credit, and both occur. Under a heading that announces labels,
 * one of the two is enough.
 */
function readLabels(rows: SectionRow[], columns: CsvColumns, signed: boolean) {
  const taken = [
    ...columns.dates, ...columns.notLabels, ...columns.balances, ...columns.accounts,
    columns.amount, columns.debit, columns.credit,
  ]
  const width = Math.max(...rows.map(r => r.fields.length))
  const complete: Array<Array<Direction | null>> = []
  const partial: Array<Array<Direction | null>> = []

  for (let i = 0; i < width; i++) {
    if (taken.includes(i)) continue
    const cells = rows.map(r => (r.fields[i] ?? '').trim())
    // A dash on its own is a filler, unless the same column also has plus signs.
    const values = cells.map(c => (/^[-−–]$/.test(c) && !cells.includes('+') ? null : readLabel(c)))
    const has = (v: Direction | 'other' | null) => values.includes(v)
    if (!has('debit') && !has('credit') && !has('other')) continue

    const announced = columns.labels.includes(i)
    const clear = !has('other') && (announced || (has('debit') && has('credit')))
    const column = values.map(v => (v === 'other' ? null : v))
    if (clear && !has(null)) complete.push(column)
    else if (clear) partial.push(column)
    // Labels mixed with other words. They matter when nothing else gives the direction.
    else if (i === columns.description) {
      if (announced && (has('debit') || has('credit'))) partial.push(column)
    } else if (announced) partial.push(column)
    else if (!signed && (has('debit') || has('credit'))) partial.push(column.map(() => null))
  }

  const used = complete.length > 0 ? complete : partial
  return {
    found: used.length > 0,
    of: rows.map((_, row): Direction | null => {
      const said = new Set(used.map(column => column[row]).filter(v => v !== null))
      return said.size === 1 ? [...said][0] : null
    }),
  }
}

interface BalanceMatch {
  /** Rows whose amount the balance confirms. */
  confirmed: SectionRow[]
  compared: number
  breaks: number
  /** Breaks where the balance moved by exactly the amount, but the other way. */
  opposite: number
}

/** Walk through rows in the order given, comparing each known balance with the one before. */
function followBalance(rows: SectionRow[], balanceOf: (r: SectionRow) => number | null): BalanceMatch {
  const cents = (n: number) => Math.round(n * 100)
  const sum = (rs: SectionRow[]) => rs.reduce((total, r) => total + cents(r.transaction?.amount ?? 0), 0)
  const match: BalanceMatch = { confirmed: [], compared: 0, breaks: 0, opposite: 0 }
  let previous: number | null = null
  let waiting: SectionRow[] = []

  for (const row of rows) {
    waiting.push(row)
    const balance = balanceOf(row)
    if (balance === null) continue
    if (previous !== null) {
      const change = cents(balance) - previous
      match.compared++
      // Rows without a balance are usually part of the next one, but pending rows are not.
      if (change === sum(waiting)) match.confirmed.push(...waiting)
      else if (change === sum([row])) match.confirmed.push(row)
      else {
        match.breaks++
        if (change === -sum(waiting) || change === -sum([row])) match.opposite++
      }
    }
    previous = cents(balance)
    waiting = []
  }
  return match
}

/**
 * Compare the amounts with the running balance, oldest or newest first. They
 * disagree when a balance moved the other way, or when more than one in ten does
 * not follow. A single gap is accepted: exports can leave rows out.
 */
function checkBalance(rows: SectionRow[], columns: CsvColumns): { agrees: boolean; explained: Set<SectionRow> } {
  const explained = new Set<SectionRow>()
  const groups = new Map<string, SectionRow[]>()
  for (const row of rows) {
    const key = columns.accounts.map(i => (row.fields[i] ?? '').trim()).join('|')
    const group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  }

  for (const group of groups.values()) {
    const newestFirst = [...group].reverse()
    // An opening balance may stand on top of a list that is newest first.
    const orders = [group, newestFirst, newestFirst.filter(r => r.transaction)]
    const matches: BalanceMatch[] = []
    for (const column of columns.balances) {
      const balanceOf = (r: SectionRow) => parseMoney(r.fields[column] ?? '')
      const known = group.filter(r => r.transaction).map(balanceOf).filter(b => b !== null)
      // The same balance on every row is the balance of the day, not a running one.
      if (known.length === 0 || (known.length > 1 && new Set(known).size === 1)) continue
      matches.push(orders.map(o => followBalance(o, balanceOf)).reduce((best, m) => (m.breaks < best.breaks ? m : best)))
    }
    const good = matches.find(m => m.opposite === 0 && m.breaks * 10 <= m.compared)
    if (matches.length > 0 && !good) return { agrees: false, explained }
    good?.confirmed.forEach(r => explained.add(r))
  }
  return { agrees: true, explained }
}

/**
 * Give the amounts under one heading their sign, and check the result against the
 * running balance. Returns the reason when that is not certain.
 *  - A plus, minus, brackets, DR or CR decides. A label must not say the opposite.
 *  - An amount without a sign is money in when others have a minus. When others only
 *    have a plus, or nothing has a sign, its label decides.
 *  - Without signs and labels, the running balance has to confirm every amount.
 */
function settleSection(rows: SectionRow[], columns: CsvColumns): string | null {
  const paid = rows.filter(r => r.transaction !== null && r.transaction.amount !== 0)
  if (paid.length === 0) return null
  const unclear = (n: number) => `Could not tell whether ${rowCount(n)} are debit or credit, so no totals are shown.`
  const unconfirmed: SectionRow[] = []

  if (columns.amount === null) {
    // One column may write every debit with a minus. A minus on only some debits, or on
    // a credit, is a correction or a mistake, so the running balance has to confirm it.
    const money = (r: SectionRow, i: number | null) => parseMoney(r.fields[i ?? -1] ?? '') ?? 0
    const mixed = paid.some(r => money(r, columns.debit) > 0)
    unconfirmed.push(...paid.filter(r => (mixed && money(r, columns.debit) < 0) || money(r, columns.credit) < 0))
  } else {
    const isPlus = (r: SectionRow) => /^[$£€\s]*\+|cr\s*$/i.test((r.fields[columns.amount ?? -1] ?? '').trim())
    const minus = paid.some(r => r.transaction!.amount < 0)
    const plus = paid.some(isPlus)
    const labels = readLabels(paid, columns, minus || plus)
    let doubts = 0
    paid.forEach((row, i) => {
      const transaction = row.transaction!
      const label = labels.of[i]
      if (transaction.amount < 0) {
        if (label === 'credit') doubts++
      } else if (isPlus(row) || (minus && !plus)) {
        if (label === 'debit') doubts++
      } else if (label !== null) {
        if (label === 'debit') transaction.amount = -transaction.amount
      } else if (labels.found || plus) doubts++
      else unconfirmed.push(row)
    })
    if (doubts > 0) return unclear(doubts)
  }

  const { agrees, explained } = checkBalance(rows, columns)
  if (!agrees) return 'The amounts do not match the running balance in this file, so no totals are shown.'
  if (unconfirmed.some(r => !explained.has(r))) {
    return columns.amount === null
      ? 'Some debits or credits have a minus sign and others do not, so no totals are shown.'
      : 'The amounts have no plus or minus sign, and nothing else says which are debit or credit, so no totals are shown.'
  }
  return null
}

// ─── ROWS THAT ARE NOT TRANSACTIONS ───────────────────────────────────────

const BAL = '(balance|bal)'
const BALANCE_WHEN = '(opening|beginning|starting|start|previous|prior|closing|ending|current|available)'
const BALANCE_OF = '(ledger|account|acct|book|statement|daily|collected|cash)'
const BALANCE_DATE = '( (as of|as at|on|at|for))?( (\\d{1,4}|jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec|[a-z]+(uary|ch|il|ust|ember|ober)))*'
const CARRIED = '((brought |carried )?(forward|forwarded|fwd)|(brought|carried) down|[bc] ?(f|fwd|d))'
const BALANCE_LABEL = new RegExp(
  `^((${BALANCE_WHEN}|${BALANCE_OF}) )+${BAL}${BALANCE_DATE}$` +
  `|^${BAL}( (${BALANCE_WHEN}|${BALANCE_OF}))+${BALANCE_DATE}$` +
  `|^${BAL} ${CARRIED}${BALANCE_DATE}$` +
  `|^((brought|carried) (forward|fwd|down)|[bc] (f|fwd))${BALANCE_DATE}$`,
)
const NAMES_A_BALANCE = new RegExp(`\\b${BAL}\\b`)
const BALANCE_HINT = new RegExp(`\\b(${BALANCE_WHEN}|end|last|period|forward|forwarded|fwd|brought|carried)\\b`)
const MAYBE_BALANCE = new RegExp(`^(new )?${BAL}${BALANCE_DATE}$|^[bc]f$|^totals?$|^totals? .*\\b(debits?|credits?|withdrawals?|deposits?|payments?|fees)\\b`)
const PAYS_A_BALANCE = /\b(payment|pymt|pmt|paid|transfer|xfer|purchase|refund|interest|fee)\b/
const TOTAL_LABEL = /^(sub |grand )?totals? (debits?|credits?|withdrawals?|deposits?|payments?|fees?|amount)$/

/**
 * 'balance': the row states a balance or a total, so it must not be counted.
 * 'unclear': it might ("New balance" is also a shop). Null: an ordinary row.
 */
function labelKind(text: string): 'balance' | 'unclear' | null {
  const label = normalizeHeading(text)
  if (BALANCE_LABEL.test(label) || TOTAL_LABEL.test(label)) return 'balance'
  if (MAYBE_BALANCE.test(label)) return 'unclear'
  return NAMES_A_BALANCE.test(label) && BALANCE_HINT.test(label) && !PAYS_A_BALANCE.test(label) ? 'unclear' : null
}

/** Words only, in at least three cells, naming a date or repeating the heading above. */
function looksLikeHeading(row: string[], heading: string[] | null): boolean {
  const filled = row.filter(c => c.trim())
  if (filled.length < 3 || filled.some(c => isDate(c) || parseMoney(c) !== null)) return false
  const words = filled.map(normalizeHeading)
  const known = (heading ?? []).map(normalizeHeading).filter(Boolean)
  return words.some(w => /\bdate$/.test(w)) || words.filter(w => known.includes(w)).length >= 2
}

function rowCount(n: number): string {
  return `${n} row${n === 1 ? '' : 's'}`
}

function refuse(problem: string): CsvStatementSummary {
  return { ...emptyCsvSummary(), problem }
}

/**
 * Parse bank/credit-card CSV text into transactions.
 * Columns come from the heading row, never from their position.
 * Never fabricates rows: if the money columns are not clear, returns `problem`
 * and no transactions or totals.
 */
export function parseCSVText(text: string): CsvStatementSummary {
  const records = readRecords(text.replace(/^\uFEFF/, ''))
  if (!records) {
    return refuse('The quotation marks in this file do not pair up, so rows could be lost. No totals are shown.')
  }
  if (records.length === 0) return emptyCsvSummary()

  const rows = records.map(r => r.fields)
  const headingIdx = rows.findIndex(row => readHeading(row) !== null)
  let heading: string[] | null = null
  let columns: CsvColumns | null
  let firstRow = headingIdx + 1

  if (headingIdx >= 0) {
    heading = rows[headingIdx]
    columns = readHeading(heading)
    const above = rows.slice(0, headingIdx).filter(row =>
      row.some(isDate) &&
      row.some(c => parseMoney(c) !== null) &&
      row.some(c => /[a-z]/i.test(c) && !isDate(c) && parseMoney(c) === null) &&
      !row.some(c => labelKind(c) === 'balance'),
    )
    if (above.length > 0) {
      return refuse(`${rowCount(above.length)} with a date and money came before the heading, so no totals are shown.`)
    }
  } else {
    // A row of words directly above the first dated row is a heading we do not know.
    firstRow = rows.findIndex(row => row.some(isDate))
    const above = firstRow > 0 ? rows[firstRow - 1].filter(c => c.trim()) : []
    const unknownHeading = above.length >= 2 && above.every(c => parseMoney(c) === null)
    columns = firstRow >= 0 && !unknownHeading ? guessColumns(rows.slice(firstRow)) : null
    if (!columns) {
      const seen = unknownHeading ? ` Columns found: ${above.map(c => c.trim()).join(', ')}.` : ''
      return refuse(
        `Could not tell which column holds the date and the money, so no totals are shown.${seen}`,
      )
    }
  }
  if (!columns) return emptyCsvSummary()

  const transactions: CsvParsedTransaction[] = []
  let section: SectionRow[] = []
  let unreadable = 0
  let undated = 0
  let maybeBalance = 0
  let unsettled: string | null = null

  for (let i = firstRow; i < rows.length; i++) {
    if (looksLikeHeading(rows[i], heading) || (readHeading(rows[i]) && !rows[i].some(isDate))) {
      const next = readHeading(rows[i])
      if (!next) {
        return refuse(
          `A second heading could not be understood, so no totals are shown. Columns found: ${rows[i].map(c => c.trim()).filter(Boolean).join(', ')}.`,
        )
      }
      unsettled ??= settleSection(section, columns)
      section = []
      heading = rows[i]
      columns = next
      continue
    }

    const fields = alignRow(rows[i], heading ? heading.length : rows[i].length, columns.description)
    if (!fields) {
      unreadable++
      continue
    }

    const amount = readAmount(fields, columns)
    const dateIdx = columns.dates.find(d => isDate(fields[d] ?? ''))
    const labels = columns.description === null || dateIdx === undefined ? fields : [fields[columns.description] ?? '']
    if (labels.some(c => labelKind(c) === 'balance')) {
      section.push({ fields, transaction: null })
      continue
    }
    if (dateIdx === undefined) {
      const isTotal = /^(sub ?|grand )?totals?\b/.test(normalizeHeading(fields.find(c => c.trim()) ?? ''))
      if (typeof amount === 'number' && amount !== 0 && !isTotal) undated++
      continue
    }
    if (amount === null) {
      // A blank amount is normal. A row that stops before the amount is not.
      if (heading && fields.length < heading.length && fields.length > 1) unreadable++
      continue
    }
    if (amount === 'unreadable') {
      unreadable++
      continue
    }
    if (amount !== 0 && labels.some(c => labelKind(c) === 'unclear')) maybeBalance++

    const description = columns.description === null
      ? ''
      : (fields[columns.description] ?? '').trim().replace(/\s*[\r\n]+\s*/g, ' ')
    const transaction: CsvParsedTransaction = {
      date: fields[dateIdx].trim(),
      description,
      amount,
      category: categorizeVendorLite(description),
      raw: records[i].raw,
    }
    transactions.push(transaction)
    section.push({ fields, transaction })
  }
  unsettled ??= settleSection(section, columns)

  if (unreadable > 0) {
    return refuse(`Could not read the amount in ${rowCount(unreadable)}, so no totals are shown.`)
  }
  if (undated > 0) {
    return refuse(`Could not read the date in ${rowCount(undated)}, so no totals are shown.`)
  }
  if (maybeBalance > 0) {
    return refuse(`Could not tell whether ${rowCount(maybeBalance)} state a balance or a payment, so no totals are shown.`)
  }
  if (unsettled) return refuse(unsettled)

  const totalDebits = transactions
    .filter(t => t.amount < 0)
    .reduce((s, t) => s + Math.abs(t.amount), 0)
  const totalCredits = transactions
    .filter(t => t.amount > 0)
    .reduce((s, t) => s + t.amount, 0)
  const dates = transactions.map(t => t.date).filter(Boolean)

  return {
    statementType: 'bank',
    transactions,
    startDate: dates[0] ?? null,
    endDate: dates[dates.length - 1] ?? null,
    openingBalance: null,
    closingBalance: null,
    totalDebits: round2(totalDebits),
    totalCredits: round2(totalCredits),
    pageCount: 0,
    bankName: null,
  }
}

export function isCsvFilename(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.endsWith('.csv') || lower.endsWith('.qbo') || lower.endsWith('.txt')
}
