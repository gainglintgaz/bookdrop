// Everything the client page works out from the amounts of parsed statements.
// It is replaced as a whole when an amount changes, so no old result stays behind.

import type { StatementSummary } from './parse-bank-statement'
import type { AuditReport } from './duplicate-detector'
import type { CashFlowForecast } from './cash-flow-forecast'
import type { CategorizationReport } from './categorization-engine'
import type { MonthlyInsights } from './insights'
import type { PolicyReport } from './expense-policy'
import type { TrendReport } from './trend-analysis'

export interface StatementResults {
  insights: MonthlyInsights | null
  categorizationReport: CategorizationReport | null
  cashForecast: CashFlowForecast | null
  auditReport: AuditReport | null
  trendReport: TrendReport | null
  policyReport: PolicyReport | null
}

export const NO_RESULTS: StatementResults = {
  insights: null,
  categorizationReport: null,
  cashForecast: null,
  auditReport: null,
  trendReport: null,
  policyReport: null,
}

export async function analyzeStatements(statements: StatementSummary[], year: number, month: number): Promise<StatementResults> {
  if (statements.length === 0) return NO_RESULTS
  const transactions = statements.flatMap(s => s.transactions).map(t => ({
    date: t.date,
    description: t.description,
    amount: Math.abs(t.amount),
    type: (t.amount >= 0 ? 'credit' : 'debit') as 'credit' | 'debit',
    category: t.category,
  }))
  const [insights, categorization, cashFlow, audit, trends, policy] = await Promise.all([
    import('./insights'),
    import('./categorization-engine'),
    import('./cash-flow-forecast'),
    import('./duplicate-detector'),
    import('./trend-analysis'),
    import('./expense-policy'),
  ])
  return {
    insights: insights.generateInsights(statements, year, month),
    categorizationReport: categorization.categorizeTransactions(transactions),
    cashForecast: cashFlow.generateCashFlowForecast(statements, year, month),
    auditReport: audit.runAuditChecks(transactions),
    trendReport: trends.analyzeTrends(statements),
    policyReport: policy.checkExpensePolicy(transactions),
  }
}
