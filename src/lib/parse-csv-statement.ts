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

export interface CsvReview {
  /** Plus and minus are the only evidence, so it may be the other way round, as on many card exports. */
  direction: boolean
  rows: CsvReviewRow[]
  /** What the file says if plus means money in and every row is right. An assumption until confirmed. */
  reading: CsvStatementSummary
  /** The same with plus as money out, but only where nothing else in the file shows the direction. */
  reversed: CsvStatementSummary
}

/** `reversed`: plus is money out. */
export type AmountAnswer = 'as_written' | 'reversed'

/** The numbers to use once a person confirmed them. */
export function confirmReading({ reading, reversed }: CsvReview, answer: AmountAnswer): CsvStatementSummary {
  return answer === 'as_written' ? reading : reversed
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
  amount: number | null
  debit: number | null
  credit: number | null
  /** An amount column next to separate debit and credit columns. It must say the same. */
  repeated: number | null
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

/**
 * Read one money cell. Brackets, a minus on either side and DR mean money out.
 * Null when it is not clear: "-100 CR" says both, and "1.500" may be 1,500.
 */
function parseMoney(cell: string): number | null {
  let text = cell.trim().replace(/[−–]/g, '-').replace(/[$£€\s]/g, '').toUpperCase()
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
  const accounts = find(h => /^(account|acct)( (number|no|name|id|type))?$/.test(h))
  const signs = labels.filter(i => /\bsign$/.test(headings[i]))
  const others = { labels, signs, notLabels, balances, accounts }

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
    const same = amounts.filter(i => !/\b(foreign|original|local|currency|exchange|fx|tax|vat|fee)\b/.test(headings[i]))
    const repeated = same.length === 1 ? same[0] : exactAmount.length === 1 ? exactAmount[0] : null
    return { dates, description, amount: null, debit: debits[0], credit: credits[0], repeated, ...others }
  }
  const amount = amounts.length === 1 ? amounts[0] : exactAmount.length === 1 ? exactAmount[0] : null
  if (amount === null || debits.length > 0 || credits.length > 0) return null
  return { dates, description, amount, debit: null, credit: null, repeated: null, ...others }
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
    repeated: null,
    labels: [],
    signs: [],
    notLabels: [],
    balances: proven ? [proven.balance] : [],
    accounts: [],
  }
}

/** Could this cell and the next be one number, cut at its thousands comma? "-1" and "200.00". */
function splitNumberAt(row: string[], i: number): boolean {
  return /^[-−–+($£€\s]*[1-9]\d{0,2}$/.test((row[i] ?? '').trim()) &&
    /^\d{3}(\.\d{1,2})?\)?\s*(-|cr|dr)?$/i.test((row[i + 1] ?? '').trim())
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
  if (parts.slice(1).some(p => parseMoney(p) !== null) || row.some((_, i) => splitNumberAt(row, i))) return null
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

/** One row under a heading. Rows that state a balance or have no amount have no transaction. */
interface SectionRow {
  row: number
  /** The cells in line with the heading. */
  fields: string[]
  /** The row has more cells than the heading, all of them blank. */
  tooLong: boolean
  /** The row says itself that it states a balance or a total. */
  statesBalance: boolean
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
  const width = Math.max(...rows.map(r => r.fields.length))
  const labels: Array<Array<Direction | null>> = []
  const hints: Array<Array<Direction | null>> = []
  let found = false

  for (let i = 0; i < width; i++) {
    if (taken.includes(i)) continue
    const cells = rows.map(r => (r.fields[i] ?? '').trim())
    // A dash on its own is a filler, unless the column is for signs or also has plus signs.
    const filler = !columns.signs.includes(i) && !cells.includes('+')
    const values = cells.map(c => (/^[-−–]$/.test(c) && filler ? null : readLabel(c)))
    const has = (v: Direction | 'other') => values.includes(v)
    const announced = columns.labels.includes(i)
    const directions = values.map(v => (v === 'other' ? null : v))
    if (!has('debit') && !has('credit')) {
      if (announced && has('other')) found = true
      continue
    }
    if (i === columns.description && !announced) continue
    found = true
    if (announced || (has('debit') && has('credit') && !has('other'))) labels.push(directions)
    // A letter among other codes says nothing. A whole word may.
    else hints.push(directions.map((v, row) => (normalizeHeading(cells[row]).length > 1 ? v : null)))
  }

  return rows.map((_, row) => {
    const said = new Set(labels.map(column => column[row]).filter(v => v !== null))
    const hinted = new Set([...said, ...hints.map(column => column[row]).filter(v => v !== null)])
    return {
      label: said.size === 1 ? [...said][0] : null,
      /** Everything said about this row, also by columns that are no clear label. */
      hint: hinted.size === 1 ? [...hinted][0] : null,
      conflict: hinted.size > 1,
      /** Some column in this file has labels, so a row without one is not clear. */
      expected: found,
    }
  })
}

interface BalanceMatch {
  /** Rows whose amount the balance confirms. */
  confirmed: SectionRow[]
  /** Rows where the balance moved by something else. */
  broken: SectionRow[]
  /** Rows with money that is not in any balance, such as pending ones. */
  outside: SectionRow[]
  compared: number
  breaks: number
  /** Breaks where the balance moved by exactly the amount, but the other way. */
  opposite: number
}

const toCents = (n: number) => Math.round(n * 100)
const hasMoney = (r: SectionRow) => r.transaction !== null && r.transaction.amount !== 0

/** Walk through rows in the order given, comparing each known balance with the one before. */
function followBalance(rows: SectionRow[], balanceOf: (r: SectionRow) => number | null): BalanceMatch {
  const sum = (rs: SectionRow[]) => rs.reduce((total, r) => total + toCents(r.transaction?.amount ?? 0), 0)
  const match: BalanceMatch = { confirmed: [], broken: [], outside: [], compared: 0, breaks: 0, opposite: 0 }
  let previous: number | null = null
  let waiting: SectionRow[] = []

  for (const row of rows) {
    waiting.push(row)
    const balance = balanceOf(row)
    if (balance === null) continue
    if (previous !== null) {
      const change = toCents(balance) - previous
      match.compared++
      // Rows without a balance are usually part of the next one, but pending rows are not.
      if (change === sum(waiting)) match.confirmed.push(...waiting)
      else if (change === sum([row])) {
        match.confirmed.push(row)
        match.outside.push(...waiting.slice(0, -1).filter(hasMoney))
      } else {
        match.breaks++
        match.broken.push(...waiting)
        if (change === -sum(waiting) || change === -sum([row])) match.opposite++
      }
    }
    previous = toCents(balance)
    waiting = []
  }
  if (match.compared > 0) match.outside.push(...waiting.filter(hasMoney))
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
 * Compare the amounts with the running balance, in the order of the dates, or in both
 * orders when the dates do not show it.
 *  - disagrees: a balance moved exactly the other way, or more than one in ten does
 *    not follow. Then the file is refused.
 *  - unexplained: fewer rows do not follow. Exports can leave rows out, so a person has
 *    to look at them.
 *  - explained: the balance confirms these. On a card the balance may be what is owed,
 *    so there it confirms the numbers, but not which way the money went.
 */
function checkBalance(rows: SectionRow[], columns: CsvColumns, card: boolean) {
  const result = {
    disagrees: false,
    explained: new Set<SectionRow>(),
    unexplained: new Map<SectionRow, string>(),
    /** Rows of an account whose balance also shows which way the money went. */
    directed: new Set<SectionRow>(),
  }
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
    const reversed = [newestFirst, newestFirst.filter(r => !r.statesBalance)]
    const order = dateOrder(group)
    const orders = order === 'up' ? [group] : order === 'down' ? reversed : [group, ...reversed]
    const matches: Array<BalanceMatch & { certain: boolean }> = []
    for (const column of columns.balances) {
      const text = (r: SectionRow) => (r.fields[column] ?? '').trim()
      for (const r of group) {
        if (/\d/.test(text(r)) && parseMoney(text(r)) === null) result.unexplained.set(r, 'has a balance that could not be read')
      }
      for (const sign of card ? [1, -1] : [1]) {
        const balanceOf = (r: SectionRow) => {
          const balance = parseMoney(text(r))
          return balance === null ? null : balance * sign
        }
        const known = group.filter(r => r.transaction).map(balanceOf).filter(b => b !== null)
        if (known.length === 0) continue
        // The same balance on every row is the balance of the day, not a running one.
        // Together with an opening balance it still shows how much moved.
        if (known.length > 1 && new Set(known).size === 1) {
          const others = group.filter(r => r.statesBalance && ![null, known[0]].includes(balanceOf(r)))
          const moved = group.reduce((total, r) => total + toCents(r.transaction?.amount ?? 0), 0)
          const change = others.length === 1 ? toCents(known[0]) - toCents(balanceOf(others[0])!) : moved
          if (change !== moved && !(card && change === -moved)) result.unexplained.set(others[0], 'does not fit the amounts')
          continue
        }
        const tried = orders.map(o => followBalance(o, balanceOf))
        const best = tried.reduce((a, b) => (b.breaks < a.breaks || (b.breaks === a.breaks && b.outside.length < a.outside.length) ? b : a))
        // Equal amounts can fit one way in file order, and the other way newest first.
        matches.push({ ...best, certain: !tried.some(t => t.compared > 0 && t.opposite === t.compared) })
      }
    }
    if (matches.length === 0) continue
    const good = matches.filter(m => m.opposite === 0 && m.breaks * 10 <= m.compared)
    if (good.length === 0) {
      result.disagrees = true
      continue
    }
    const best = good.reduce((a, b) => (b.breaks < a.breaks ? b : a))
    if (best.certain) best.confirmed.forEach(r => result.explained.add(r))
    if (best.certain && !card && best.confirmed.some(hasMoney)) group.forEach(r => result.directed.add(r))
    for (const r of best.broken) result.unexplained.set(r, 'does not fit the running balance')
    for (const r of best.outside) result.unexplained.set(r, 'is not part of the running balance')
  }
  return result
}

/** What came out of one section: a reason to refuse it, or what a person has to confirm. */
interface Settled {
  refused: string | null
  /** Transactions for which only plus and minus show the direction. */
  asked: CsvParsedTransaction[]
  rows: CsvReviewRow[]
}

/**
 * Give the amounts under one heading their sign, and check the result against the
 * running balance.
 *  - A plus, minus, brackets, DR or CR decides. A label must not say the opposite.
 *  - An amount without a sign is money in when others have a minus. When others only
 *    have a plus, or nothing has a sign, its label decides.
 *  - Without signs and labels, the running balance has to confirm every amount.
 *  - Signs alone are an assumption: card exports often write purchases without a minus.
 * Nothing that does not fit is dropped: it is refused, or a person has to look at it.
 */
function settleSection(rows: SectionRow[], columns: CsvColumns, cardFile: boolean): Settled {
  const refuse = (refused: string): Settled => ({ refused, asked: [], rows: [] })
  const paid = rows.filter(hasMoney)
  const inCardColumn = (r: SectionRow) => columns.notLabels.some(i => namesCard(r.fields[i] ?? ''))
  const card = cardFile || paid.some(r => inCardColumn(r) || r.fields.some((c, i) => i !== columns.description && /^(credit|charge) card$/i.test(c.trim())))
  const unconfirmed: SectionRow[] = []
  const amountText = (r: SectionRow) => (r.fields[columns.amount ?? -1] ?? '').trim()
  let shownByWords = columns.amount === null || paid.length === 0

  if (columns.amount === null) {
    // One column may write every debit with a minus. A minus on only some debits, or on
    // a credit, is a correction or a mistake, so the running balance has to confirm it.
    const money = (r: SectionRow, i: number | null) => parseMoney(r.fields[i ?? -1] ?? '') ?? 0
    const mixed = paid.some(r => money(r, columns.debit) > 0)
    unconfirmed.push(...paid.filter(r => (mixed && money(r, columns.debit) < 0) || money(r, columns.credit) < 0))
    const labels = readLabels(paid, columns)
    const against = paid.filter((r, i) => {
      const { hint, conflict } = labels[i]
      return conflict || (hint !== null && (hint === 'debit') !== (r.transaction!.amount < 0))
    })
    if (against.length > 0) return refuse(conflicting(against.length))
    const differs = differentAmount(rows, columns)
    if (differs) return refuse(`The amount in row ${differs.row} is not the same as its debit or credit, so no totals are shown.`)
  } else if (paid.length > 0) {
    const isPlus = (r: SectionRow) => hasPlus(amountText(r))
    const minus = paid.some(r => r.transaction!.amount < 0)
    const plus = paid.some(isPlus)
    const labels = readLabels(paid, columns)
    let against = 0
    let doubts = 0
    paid.forEach((row, i) => {
      const transaction = row.transaction!
      const { label, hint, conflict, expected } = labels[i]
      const signed = transaction.amount < 0 || isPlus(row) || (minus && !plus)
      if (conflict) against++
      else if (signed) {
        if (hint !== null && (hint === 'debit') !== (transaction.amount < 0)) against++
      } else if (label !== null) {
        if (label === 'debit') transaction.amount = -transaction.amount
      } else if (expected || plus) doubts++
      else unconfirmed.push(row)
    })
    if (against > 0) return refuse(conflicting(against))
    if (doubts > 0) return refuse(`Could not tell whether ${rowCount(doubts)} are debit or credit, so no totals are shown.`)
    shownByWords = labels.some(l => l.label !== null) || paid.some(r => /(dr|cr)\s*$/i.test(amountText(r)))
  }

  const balance = checkBalance(rows, columns, card)
  const cut = paid.filter(r => mayBeSplit(r, rows, columns) && !balance.explained.has(r))
  if (cut.length > 0) {
    return refuse(`An amount in ${rowCount(cut.length)} may be cut in two at its thousands comma (row ${cut[0].row}), so no totals are shown.`)
  }
  if (balance.disagrees) return refuse('The amounts do not match the running balance in this file, so no totals are shown.')
  if (unconfirmed.some(r => !balance.directed.has(r) || !balance.explained.has(r))) {
    return refuse(columns.amount === null
      ? 'Some debits or credits have a minus sign and others do not, so no totals are shown.'
      : 'The amounts have no plus or minus sign, and nothing else says which are debit or credit, so no totals are shown.')
  }

  const asked = shownByWords ? [] : paid.filter(r => !balance.directed.has(r))
  if (asked.length > 0 && paid.some(inCardColumn) && paid.some(r => !inCardColumn(r) && columns.accounts.some(i => (r.fields[i] ?? '').trim()))) {
    return refuse(MIXED)
  }

  for (const r of rows) {
    if (!r.transaction && !r.statesBalance && !balance.explained.has(r) && !balance.unexplained.has(r)) {
      balance.unexplained.set(r, 'has no amount')
    }
  }
  return {
    refused: null,
    asked: asked.map(r => r.transaction!),
    rows: [...balance.unexplained].map(([r, why]) => ({
      row: r.row,
      date: columns.dates.map(d => (r.fields[d] ?? '').trim()).find(isDate) ?? '',
      description: columns.description === null ? '' : (r.fields[columns.description] ?? '').trim(),
      amount: r.transaction?.amount ?? null,
      why,
    })),
  }
}

/** A card and a bank account, or two different lists, may use plus and minus in opposite ways. */
const MIXED = 'This file holds more than one account or list, and plus and minus may not mean the same in each, so no totals are shown. Please export them one by one.'

const hasPlus = (text: string) => /^[$£€\s]*\+|cr\s*$/i.test(text)

/** The first row where an amount column says something else than the debit and credit columns next to it. */
function differentAmount(rows: SectionRow[], { repeated }: CsvColumns): SectionRow | undefined {
  if (repeated === null) return undefined
  const text = (r: SectionRow) => (r.fields[repeated] ?? '').trim()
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
 * Could the amount of this row have lost its thousands comma to the next column?
 * Not when this column has whole amounts, or when every row has the same extra cell.
 */
function mayBeSplit(row: SectionRow, rows: SectionRow[], columns: CsvColumns): boolean {
  if (row.tooLong && !rows.every(r => r.tooLong)) return row.fields.some((_, i) => splitNumberAt(row.fields, i))
  return [columns.amount, columns.debit, columns.credit].some(i => {
    if (i === null || !splitNumberAt(row.fields, i)) return false
    const others = rows
      .filter(r => hasMoney(r) && !splitNumberAt(r.fields, i))
      .map(r => (r.fields[i] ?? '').trim())
      .filter(Boolean)
    return others.length === 0 || others.some(c => c.includes('.'))
  })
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

const CARD = /\bcard(s|member|holder)?\b|\b(visa|master ?card|amex|american express|line of credit|credit line|loan)\b/i
/** A card or loan, where the balance is often what is owed. A debit card belongs to a bank account. */
const namesCard = (cell: string) => CARD.test(cell.replace(/\b((visa|master ?card) )?debit( cards?)?\b/gi, ''))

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

  // The lines above the list, headings, and lines without a date between or below the rows
  const top = headingIdx >= 0 ? headingIdx : firstRow
  const isCard = card || rows.some((row, i) =>
    ((i < top || !row.some(isDate)) && row.some(namesCard)) || (i >= firstRow && row.some(c => PAID_TO_CARD.test(c.trim()))))

  const transactions: CsvParsedTransaction[] = []
  const settled: Settled[] = []
  let section: SectionRow[] = []
  let unreadable = 0
  let undated = 0
  let maybeBalance = 0
  const headings = new Set([(heading ?? []).map(normalizeHeading).join()])
  let namesAccount = false

  for (let i = firstRow; i < rows.length; i++) {
    if (looksLikeHeading(rows[i], heading) || (readHeading(rows[i]) && !rows[i].some(isDate))) {
      const next = readHeading(rows[i])
      if (!next) {
        return refuse(
          `A second heading could not be understood, so no totals are shown. Columns found: ${rows[i].map(c => c.trim()).filter(Boolean).join(', ')}.`,
        )
      }
      settled.push(settleSection(section, columns, isCard))
      section = []
      heading = rows[i]
      headings.add(heading.map(normalizeHeading).join())
      columns = next
      continue
    }

    if (!rows[i].some(isDate) && rows[i].some(c => namesCard(c) || /\b(account|acct|checking|savings)\b/i.test(c))) namesAccount = true

    const fields = alignRow(rows[i], heading ? heading.length : rows[i].length, columns.description)
    if (!fields) {
      unreadable++
      continue
    }

    const amount = readAmount(fields, columns)
    const add = (transaction: CsvParsedTransaction | null, statesBalance = false) => section.push({
      row: records[i].row, fields, tooLong: heading !== null && rows[i].length > heading.length, statesBalance, transaction,
    })
    const dateIdx = columns.dates.find(d => isDate(fields[d] ?? ''))
    const labels = columns.description === null || dateIdx === undefined ? fields : [fields[columns.description] ?? '']
    if (labels.some(c => labelKind(c) === 'balance')) {
      add(null, true)
      continue
    }
    if (dateIdx === undefined) {
      const isTotal = /^(sub ?|grand )?totals?\b/.test(normalizeHeading(fields.find(c => c.trim()) ?? ''))
      if (typeof amount === 'number' && amount !== 0 && !isTotal) undated++
      continue
    }
    if (amount === null) {
      // A row that stops before the amount is broken. A blank amount may be a note.
      if (heading && fields.length < heading.length && fields.length > 1) unreadable++
      else add(null)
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
    add(transaction)
  }
  settled.push(settleSection(section, columns, isCard))

  if (unreadable > 0) {
    return refuse(`Could not read the amount in ${rowCount(unreadable)}, so no totals are shown.`)
  }
  if (undated > 0) {
    return refuse(`Could not read the date in ${rowCount(undated)}, so no totals are shown.`)
  }
  if (maybeBalance > 0) {
    return refuse(`Could not tell whether ${rowCount(maybeBalance)} state a balance or a payment, so no totals are shown.`)
  }
  const refused = settled.find(s => s.refused !== null)?.refused
  if (refused) return refuse(refused)

  // One answer about plus and minus has to be right for every list it is used for
  if (settled.filter(s => s.asked.length > 0).length > 1 && (headings.size > 1 || namesAccount)) return refuse(MIXED)

  const period = settleDates(transactions)
  const summarize = (transactions: CsvParsedTransaction[]): CsvStatementSummary => ({
    ...emptyCsvSummary(),
    transactions,
    ...period,
    totalDebits: round2(transactions.reduce((s, t) => s + Math.max(-t.amount, 0), 0)),
    totalCredits: round2(transactions.reduce((s, t) => s + Math.max(t.amount, 0), 0)),
  })
  const reading = summarize(transactions)

  const asked = new Set(settled.flatMap(s => s.asked))
  const direction = asked.size > 0
  const toCheck = settled.flatMap(s => s.rows).sort((a, b) => a.row - b.row)
  if (!direction && toCheck.length === 0) return reading
  const reversed = summarize(transactions.map(t => (asked.has(t) ? { ...t, amount: -t.amount } : t)))
  return { ...refuse(reviewProblem(direction, toCheck)), review: { direction, rows: toCheck, reading, reversed } }
}

/** One text for places that cannot ask, such as the server. */
function reviewProblem(direction: boolean, toCheck: CsvReviewRow[]): string {
  const shown = toCheck.slice(0, 5).map(r =>
    `row ${r.row} (${[r.date, r.description, r.amount?.toFixed(2)].filter(Boolean).join(' ')}) ${r.why}`)
  const more = toCheck.length > shown.length ? `; and ${toCheck.length - shown.length} more` : ''
  return [
    direction && 'Only plus and minus signs say what is money in and money out, and some exports use them the other way round.',
    toCheck.length > 0 && `${rowCount(toCheck.length)} must be checked: ${shown.join('; ')}${more}.`,
    'No totals are shown until a person confirms this.',
  ].filter(Boolean).join(' ')
}

export function isCsvFilename(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.endsWith('.csv') || lower.endsWith('.qbo') || lower.endsWith('.txt')
}
