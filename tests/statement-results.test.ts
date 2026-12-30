import { expect, it } from 'vitest'
import { completedSummaries, finishStatement, type ParsedRequirement } from '../src/lib/statement-results'
import type { StatementSummary } from '../src/lib/parse-bank-statement'

const start = (id: string): ParsedRequirement => ({
  requirementId: id, filename: id, summary: null, error: null, parsing: true,
})
const finish = (entry: ParsedRequirement) => ({
  ...entry, parsing: false, summary: { filename: entry.filename } as unknown as StatementSummary,
})

it.each([0, 1])('waits for both statements when file %i finishes first', first => {
  const entries = [start('A'), start('B')]
  const completed = entries.map(finish)
  const pending = finishStatement(entries, entries[first], completed[first])
  expect(completedSummaries(pending)).toBeNull()
  const final = finishStatement(pending, entries[1-first], completed[1-first])
  expect(completedSummaries(final)).toEqual(completed.map(row => row.summary))
  expect(entries.every(row => row.parsing)).toBe(true)
})

it('ignores a superseded attempt and retains successes after a failure', () => {
  const old = start('A')
  const current = start('A')
  const success = finish(start('B'))
  const pending = [current, success]
  expect(finishStatement(pending, old, finish(old))).toBe(pending)
  const final = finishStatement(pending, current, { ...current, parsing: false, error: 'Rejected' })
  expect(completedSummaries(final)).toEqual([success.summary])
  expect(completedSummaries([])).toBeNull()
})
