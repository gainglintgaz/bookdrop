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
  /** Columns whose cells may say "Debit" or "Credit" next to an unsigned amount. */
  directions: number[]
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
  const directions = find(
    h => (/\b(type|indicator)$/.test(h) && h !== 'account type') || h === 'details' || h === 'transaction' ||
      /^(d c|c d)\b/.test(h) || (DEBIT_HEADING.test(h) && CREDIT_HEADING.test(h)),
  )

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
    return { dates, description, amount: null, debit: debits[0], credit: credits[0], directions: [] }
  }
  const amount = amounts.length === 1 ? amounts[0] : exactAmount.length === 1 ? exactAmount[0] : null
  if (amount === null || debits.length > 0 || credits.length > 0) return null
  return { dates, description, amount, debit: null, credit: null, directions }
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
  const proven = columns.filter(a =>
    columns.some(b => b !== a && (
      later.every(i => cents(i, b) === cents(i - 1, b) + cents(i, a)) ||
      later.every(i => cents(i - 1, b) === cents(i, b) + cents(i - 1, a))
    )),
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
  let amount = amountProvenByBalance(full, cents, dataRows.length)

  if (amount === null) {
    // Without that proof, only one column may hold money. A column of whole
    // unsigned numbers that is blank in some rows is a check number.
    const money = numeric.filter(i => cells(i).some(c => LOOKS_LIKE_MONEY.test(c)))
    const others = numeric.filter(i => !money.includes(i))
    if (money.length !== 1 || others.length > 1 || others.some(i => full.includes(i))) return null
    // And something must show which way the money went.
    if (!cells(money[0]).some(c => c.startsWith('+') || (parseMoney(c) ?? 0) < 0)) return null
    amount = money[0]
  }

  const text = dataRows[0].findIndex((c, i) => i !== date && !numeric.includes(i) && /[a-z]/i.test(c))
  return {
    dates: [date],
    description: text >= 0 ? text : null,
    amount,
    debit: null,
    credit: null,
    directions: [],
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

/** What the debit or credit label of a row says. Null when it does not say, or says both. */
function readDirection(row: string[], columns: CsvColumns): 'debit' | 'credit' | null {
  const labels = columns.directions.map(i => normalizeHeading(row[i] ?? ''))
  const debit = labels.some(l => /^(d|dr|db|debits?|withdrawals?|money out|paid out)$/.test(l))
  const credit = labels.some(l => /^(c|cr|credits?|deposits?|money in|paid in)$/.test(l))
  return debit === credit ? null : debit ? 'debit' : 'credit'
}

/**
 * Give amounts under one heading their sign. Returns how many rows stay unclear.
 * Minus signs decide, and a debit or credit label must agree with them. When no
 * amount has a minus sign, the label decides and every row needs one.
 */
function applyDirections(rows: PendingRow[], columns: CsvColumns): number {
  if (columns.directions.length === 0) return 0
  const nonZero = rows.filter(r => r.transaction.amount !== 0)
  if (nonZero.some(r => r.transaction.amount < 0)) {
    return nonZero.filter(r => r.direction && (r.direction === 'debit') !== (r.transaction.amount < 0)).length
  }
  // A "Transaction" or "Details" column that only describes the row is not a label.
  const onlyDescribes = columns.directions.every(i => i === columns.description)
  if (onlyDescribes && nonZero.every(r => r.direction === null)) return 0
  for (const r of nonZero) if (r.direction === 'debit') r.transaction.amount = -r.transaction.amount
  return nonZero.filter(r => r.direction === null).length
}

interface PendingRow {
  transaction: CsvParsedTransaction
  direction: 'debit' | 'credit' | null
}

// ─── ROWS THAT ARE NOT TRANSACTIONS ───────────────────────────────────────

const BALANCE_WORD = '(opening|closing|beginning|ending|starting|previous|prior|current|available|ledger|statement)'
const BALANCE_DATE = '( (as of|as at|on|at|for))?( (\\d{1,4}|jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec|[a-z]+(uary|ch|il|ust|ember|ober)))*'
const BALANCE_LABEL = new RegExp(
  `^((${BALANCE_WORD} )+balance|balance( (brought|carried))? forward|balance (b f|c f|b fwd|c fwd))${BALANCE_DATE}$`,
)
const MAYBE_BALANCE = new RegExp(`^(${BALANCE_WORD} )+balance\\b|^(new )?balance${BALANCE_DATE}$|^total$`)
const PAYS_A_BALANCE = /\b(payment|pymt|pmt|paid|transfer|xfer|purchase|refund|adjustment|fee)\b/
const TOTAL_LABEL = /^(sub |grand )?totals? (debits?|credits?|withdrawals?|deposits?|payments?|fees?|amount)$/

/**
 * 'balance': the row states a balance or a total, so it must not be counted.
 * 'unclear': it might ("New balance" is also a shop). Null: an ordinary row.
 */
function labelKind(text: string): 'balance' | 'unclear' | null {
  const label = normalizeHeading(text)
  if (BALANCE_LABEL.test(label) || TOTAL_LABEL.test(label)) return 'balance'
  return MAYBE_BALANCE.test(label) && !PAYS_A_BALANCE.test(label) ? 'unclear' : null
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
  let section: PendingRow[] = []
  let unreadable = 0
  let undated = 0
  let maybeBalance = 0
  let unclearDirection = 0

  for (let i = firstRow; i < rows.length; i++) {
    if (looksLikeHeading(rows[i], heading) || (readHeading(rows[i]) && !rows[i].some(isDate))) {
      const next = readHeading(rows[i])
      if (!next) {
        return refuse(
          `A second heading could not be understood, so no totals are shown. Columns found: ${rows[i].map(c => c.trim()).filter(Boolean).join(', ')}.`,
        )
      }
      unclearDirection += applyDirections(section, columns)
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
    if (labels.some(c => labelKind(c) === 'balance')) continue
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
    section.push({ transaction, direction: readDirection(fields, columns) })
  }
  unclearDirection += applyDirections(section, columns)

  if (unreadable > 0) {
    return refuse(`Could not read the amount in ${rowCount(unreadable)}, so no totals are shown.`)
  }
  if (undated > 0) {
    return refuse(`Could not read the date in ${rowCount(undated)}, so no totals are shown.`)
  }
  if (maybeBalance > 0) {
    return refuse(`Could not tell whether ${rowCount(maybeBalance)} state a balance or a payment, so no totals are shown.`)
  }
  if (unclearDirection > 0) {
    return refuse(`Could not tell whether ${rowCount(unclearDirection)} are debit or credit, so no totals are shown.`)
  }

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
