import type { StatementSummary } from './parse-bank-statement'

export interface ParsedRequirement {
  requirementId: string
  filename: string
  summary: StatementSummary | null
  error: string | null
  parsing: boolean
}

// The pending object identifies this particular attempt, even on a retry of the same file.
export function finishStatement(
  results: ParsedRequirement[], pending: ParsedRequirement, parsed: ParsedRequirement,
) {
  if (!results.includes(pending)) return results
  return results.map(item => item === pending ? parsed : item)
}

// ClientDetailPage leaves the parser when notified. Wait for every outstanding result.
export function completedSummaries(results: ParsedRequirement[]) {
  if (!results.length || results.some(item => item.parsing)) return null
  return results.flatMap(item => item.summary ? [item.summary] : [])
}
