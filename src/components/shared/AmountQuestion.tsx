// Asks a person to confirm amounts that a bank or card export leaves open.
// The numbers are used only after an answer.

import { confirmReading, WHY_ASKED, type AmountAnswer, type CsvReview } from '@/lib/parse-csv-statement'

const dollars = (n: number) =>
  `$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

interface AmountQuestionProps {
  filename: string
  review: CsvReview
  /** What the client answered at upload, for the bookkeeper to see. */
  clientAnswer?: AmountAnswer
  /** `null` when the person is not sure: then the numbers are not used. */
  onAnswer: (answer: AmountAnswer | null) => void
}

export function AmountQuestion({ filename, review, clientAnswer, onAnswer }: AmountQuestionProps) {
  // Only rows that the answer changes. Others in the file say themselves which way they went.
  const asked = (review.reading.lists ?? []).filter(l => l.asked)
  const transactions = asked.flatMap(l => l.rows.map(i => review.reading.transactions[i]))
  const reasons = [...new Set(asked.map(l => l.shownBy))]
  const only = reasons.length === 1 ? reasons[0] : null
  const [asWritten, reversed] = only === 'signs' ? ['Minus is money out, plus is money in', 'Minus is money in, plus is money out']
    : only === 'nothing' ? ['All of it is money in', 'All of it is money out']
      : ['As written in the file', 'The other way round']
  const examples = [transactions.find(t => t.amount < 0), transactions.find(t => t.amount > 0)]
    .filter(t => t !== undefined)

  const choice = (answer: AmountAnswer, label: string) => {
    const numbers = confirmReading(review, answer)
    return (
      <button
        type="button"
        onClick={() => onAnswer(answer)}
        className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-left hover:border-primary"
      >
        <span className="block font-medium text-gray-900">{label}</span>
        {review.direction && examples.map((t, i) => (
          <span key={i} className="block text-xs text-gray-600">
            {t.date} {t.description} {dollars(t.amount)}: money {(t.amount < 0) === (answer === 'as_written') ? 'out' : 'in'}
          </span>
        ))}
        <span className="block text-xs text-gray-600">
          Total out {dollars(numbers.totalDebits)}, total in {dollars(numbers.totalCredits)}
        </span>
      </button>
    )
  }

  return (
    <div role="group" aria-label={`Check the amounts in ${filename}`} className="space-y-2 rounded-md border border-warning/40 bg-warning/5 p-3 text-sm text-gray-700">
      <p className="font-medium text-gray-900">Please check the amounts in {filename}</p>

      {review.rows.length > 0 && (
        <>
          <p>Compare these rows with the statement. If one is wrong, do not use the numbers.</p>
          <ul className="max-h-60 list-disc space-y-1 overflow-y-auto pl-5 text-xs">
            {review.rows.map(r => (
              <li key={r.row}>
                Row {r.row}: {[r.date, r.description, r.amount !== null && r.amount.toFixed(2)].filter(Boolean).join(' ')} {r.why}
              </li>
            ))}
          </ul>
        </>
      )}

      {review.direction ? (
        <>
          <p>
            {reasons.map(r => WHY_ASKED[r]).join(' ')} Compare with the statement: which one is right?
            {only === 'nothing' && ' If the file holds both, choose "I am not sure".'}
            {asked.some(l => l.partly) && ' This is only about the rows that do not say debit or credit.'}
            {asked.length > 1 && ` The answer is used for ${asked.length} lists or accounts in this file. You can switch each of them afterwards.`}
          </p>
          {clientAnswer && (
            <p>Your client chose: {clientAnswer === 'as_written' ? asWritten : reversed}.</p>
          )}
          {choice('as_written', asWritten)}
          {choice('reversed', reversed)}
        </>
      ) : (
        choice('as_written', 'I checked these rows and they are right')
      )}

      <button type="button" onClick={() => onAnswer(null)} className="text-xs font-medium text-gray-600 underline">
        I am not sure, do not use the numbers
      </button>
    </div>
  )
}
