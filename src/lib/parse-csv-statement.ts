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

function parseCSVLine(line: string): string[] {
  const fields: string[] = []
  let current = ''
  let inQuotes = false

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"'
        i++
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  fields.push(current)
  return fields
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
  /** Column whose cells say "Debit" or "Credit" next to an unsigned amount. */
  direction: number | null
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
  const direction = find(
    h => /\btype$/.test(h) || h === 'details' || h === 'transaction' ||
      (DEBIT_HEADING.test(h) && CREDIT_HEADING.test(h)),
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
    return { dates, description, amount: null, debit: debits[0], credit: credits[0], direction: null }
  }
  const amount = amounts.length === 1 ? amounts[0] : exactAmount.length === 1 ? exactAmount[0] : null
  if (amount === null || debits.length > 0 || credits.length > 0) return null
  return { dates, description, amount, debit: null, credit: null, direction: direction[0] ?? null }
}

/**
 * Column guess for files with no heading row: the first column that holds money
 * in every filled cell. Returns null when the cells do not settle it.
 */
function guessColumns(rows: string[][]): CsvColumns | null {
  const dataRows = rows.filter(r => r.some(isDate))
  const date = dataRows[0]?.findIndex(isDate) ?? -1
  if (date === -1) return null

  const width = Math.max(...dataRows.map(r => r.length))
  const cells = (i: number) => dataRows.map(r => (r[i] ?? '').trim())
  const numeric: number[] = []
  for (let i = 0; i < width; i++) {
    const filled = cells(i).filter(Boolean)
    if (i !== date && filled.length > 0 && filled.every(c => parseMoney(c) !== null)) numeric.push(i)
  }
  // Whole unsigned numbers may be check or reference numbers, not money.
  const looksLikeMoney = numeric.filter(i => cells(i).some(c => /\.\d|^[-−($]|-$/.test(c)))
  const candidates = looksLikeMoney.length > 0 ? looksLikeMoney : numeric
  if (candidates.length === 0 || (looksLikeMoney.length === 0 && numeric.length > 1)) return null

  // Two money columns that are never filled together are debit and credit,
  // and without a heading there is no telling which is which.
  const [first, second] = candidates
  if (second !== undefined && dataRows.every(r => !(r[first] ?? '').trim() || !(r[second] ?? '').trim())) {
    return null
  }
  if (cells(first).some(c => c === '') && second !== undefined) return null

  const text = dataRows[0].findIndex((c, i) => i !== date && !numeric.includes(i) && /[a-z]/i.test(c))
  return {
    dates: [date],
    description: text >= 0 ? text : null,
    amount: first,
    debit: null,
    credit: null,
    direction: null,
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
  const direction = normalizeHeading(cell(columns.direction))
  return /^(debit|dr|withdrawal)$/.test(direction) && amount > 0 ? -amount : amount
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
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim().length > 0)

  if (lines.length < 2) {
    return emptyCsvSummary()
  }

  const rows = lines.map(parseCSVLine)
  const headingIdx = rows.findIndex(row => readHeading(row) !== null)
  let columns: CsvColumns | null
  let firstRow = headingIdx + 1

  if (headingIdx >= 0) {
    columns = readHeading(rows[headingIdx])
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
  let unreadable = 0
  let undated = 0

  for (let i = firstRow; i < rows.length; i++) {
    if (rows[i].length < 2) continue
    const width = headingIdx >= 0 ? rows[headingIdx].length : rows[i].length
    const fields = alignRow(rows[i], width, columns.description)
    if (!fields) {
      unreadable++
      continue
    }

    const amount = readAmount(fields, columns)
    const dateIdx = columns.dates.find(d => isDate(fields[d] ?? ''))
    if (dateIdx === undefined) {
      if (typeof amount === 'number') undated++
      continue
    }
    if (amount === null) continue
    if (amount === 'unreadable') {
      unreadable++
      continue
    }

    const description = columns.description === null ? '' : (fields[columns.description] ?? '').trim()
    transactions.push({
      date: fields[dateIdx].trim(),
      description,
      amount,
      category: categorizeVendorLite(description),
      raw: lines[i],
    })
  }

  if (unreadable > 0) {
    return refuse(
      `Could not read the amount in ${unreadable} row${unreadable === 1 ? '' : 's'}, so no totals are shown.`,
    )
  }
  if (transactions.length === 0 && undated > 0) {
    return refuse('Could not read the dates in this file, so no totals are shown.')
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
