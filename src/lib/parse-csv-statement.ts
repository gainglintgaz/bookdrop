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
  /** Set when the numbers must not be used as they are. No transactions or totals are returned. */
  problem?: string
  /** Set with `problem` when a person can settle it: what was read, and what to confirm. */
  review?: CsvReview
  /** Lists in this file whose direction can be switched, because no words settle it. */
  lists?: CsvList[]
}

/** A row that a person has to look at before the totals are used. */
export interface CsvReviewRow {
  /** Row in the file, counted like a spreadsheet does. */
  row: number
  date: string
  description: string
  amount: number | null
  why: string
}

/** Transactions that belong together: under one heading, and from one account. */
export interface CsvList {
  name: string
  /** Which transactions, by their place in `transactions`. */
  rows: number[]
  /** What shows the direction: plus and minus, nothing at all, or words that the balance contradicts. */
  shownBy: 'signs' | 'nothing' | 'words'
  /** Only the rows of this account in which no word says it. */
  partly: boolean
  /** A person has to confirm the direction first. If not, the running balance or the words in other rows fit. */
  asked: boolean
  /** Plus was counted as money out. */
  switched: boolean
}

export interface CsvReview {
  /** Some list may be the other way round, as on many card exports. */
  direction: boolean
  rows: CsvReviewRow[]
  /** What the file says if plus means money in and every row is right. An assumption until confirmed. */
  reading: CsvStatementSummary
}

/** `reversed`: plus is money out. */
export type AmountAnswer = 'as_written' | 'reversed'

/** The numbers to use once a person confirmed them. Lists that were not asked about stay as they are. */
export function confirmReading({ reading }: CsvReview, answer: AmountAnswer): CsvStatementSummary {
  if (answer === 'as_written') return reading
  return switchLists(reading, list => list.asked)
}

/** Can one answer settle everything? If not, the bookkeeper has to look, not the client. */
export function isOneQuestion({ rows, reading }: CsvReview): boolean {
  return rows.length === 0 && (reading.lists ?? []).filter(l => l.asked).length === 1
}

type WithLists = Pick<CsvStatementSummary, 'totalDebits' | 'totalCredits' | 'lists'> & { transactions: Array<{ amount: number }> }

/** Turn money in and money out round for one list. */
export function switchList<T extends WithLists>(statement: T, index: number): T {
  return switchLists(statement, (_, i) => i === index)
}

function switchLists<T extends WithLists>(statement: T, which: (list: CsvList, i: number) => boolean): T {
  const lists = statement.lists ?? []
  const own = new Set(lists.filter(which).flatMap(l => l.rows))
  if (own.size === 0) return statement
  const transactions = statement.transactions.map((t, i) => (own.has(i) && t.amount !== 0 ? { ...t, amount: -t.amount } : t))
  return {
    ...statement,
    transactions,
    ...totalsOf(transactions),
    lists: lists.map((l, i) => (which(l, i) ? { ...l, switched: !l.switched } : l)),
  }
}

function totalsOf(transactions: Array<{ amount: number }>) {
  return {
    totalDebits: round2(transactions.reduce((s, t) => s + Math.max(-t.amount, 0), 0)),
    totalCredits: round2(transactions.reduce((s, t) => s + Math.max(t.amount, 0), 0)),
  }
}

/** How each list was read, for every place that shows its numbers. */
export function readingNotes({ lists = [] }: { lists?: CsvList[] }): string[] {
  return lists.map(l => (lists.length > 1 || l.partly ? `${l.name}${l.partly ? ', rows without debit or credit' : ''}: ` : '') + (l.shownBy === 'words'
    ? `Debit and credit were counted ${l.switched ? 'the other way round' : 'as written'}, but the balance moves the other way than expected for a bank account.`
    : `Amounts without a minus were counted as money ${l.switched ? 'out' : 'in'}${l.shownBy === 'signs' ? `, amounts with a minus as money ${l.switched ? 'in' : 'out'}` : ''}.`))
}

/** Shown where totals are shown. */
export const TOTALS_NOTE =
  'Compare these totals with the statement. Amounts from PDFs without a plus or minus sign, and totals saved earlier, have not been checked.'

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
  /** Row in the file, counted like a spreadsheet does. */
  row: number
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
  let row = 0

  const endRecord = (end: number) => {
    fields.push(current)
    row++
    if (fields.some(f => f.trim())) records.push({ fields, raw: text.slice(start, end), row })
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
  /** Columns with free text, such as a description, payee or memo. */
  texts: number[]
  amount: number | null
  debit: number | null
  credit: number | null
  /** An amount column next to separate debit and credit columns. It must say the same. */
  repeated: number | null
  /** Other columns whose heading says that they may be the amount. */
  rivals: number[]
  /** Columns whose heading says they may hold "Debit" or "Credit" next to the amount. */
  labels: number[]
  /** Columns headed "Sign", where a dash is a minus and not a blank. */
  signs: number[]
  /** Columns that never say which way the money went: kind of card or account, cleared marks. */
  notLabels: number[]
  /** Running balance columns. */
  balances: number[]
  /** Account columns: a file with several accounts has several running balances. */
  accounts: number[]
  /** No heading says which column is the amount, so a person has to check it. */
  unsure: boolean
}

const DEBIT_HEADING = /\b(debits?|dr|withdrawals?|money out|paid out)\b/
const CREDIT_HEADING = /\b(credits?|cr|deposits?|money in|paid in)\b/
const NOT_MONEY_HEADING = /\b(balance|bal|limit|card|number|no|score|available)\b/
/** An amount next to the main one: a fee, a tax, or the amount before it was exchanged. */
const SIDE_AMOUNT_HEADING = /\b(foreign|original|transaction currency|exchange|fx|tax|vat|fees?)\b/
/** The amount in the currency of the account itself. Not "local": on cards that is often the shop's currency. */
const OWN_AMOUNT_HEADING = /\b(account|acct|billing|billed|posted|settled|settlement)\b/
/** Not the account that the file is about, but the one on the other side. */
const OTHER_ACCOUNT_HEADING = /\b(counter ?party|payee|beneficiary|recipient|destination|to|other)\b/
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

/**
 * Read one money cell. Brackets, a minus on either side and DR mean money out.
 * Null when it is not clear: "-100 CR" says both, and "1.500" may be 1,500.
 */
function parseMoney(cell: string): number | null {
  let text = cell.trim().replace(/[−–—]/g, '-').replace(/[$£€\s]/g, '').toUpperCase()
  let negative = false
  const bracketed = text.match(/^\((.+)\)$/)
  if (bracketed) {
    negative = true
    text = bracketed[1]
  }
  const suffix = text.match(/(DR|CR)$/)?.[1]
  text = text.replace(/(DR|CR)$/, '')
  if (/^-|-$/.test(text)) negative = true
  if ((suffix === 'CR' && negative) || (suffix === 'DR' && text.startsWith('+'))) return null
  if (suffix === 'DR') negative = true
  text = text.replace(/^[-+]|-$/g, '')

  if (!/^(\d{1,3}(,\d{3})+|\d+)?(\.\d{1,2}0*)?$/.test(text) || text === '' || /^\d{1,3}\.\d{3}$/.test(text)) return null
  const value = parseFloat(text.replace(/,/g, ''))
  return negative && value !== 0 ? -value : value
}

const DASH = /^[-−–—]$/

/** The text of a money cell. A dash on its own, also as "$ -", means empty. */
function moneyText(row: string[], column: number | null): string {
  const text = column === null ? '' : (row[column] ?? '').trim()
  return DASH.test(text.replace(/[$£€\s]/g, '')) ? '' : text
}

/** Match a heading row to columns. Returns null unless both date and money are clear. */
function readHeading(row: string[]): CsvColumns | null {
  const headings = row.map(normalizeHeading)
  const find = (test: (h: string) => boolean): number[] =>
    headings.flatMap((h, i) => (h && test(h) ? [i] : []))

  const dates = find(h => /\bdate\b/.test(h) || h === 'posted')
  const debits = find(h => DEBIT_HEADING.test(h) && !CREDIT_HEADING.test(h) && !NOT_MONEY_HEADING.test(h))
  const credits = find(h => CREDIT_HEADING.test(h) && !DEBIT_HEADING.test(h) && !NOT_MONEY_HEADING.test(h))
  const anyAmounts = find(h => (/\b(amount|amt)\b/.test(h) || h === 'value') && !NOT_MONEY_HEADING.test(h))
    .filter(i => !debits.includes(i) && !credits.includes(i))
  const mainAmounts = anyAmounts.filter(i => !SIDE_AMOUNT_HEADING.test(headings[i]))
  const ownAmounts = mainAmounts.filter(i => OWN_AMOUNT_HEADING.test(headings[i]))
  // The best heading comes first. The others may be the amount too, so rows in which they differ are asked about.
  // Next to the account's own amount, the transaction amount is the one in the other currency.
  const [amount = null, ...rivals] = mainAmounts.length === 0
    ? [...anyAmounts].sort((a, b) => Number(/\b(fees?|tax|vat)\b/.test(headings[a])) - Number(/\b(fees?|tax|vat)\b/.test(headings[b])))
    : ownAmounts.length > 0 ? [...ownAmounts, ...mainAmounts.filter(i => !ownAmounts.includes(i) && !/\btransaction\b/.test(headings[i]))]
      : [...mainAmounts].sort((a, b) => Number(headings[b] === 'amount') - Number(headings[a] === 'amount'))
  const notLabels = find(h => /\b(card|account|acct|cleared|clr|reconciled)\b/.test(h))
  const labels = find(
    h => /\b(type|indicator|sign)$/.test(h) || h === 'details' || h === 'transaction' ||
      /^(d ?c|c ?d|d ?r ?c ?r|c ?r ?d ?r|d ?b ?c ?r)$/.test(h) || (DEBIT_HEADING.test(h) && CREDIT_HEADING.test(h)),
  ).filter(i => !notLabels.includes(i))
  const balances = find(h => /\b(balance|bal)\b/.test(h) && !/\b(limit|type|date)\b/.test(h))
  const signs = labels.filter(i => /\bsign$/.test(headings[i]))
  const texts = find(h => DESCRIPTION_HEADINGS.some(p => p.test(h)))
  const notAccounts = [...dates, ...debits, ...credits, ...anyAmounts, ...balances, ...texts]
  const accounts = find(h => /\b(account|acct)\b/.test(h) && !/\b(currency|ccy|limit|fees?|balance|bal)\b/.test(h) && !OTHER_ACCOUNT_HEADING.test(h))
    .filter(i => !notAccounts.includes(i))
  const others = { labels, signs, notLabels, balances, accounts, texts, unsure: false }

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
    const repeated = mainAmounts.length > 0 && (rivals.length === 0 || headings[amount!] === 'amount') ? amount : null
    return { dates, description, amount: null, debit: debits[0], credit: credits[0], repeated, rivals: [], ...others }
  }
  if (amount === null || debits.length > 0 || credits.length > 0) return null
  return { dates, description, amount, debit: null, credit: null, repeated: null, rivals, ...others }
}

const LOOKS_LIKE_MONEY = /\.\d|^[-−+($]|-$/

/**
 * Find the one column that explains another as its running balance, row by row,
 * oldest or newest first. Null unless exactly one column does. Needs three rows:
 * with fewer, two columns can fit by chance.
 */
function amountProvenByBalance(cents: Map<number, number[]>, rowCount: number) {
  if (rowCount < 3) return null
  const later = Array.from({ length: rowCount - 1 }, (_, i) => i + 1)
  const proven = [...cents].flatMap(([amount, a]) =>
    [...cents].filter(([column, b]) => column !== amount && (
      later.every(i => b[i] === b[i - 1] + a[i]) ||
      later.every(i => b[i - 1] === b[i] + a[i - 1])
    )).map(([balance]) => ({ amount, balance })),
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

  const width = dataRows.reduce((w, r) => Math.max(w, r.length), 0)
  // Read once: every check below looks at whole columns
  const table = Array.from({ length: width }, (_, i) => dataRows.map(r => moneyText(r, i)))
  const cells = (i: number) => table[i]
  const numeric: number[] = []
  for (let i = 0; i < width; i++) {
    if (i === date) continue
    const filled = cells(i).filter(Boolean)
    if (filled.length > 0 && filled.every(c => parseMoney(c) !== null)) numeric.push(i)
    // Money in some rows and words in others: the columns do not line up.
    else if (filled.some(c => LOOKS_LIKE_MONEY.test(c) && parseMoney(c) !== null)) return null
  }

  const full = numeric.filter(i => cells(i).every(Boolean))
  const cents = new Map(full.map(i => [i, cells(i).map(c => toCents(parseMoney(c) ?? 0))]))
  const proven = amountProvenByBalance(cents, dataRows.length)
  let amount = proven?.amount
  let unsure = false
  let balances = proven ? [proven.balance] : []

  if (amount === undefined) {
    // Without that proof, only one column may hold money. A column of whole
    // unsigned numbers that is blank in some rows is a check number.
    const money = numeric.filter(i => cells(i).some(c => LOOKS_LIKE_MONEY.test(c)))
    const others = numeric.filter(i => !money.includes(i))
    unsure = money.length !== 1 || others.length > 1 || others.some(i => full.includes(i))
    // If a column with gaps comes first, it may be the first of two, for debit and credit.
    amount = unsure ? [...money, ...full].find(i => full.includes(i) && !money.some(m => m < i)) : money[0]
    if (amount === undefined) return null
    // Another column with money may be the balance. Rows that do not follow it are then listed.
    balances = money.filter(i => i !== amount)
  }

  const text = dataRows[0].findIndex((c, i) => i !== date && !numeric.includes(i) && /[a-z]/i.test(c))
  return {
    dates: [date],
    description: text >= 0 ? text : null,
    texts: text >= 0 ? [text] : [],
    amount,
    debit: null,
    credit: null,
    repeated: null,
    rivals: [],
    labels: [],
    signs: [],
    notLabels: [],
    balances,
    accounts: [],
    unsure,
  }
}

/** Could this cell and the next be one number, cut at its thousands comma? "-1" and "200.00". */
function splitNumberAt(row: string[], i: number): boolean {
  return /^[-−–+($£€\s]*[1-9]\d{0,2}$/.test((row[i] ?? '').trim()) &&
    /^\d{3}(\.\d{1,2})?\)?\s*(-|cr|dr)?$/i.test((row[i + 1] ?? '').trim())
}

/**
 * Put a row with more cells than its heading back in line. The extra comma is at the end,
 * in a description without quotes, or in a number. If it may be in a number, or if the
 * description would hold a number, a person has to look at the row. Null: nothing fits.
 */
function alignRow(row: string[], width: number, columns: CsvColumns): { fields: string[]; check?: string } | null {
  const readable = (fields: string[]) => readAmount(fields, columns) !== 'unreadable'
  if (row.length <= width || (row.slice(width).every(c => !c.trim()) && readable(row))) return { fields: row }

  for (const i of row.keys()) {
    if (!splitNumberAt(row, i)) continue
    const whole = alignRow([...row.slice(0, i), `${row[i].trim()},${row[i + 1].trim()}`, ...row.slice(i + 2)], width, columns)
    if (whole && readable(whole.fields)) return { ...whole, check: 'may have been cut at a thousands comma, which was put back' }
  }

  const fields = joinDescription(row, width, columns, readable)
  if (!fields) return null
  const text = fields[columns.description!].split(',').slice(1)
  return { fields, check: text.some(p => parseMoney(p) !== null) ? 'has a number in its description, or an amount in the wrong column' : undefined }
}

/** The row if the extra comma is in the description. Null when its amounts do not fit then. */
function joinDescription(row: string[], width: number, columns: CsvColumns, fits: (fields: string[]) => boolean): string[] | null {
  if (columns.description === null) return null
  const start = columns.description
  // Blank cells at the end are not part of the description
  const filled = row.length - [...row].reverse().findIndex(c => c.trim())
  for (let extra = Math.max(filled - width, 1); extra <= row.length - width; extra++) {
    const fields = [...row.slice(0, start), row.slice(start, start + extra + 1).join(','), ...row.slice(start + extra + 1)]
    if (fits(fields)) return fields
  }
  return null
}

/** Signed amount for one row: null = no amount in this row, 'unreadable' = could not be read. */
function readAmount(row: string[], columns: CsvColumns): number | null | 'unreadable' {
  if (columns.debit !== null && columns.credit !== null) {
    const debitText = moneyText(row, columns.debit)
    const creditText = moneyText(row, columns.credit)
    if (!debitText && !creditText) return null
    const debit = debitText ? parseMoney(debitText) : 0
    const credit = creditText ? parseMoney(creditText) : 0
    if (debit === null || credit === null || (debit !== 0 && credit !== 0)) return 'unreadable'
    return debit !== 0 ? -Math.abs(debit) : credit
  }

  const text = moneyText(row, columns.amount)
  if (!text) return null
  const amount = parseMoney(text)
  if (amount === null) return 'unreadable'
  return amount
}

// ─── WHICH WAY THE MONEY WENT ─────────────────────────────────────────────

/** One row under a heading. Rows that state a balance or have no amount have no transaction. */
interface SectionRow {
  row: number
  /** The cells in line with the heading. */
  fields: string[]
  /** The row has more cells than the heading, all of them blank. */
  tooLong: boolean
  /** It has more cells than most rows, and would say something else with a comma in its description. */
  ambiguous: boolean
  /** The row says itself that it states a balance or a total. */
  statesBalance: boolean
  transaction: CsvParsedTransaction | null
  /** Why a person has to look at this row. */
  check?: string
}

type Direction = 'debit' | 'credit'

function readLabel(cell: string): Direction | 'other' | null {
  const text = cell.trim()
  if (!text) return null
  if (text === '+') return 'credit'
  if (DASH.test(text)) return 'debit'
  const word = normalizeHeading(text.replace(/\./g, ''))
  if (/^(d|dr|db|dbit|debits?|withdrawals?|money out|paid out)$/.test(word)) return 'debit'
  if (/^(c|cr|crdt|credits?|deposits?|money in|paid in)$/.test(word)) return 'credit'
  return 'other'
}

interface RowLabel {
  label: Direction | null
  /** Everything said about this row, also by columns that are no clear label. */
  hint: Direction | null
  conflict: boolean
  /** Said with a word. A plus or minus in its own column is no more than one on the amount. */
  word: boolean
}

/**
 * What the columns next to the amount say about each row.
 *
 * A label column is known by its values, whatever its heading: every filled cell
 * says debit or credit, and both occur. Under a heading that announces labels,
 * one of the two is enough, and other words may stand between them.
 *
 * Every such column counts, also when it is blank in places. If two of them say the
 * opposite for one row, or a word like "Credit" elsewhere does, that row is a conflict.
 */
function readLabels(rows: SectionRow[], columns: CsvColumns) {
  const taken = [
    ...columns.dates, ...columns.notLabels, ...columns.balances, ...columns.accounts,
    columns.amount, columns.debit, columns.credit,
  ]
  const width = rows.reduce((w, r) => Math.max(w, r.fields.length), 0)
  const labels: Array<Array<Direction | null>> = []
  const hints: Array<Array<Direction | null>> = []
  const wordy: boolean[][] = []

  for (let i = 0; i < width; i++) {
    if (taken.includes(i)) continue
    const cells = rows.map(r => (r.fields[i] ?? '').trim())
    // A dash on its own is a filler, unless the column is for signs or also has plus signs.
    const filler = !columns.signs.includes(i) && !cells.includes('+')
    const values = cells.map(c => (DASH.test(c) && filler ? null : readLabel(c)))
    const has = (v: Direction | 'other') => values.includes(v)
    const announced = columns.labels.includes(i)
    const directions = values.map(v => (v === 'other' ? null : v))
    if (!has('debit') && !has('credit')) continue
    if (i === columns.description && !announced) continue
    if (announced || (has('debit') && has('credit') && !has('other'))) {
      labels.push(directions)
      wordy.push(directions.map((v, row) => v !== null && normalizeHeading(cells[row]) !== ''))
    }
    // A letter among other codes says nothing. A whole word may.
    else hints.push(directions.map((v, row) => (normalizeHeading(cells[row]).length > 1 ? v : null)))
  }

  return new Map(rows.map((r, row): [SectionRow, RowLabel] => {
    const said = new Set(labels.map(column => column[row]).filter(v => v !== null))
    const hinted = new Set([...said, ...hints.map(column => column[row]).filter(v => v !== null)])
    return [r, {
      label: said.size === 1 ? [...said][0] : null,
      hint: hinted.size === 1 ? [...hinted][0] : null,
      conflict: hinted.size > 1,
      word: wordy.some(column => column[row]),
    }]
  }))
}

interface BalanceMatch {
  /** Rows whose amount the balance confirms. */
  confirmed: SectionRow[]
  /** Rows whose balance leads to a confirmed one. */
  anchors: SectionRow[]
  /** Rows where the balance moved by something else. */
  broken: SectionRow[]
  /** Rows with money that is not in any balance, such as pending ones. */
  outside: SectionRow[]
  compared: number
  breaks: number
}

const toCents = (n: number) => Math.round(n * 100)
const hasMoney = (r: SectionRow) => r.transaction !== null && r.transaction.amount !== 0

/** Walk through rows in the order given, comparing each known balance with the one before. */
function followBalance(rows: SectionRow[], balanceOf: (r: SectionRow) => number | null): BalanceMatch {
  const sum = (rs: SectionRow[]) => rs.reduce((total, r) => total + toCents(r.transaction?.amount ?? 0), 0)
  const match: BalanceMatch = { confirmed: [], anchors: [], broken: [], outside: [], compared: 0, breaks: 0 }
  const addTo = (list: SectionRow[], more: SectionRow[]) => more.forEach(r => list.push(r))
  let previous: { row: SectionRow; cents: number } | null = null
  let waiting: SectionRow[] = []

  rows.forEach((row, i) => {
    waiting.push(row)
    const balance = balanceOf(row)
    if (balance === null) return
    // Some banks write the balance at the end of the day on every row of that day.
    const next = rows[i + 1]
    if (next && hasMoney(next) && balanceOf(next) === balance && next.transaction?.date === row.transaction?.date) return
    if (previous !== null) {
      const change = toCents(balance) - previous.cents
      match.compared++
      // Rows without a balance are usually part of the next one, but pending rows are not.
      if (change === sum(waiting) || change === sum([row])) {
        match.anchors.push(previous.row)
        const own = change === sum(waiting) ? waiting : [row]
        addTo(match.confirmed, own)
        if (own !== waiting) addTo(match.outside, waiting.slice(0, -1).filter(hasMoney))
      } else {
        match.breaks++
        addTo(match.broken, waiting)
      }
    }
    previous = { row, cents: toCents(balance) }
    waiting = []
  })
  if (match.compared > 0) addTo(match.outside, waiting.filter(hasMoney))
  return match
}

/** Do the dates show that rows go from old to new, or from new to old? Null when they do not. */
function dateOrder(rows: SectionRow[]): 'up' | 'down' | null {
  const dates = rows.flatMap(r => (r.transaction ? [r.transaction.date] : []))
  const directions = (['month first', 'day first'] as const).map(style => {
    const keys = dates.map(d => dateKey(d, style))
    if (keys.some(k => k === null)) return 'none'
    const steps = keys.slice(1).map((k, i) => Math.sign(k! - keys[i]!))
    if (steps.includes(1) && !steps.includes(-1)) return 'up'
    return steps.includes(-1) && !steps.includes(1) ? 'down' : 'none'
  })
  // A style in which some date does not exist cannot be the right one
  const known = directions.filter((_, i) => dates.every(d => dateKey(d, i === 0 ? 'month first' : 'day first') !== null))
  return known.length > 0 && known[0] !== 'none' && known.every(d => d === known[0]) ? known[0] : null
}

/**
 * Compare the amounts of one account with its running balance, in the order of the
 * dates, or in both orders when the dates do not show it. A balance may also be what is
 * owed: then it moves the other way, and confirms the numbers but not the direction.
 * Rows that do not follow are listed for a person to look at, whatever their number:
 * exports leave rows out, or sort the rows of one day differently.
 */
function checkBalance(rows: SectionRow[], columns: CsvColumns, isCard: boolean) {
  const result = {
    /** It shows that plus is money in. */
    directed: false,
    /** It moves the other way than the amounts, like the balance of a card or loan. */
    opposite: false,
    /** The balance confirms the amount of these. */
    explained: new Set<SectionRow>(),
    /** It also moves the same way as these. */
    sameWay: new Set<SectionRow>(),
    /** The balance of these leads to a confirmed one, so it is a real balance. */
    anchored: new Set<SectionRow>(),
    unexplained: new Map<SectionRow, string>(),
  }
  const newestFirst = [...rows].reverse()
  // An opening balance may stand on top of a list that is newest first.
  const reversed = [newestFirst, newestFirst.filter(r => !r.statesBalance)]
  const order = dateOrder(rows)
  const orders = order === 'up' ? [rows] : order === 'down' ? reversed : [rows, ...reversed]
  const tried: Array<BalanceMatch & { column: number; sign: number }> = []
  for (const column of columns.balances) {
    const text = (r: SectionRow) => (r.fields[column] ?? '').trim()
    const balances = new Map(rows.map(r => [r, parseMoney(text(r))]))
    for (const [r, balance] of balances) {
      if (balance === null && /\d/.test(text(r))) result.unexplained.set(r, 'has a balance that could not be read')
    }
    const known = rows.filter(r => r.transaction).map(r => balances.get(r) ?? null).filter(b => b !== null)
    if (known.length === 0) continue
    // The same balance on every row is the balance of the day, not a running one.
    // Together with an opening or closing balance it still shows how much moved.
    if (known.length > 1 && new Set(known).size === 1) {
      const stated = rows.filter(r => r.statesBalance && (balances.get(r) ?? null) !== null)
      const moved = rows.reduce((total, r) => total + toCents(r.transaction?.amount ?? 0), 0)
      const change = (r: SectionRow) => toCents(known[0]) - toCents(balances.get(r)!)
      if (stated.length > 0 && !stated.some(r => Math.abs(change(r)) === Math.abs(moved))) {
        result.unexplained.set(stated[0], 'does not fit the amounts and the balance in the other rows')
      }
      continue
    }
    for (const sign of [1, -1]) {
      const balanceOf = (r: SectionRow) => {
        const balance = balances.get(r) ?? null
        return balance === null ? null : balance * sign
      }
      tried.push(...orders.map(o => ({ ...followBalance(o, balanceOf), column, sign })).filter(t => t.compared > 0))
    }
  }
  if (tried.length === 0) return result
  const best = tried.reduce((a, b) => (b.breaks < a.breaks || (b.breaks === a.breaks && b.outside.length < a.outside.length) ? b : a))
  best.broken.forEach(r => result.unexplained.set(r, 'does not fit the running balance'))
  best.outside.forEach(r => result.unexplained.set(r, 'is not part of the running balance'))
  // More than one in ten: then it is no proof for the others either
  if (best.breaks * 10 > best.compared || !best.confirmed.some(hasMoney)) return result
  best.confirmed.forEach(r => result.explained.add(r))
  if (best.sign === 1) best.confirmed.forEach(r => result.sameWay.add(r))
  best.anchors.forEach(r => result.anchored.add(r))
  // Equal amounts can fit one way in file order, and the other way newest first.
  const either = tried.some(t => t.column === best.column && t.sign !== best.sign && t.breaks === 0)
  result.directed = best.sign === 1 && !either && !isCard
  result.opposite = best.sign === -1 && !either && !isCard
  return result
}

/** What came out of one account: a reason to refuse the file, or what a person has to confirm. */
interface Settled {
  refused: string | null
  lists: Array<Omit<CsvList, 'rows' | 'switched'> & { transactions: CsvParsedTransaction[] }>
  rows: CsvReviewRow[]
}

/** The rows of each account. Rows that name none belong to the only one there is. */
function splitAccounts(rows: SectionRow[], columns: CsvColumns): Array<{ account: string; rows: SectionRow[] }> {
  const accounts = new Map<string, SectionRow[]>()
  for (const row of rows) {
    const key = columns.accounts.map(i => (row.fields[i] ?? '').trim()).filter(Boolean).join(' ')
    const own = accounts.get(key)
    if (own) own.push(row)
    else accounts.set(key, [row])
  }
  const named = [...accounts.keys()].filter(Boolean)
  return named.length === 1 ? [{ account: named[0], rows }] : [...accounts].map(([account, rows]) => ({ account, rows }))
}

/**
 * Settle the rows under one heading, account by account. Only what belongs to a whole
 * column is read from all rows: which column holds labels, whether it uses plus and
 * minus, and whether its numbers have cents.
 */
function settleSection(rows: SectionRow[], columns: CsvColumns, cardFile: boolean): Settled[] {
  const paid = rows.filter(hasMoney)
  const labels = readLabels(paid, columns)
  const suspicious = new Set(cutRows(rows, columns))
  const usesMinus = paid.some(r => r.transaction!.amount < 0)
  const usesPlus = paid.some(r => hasPlus(r.fields[columns.amount ?? -1] ?? ''))
  return splitAccounts(rows, columns).map(({ account, rows }) =>
    settleAccount(account, rows, columns, { cardFile, labels, suspicious, usesMinus, usesPlus }))
}

/**
 * Give the amounts of one account their sign, and check the result against its
 * running balance.
 *  - A plus, minus, brackets, DR or CR decides, also in a column of its own. A label
 *    must not say the opposite.
 *  - An amount without a sign is money in when others have a minus. When others only
 *    have a plus, or nothing has a sign, its label decides.
 *  - Rows without words are an assumption: card exports often write purchases without
 *    a minus. They are put in a list that can be switched. If neither the running
 *    balance nor the words in other rows fit, or it is a card, a person is asked first.
 * Words that contradict each other are refused. Other rows that do not fit are never
 * dropped: a person has to look at them.
 */
function settleAccount(account: string, rows: SectionRow[], columns: CsvColumns, whole: {
  cardFile: boolean; labels: Map<SectionRow, RowLabel>; suspicious: Set<SectionRow>; usesMinus: boolean; usesPlus: boolean
}): Settled {
  const refuse = (refused: string): Settled => ({ refused, lists: [], rows: [] })
  const paid = rows.filter(hasMoney)
  const isCard = whole.cardFile || paid.some(r => r.fields.some((c, i) =>
    !columns.texts.includes(i) && (columns.notLabels.includes(i) ? namesCard(c) : namesCard(c, CARD_LABEL))))
  const checks = new Map(rows.filter(r => r.check).map(r => [r, r.check!]))
  const labelOf = (r: SectionRow) => whole.labels.get(r)!
  /** Rows in which no word says which way the money went. */
  let open: SectionRow[] = []
  let shownBy: CsvList['shownBy'] = 'words'
  /** A row says with a word and with a sign which way it went, so the signs of the others mean the same. */
  let proven = false

  if (columns.amount === null) {
    // One column may write every debit with a minus. A minus on only some debits, or on
    // a credit, is a correction or a mistake.
    const money = (r: SectionRow, i: number | null) => parseMoney(r.fields[i ?? -1] ?? '') ?? 0
    const mixed = paid.some(r => money(r, columns.debit) > 0)
    paid.filter(r => (mixed && money(r, columns.debit) < 0) || money(r, columns.credit) < 0)
      .forEach(r => checks.set(r, 'has a minus in its debit or credit column'))
    const against = paid.filter(r => {
      const { hint, conflict } = labelOf(r)
      return conflict || (hint !== null && (hint === 'debit') !== (r.transaction!.amount < 0))
    })
    if (against.length > 0) return refuse(conflicting(against.length))
    const differs = differentAmount(rows, columns)
    if (differs) return refuse(`The amount in row ${differs.row} is not the same as its debit or credit, so no totals are shown.`)
  } else {
    const amountText = (r: SectionRow) => (r.fields[columns.amount!] ?? '').trim()
    const anyLabel = paid.some(r => labelOf(r).label !== null)
    // Without labels, the other accounts show whether this column uses plus and minus
    const minus = paid.some(r => r.transaction!.amount < 0) || (!anyLabel && whole.usesMinus)
    const plus = paid.some(r => hasPlus(amountText(r))) || (!anyLabel && whole.usesPlus)
    let against = 0
    for (const row of paid) {
      const transaction = row.transaction!
      const { label, hint, conflict } = labelOf(row)
      const signed = transaction.amount < 0 || hasPlus(amountText(row)) || (minus && !plus)
      if (conflict) against++
      else if (signed) {
        if (hint !== null && (hint === 'debit') !== (transaction.amount < 0)) {
          if (label !== null) against++
          else checks.set(row, `says "${hint}" in another column`)
        }
      } else if (label !== null) {
        if (label === 'debit') transaction.amount = -transaction.amount
      } else if (anyLabel || plus) checks.set(row, 'does not say whether it is debit or credit, and was counted as money in')
    }
    if (against > 0) return refuse(conflicting(against))
    open = paid.filter(r => !labelOf(r).word && !/(dr|cr)$/i.test(amountText(r)))
    for (const r of paid) {
      const rival = columns.rivals.map(i => moneyText(r.fields, i)).find(t => t && parseMoney(t) !== parseMoney(amountText(r)))
      if (rival) checks.set(r, `has another amount, ${rival}, in a second amount column`)
    }
    proven = !isCard && paid.some(r => labelOf(r).word && (hasPlus(amountText(r)) || parseMoney(amountText(r))! < 0))
    if (open.length > 0) shownBy = minus || plus || open.some(r => labelOf(r).label !== null) ? 'signs' : 'nothing'
  }

  const balance = checkBalance(rows, columns, isCard)
  const toCheck = balance.unexplained
  const words = open.length < paid.length
  if (shownBy === 'nothing' && !words && balance.directed) {
    open.forEach(r => checks.set(r, 'has no plus or minus, and was counted as money in'))
  }
  // The balance can settle what a row alone leaves open
  for (const [r, why] of checks) if (r.check || !balance.sameWay.has(r)) toCheck.set(r, why)
  for (const r of rows) {
    if (!balance.explained.has(r) && !balance.anchored.has(r)) {
      if (r.ambiguous) toCheck.set(r, 'has more cells than the other rows, so its amount may be in the wrong column')
      if (whole.suspicious.has(r)) toCheck.set(r, 'may have lost part of its amount at the thousands comma')
    }
    if (!r.transaction && !r.statesBalance && !balance.explained.has(r) && !toCheck.has(r)) toCheck.set(r, 'has no amount')
  }
  if (columns.unsure && paid.length > 0) {
    toCheck.set(paid[0], `and all others: no heading says which column is the amount, so column ${columns.amount! + 1} was used`)
  }

  const name = account ? `Account ${account}` : `Rows ${rows[0].row} to ${rows[rows.length - 1].row}`
  const transactions = (of: SectionRow[]) => of.map(r => r.transaction!)
  return {
    refused: null,
    lists: words && balance.opposite ? [{ name, shownBy: 'words', asked: true, partly: false, transactions: transactions(paid) }]
      : open.length > 0 ? [{ name, shownBy, asked: !balance.directed && !proven, partly: words, transactions: transactions(open) }] : [],
    rows: [...toCheck].map(([r, why]) => ({
      row: r.row,
      date: columns.dates.map(d => (r.fields[d] ?? '').trim()).find(isDate) ?? '',
      description: columns.description === null ? '' : (r.fields[columns.description] ?? '').trim(),
      amount: r.transaction?.amount ?? null,
      why,
    })),
  }
}

const hasPlus = (text: string) => /^[$£€\s]*\+|cr\s*$/i.test(text)

/** The first row where an amount column says something else than the debit and credit columns next to it. */
function differentAmount(rows: SectionRow[], { repeated }: CsvColumns): SectionRow | undefined {
  if (repeated === null) return undefined
  const text = (r: SectionRow) => moneyText(r.fields, repeated)
  const minus = rows.some(r => (parseMoney(text(r)) ?? 0) < 0)
  return rows.find(r => {
    if (r.statesBalance || !text(r)) return false
    const shown = parseMoney(text(r))
    const amount = r.transaction?.amount ?? 0
    if (shown === null || Math.abs(shown) !== Math.abs(amount)) return true
    return shown !== 0 && (minus || hasPlus(text(r))) && (shown < 0) !== (amount < 0)
  })
}

function conflicting(n: number): string {
  return `The file says both debit and credit about ${rowCount(n)}, so no totals are shown.`
}

/**
 * Rows whose amount may have lost its thousands comma to the next column. Not when this
 * column has whole amounts, or when every row has the same extra cell.
 */
function cutRows(rows: SectionRow[], columns: CsvColumns): SectionRow[] {
  const everyRowTooLong = rows.every(r => r.tooLong)
  const suspicious = [columns.amount, columns.debit, columns.credit].filter(i => i !== null).filter(i => {
    const others = rows.filter(r => hasMoney(r) && !splitNumberAt(r.fields, i)).map(r => (r.fields[i] ?? '').trim()).filter(Boolean)
    return others.length === 0 || others.some(c => c.includes('.'))
  })
  return rows.filter(r => hasMoney(r) && (r.tooLong && !everyRowTooLong
    ? r.fields.some((_, i) => splitNumberAt(r.fields, i))
    : suspicious.some(i => splitNumberAt(r.fields, i))))
}

// ─── DATES ────────────────────────────────────────────────────────────────

type DateStyle = 'month first' | 'day first'

/** A number that sorts like the date. Null when there is no such date in this style. */
function dateKey(date: string, style: DateStyle): number | null {
  const iso = date.match(/^(\d{4})-(\d{2})-(\d{2})/)
  const parts = iso ?? date.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/)
  if (!parts) return null
  const [, a, b, c] = parts.map(Number)
  const [year, month, day] = iso ? [a, b, c] : [parts[3] ? (c < 100 ? 2000 + c : c) : 0, ...(style === 'month first' ? [a, b] : [b, a])]
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? year * 10000 + month * 100 + day : null
}

/**
 * The first and last date. Null when the file does not show whether 05/11 is May or
 * November, or when dates without a year run over New Year. Dates that must have the
 * day first are turned round, because the rest of the site reads the month first.
 */
function settleDates(transactions: CsvParsedTransaction[]): { startDate: string | null; endDate: string | null } {
  const none = { startDate: null, endDate: null }
  const possible = (['month first', 'day first'] as const).filter(style => transactions.every(t => dateKey(t.date, style) !== null))
  if (transactions.length === 0 || possible.length === 0) return none
  if (possible.length === 1 && possible[0] === 'day first') {
    for (const t of transactions) t.date = t.date.replace(/^(\d{1,2})\/(\d{1,2})/, '$2/$1')
  }

  const ends = possible.map(style => {
    const shown: DateStyle = possible.length === 1 ? 'month first' : style
    const sorted = transactions.map(t => ({ date: t.date, key: dateKey(t.date, shown)! })).sort((a, b) => a.key - b.key)
    return { first: sorted[0], last: sorted[sorted.length - 1] }
  })
  const months = transactions.map(t => Math.floor(dateKey(t.date, 'month first')! / 100))
  if (months.includes(1) && months.includes(12)) return none // no year, December and January
  // Both readings must mean the same day: ISO dates, or a date like 05/05
  if (ends.some(e => e.first.key !== ends[0].first.key || e.last.key !== ends[0].last.key)) return none
  return { startDate: ends[0].first.date, endDate: ends[0].last.date }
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

const CARD_LABEL = /\b(credit card|card statement|visa|master ?card|amex|american express)\b/i
const CARD = new RegExp(`${CARD_LABEL.source}|\\bcard(s|member|holder)?\\b|\\b(line of credit|credit line|loan)\\b`, 'i')
/** A card or loan, where the balance is often what is owed. A debit card belongs to a bank account. */
const namesCard = (cell: string, words = CARD) => words.test(cell.replace(/\b((visa|master ?card) )?debit( cards?)?\b/gi, ''))

/** Descriptions that card statements use for a payment to the card. */
const PAID_TO_CARD = /\b(payment|pymt|pmt)\b.*\bthank you\b|^(autopay|automatic payment)\b/i

/**
 * Parse bank/credit-card CSV text into transactions.
 * Columns come from the heading row, never from their position.
 * Never fabricates rows and never guesses in silence. The result is one of three:
 *  - transactions and totals, when the file itself shows what is what
 *  - `problem` and `review`: a person can confirm the reading, see confirmReading
 *  - `problem` alone: not usable
 */
export function parseCSVText(text: string, { card = false } = {}): CsvStatementSummary {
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
    const unknownHeading = above.length >= 2 && above.every(c => parseMoney(c) === null) &&
      records[firstRow].row - records[firstRow - 1].row === 1
    columns = firstRow >= 0 ? guessColumns(rows.slice(firstRow)) : null
    // With a heading we do not know, only one column may be the amount, and a person has to check it.
    if (columns && unknownHeading) columns = columns.unsure ? null : { ...columns, unsure: true }
    if (!columns) {
      const seen = unknownHeading ? ` Columns found: ${above.map(c => c.trim()).join(', ')}.` : ''
      return refuse(
        `Could not tell which column holds the date and the money, so no totals are shown.${seen}`,
      )
    }
  }
  if (!columns) return emptyCsvSummary()

  // The lines above the list, its headings, and the rows that are no transaction
  const top = headingIdx >= 0 ? headingIdx + 1 : firstRow
  let isCard = card || rows.slice(0, top).some(row => row.some(c => namesCard(c)))

  const transactions: CsvParsedTransaction[] = []
  const sections: Array<{ rows: SectionRow[]; columns: CsvColumns }> = [{ rows: [], columns }]
  let unreadable = 0
  const lengths = new Map<number, number>()
  for (const row of rows.slice(firstRow)) lengths.set(row.length, (lengths.get(row.length) ?? 0) + 1)
  const usual = [...lengths].reduce((a, b) => (b[1] > a[1] || (b[1] === a[1] && b[0] < a[0]) ? b : a), [0, 0])[0]
  const hasAmount = (fields: string[]) => typeof readAmount(fields, columns!) === 'number' && readAmount(fields, columns!) !== 0

  for (let i = firstRow; i < rows.length; i++) {
    if (looksLikeHeading(rows[i], heading) || (readHeading(rows[i]) && !rows[i].some(isDate))) {
      const next = readHeading(rows[i])
      if (!next) {
        return refuse(
          `A second heading could not be understood, so no totals are shown. Columns found: ${rows[i].map(c => c.trim()).filter(Boolean).join(', ')}.`,
        )
      }
      heading = rows[i]
      columns = next
      sections.push({ rows: [], columns })
      isCard ||= heading.some(c => namesCard(c))
      continue
    }

    const aligned = alignRow(rows[i], heading ? heading.length : rows[i].length, columns)
    if (!aligned) {
      unreadable++
      continue
    }

    const { fields } = aligned
    const amount = readAmount(fields, columns)
    const add = (transaction: CsvParsedTransaction | null, { statesBalance = false, check }: { statesBalance?: boolean; check?: string } = {}) => {
      sections[sections.length - 1].rows.push({
        row: records[i].row, fields, tooLong: heading !== null && rows[i].length > heading.length,
        ambiguous: heading !== null && fields === rows[i] && rows[i].length > Math.max(heading.length, usual) &&
          joinDescription(rows[i], heading.length, columns!, hasAmount) !== null,
        statesBalance, transaction, check: check ?? aligned.check,
      })
    }
    const dateIdx = columns.dates.find(d => isDate(fields[d] ?? ''))
    const labels = columns.description === null || dateIdx === undefined ? fields : [fields[columns.description] ?? '']
    if (labels.some(c => labelKind(c) === 'balance')) {
      isCard ||= rows[i].some(c => namesCard(c))
      add(null, { statesBalance: true })
      continue
    }
    if (dateIdx === undefined) {
      isCard ||= rows[i].some(c => namesCard(c))
      const isTotal = /^(sub ?|grand )?totals?\b/.test(normalizeHeading(fields.find(c => c.trim()) ?? ''))
      if (typeof amount === 'number' && amount !== 0 && !isTotal) add(null, { check: `has an amount (${amount.toFixed(2)}) but no date, so it is not counted` })
      continue
    }
    if (amount === null) {
      isCard ||= rows[i].some(c => namesCard(c))
      add(null)
      continue
    }
    if (amount === 'unreadable') {
      unreadable++
      continue
    }
    const maybeBalance = amount !== 0 && labels.some(c => labelKind(c) === 'unclear')
    isCard ||= rows[i].some(c => PAID_TO_CARD.test(c.trim()))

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
    add(transaction, { check: maybeBalance ? 'may state a balance, and was counted as a payment' : undefined })
  }

  if (unreadable > 0) {
    return refuse(`Could not read the amount in ${rowCount(unreadable)}, so no totals are shown.`)
  }
  const settled = sections.flatMap(s => settleSection(s.rows, s.columns, isCard))
  const refused = settled.find(s => s.refused !== null)?.refused
  if (refused) return refuse(refused)

  const place = new Map(transactions.map((t, i) => [t, i]))
  const lists: CsvList[] = settled.flatMap(s => s.lists).map(({ transactions: own, ...list }) =>
    ({ ...list, rows: own.map(t => place.get(t)!), switched: false }))
  const reading: CsvStatementSummary = {
    ...emptyCsvSummary(),
    transactions,
    ...settleDates(transactions),
    ...totalsOf(transactions),
    ...(lists.length > 0 && { lists }),
  }

  const direction = lists.some(l => l.asked)
  const toCheck = settled.flatMap(s => s.rows).sort((a, b) => a.row - b.row)
  if (!direction && toCheck.length === 0) return reading
  return { ...refuse(reviewProblem(lists, toCheck)), review: { direction, rows: toCheck, reading } }
}

/** Why the direction has to be confirmed. */
export const WHY_ASKED: Record<CsvList['shownBy'], string> = {
  signs: 'Only plus and minus signs say what is money in and money out, and some exports use them the other way round.',
  nothing: 'Nothing in this file says which amounts are money in and which are money out.',
  words: 'The balance in this file moves the other way than the debits and credits. That is normal for a card or loan, but not for a bank account.',
}

/** One text for places that cannot ask, such as the server. */
function reviewProblem(lists: CsvList[], toCheck: CsvReviewRow[]): string {
  const shown = toCheck.slice(0, 5).map(r =>
    `row ${r.row} (${[r.date, r.description, r.amount?.toFixed(2)].filter(Boolean).join(' ')}) ${r.why}`)
  const more = toCheck.length > shown.length ? `; and ${toCheck.length - shown.length} more` : ''
  return [
    ...(['signs', 'nothing', 'words'] as const).map(by => lists.some(l => l.asked && l.shownBy === by) && WHY_ASKED[by]),
    toCheck.length > 0 && `${rowCount(toCheck.length)} must be checked: ${shown.join('; ')}${more}.`,
    'No totals are shown until a person confirms this.',
  ].filter(Boolean).join(' ')
}

export function isCsvFilename(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.endsWith('.csv') || lower.endsWith('.qbo') || lower.endsWith('.txt')
}
