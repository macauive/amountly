import { runAiTask } from '@/lib/ai/client'
import type { overview } from '@/lib/overview'

export type AiNextStep = {
  id: string
  title: string
  detail: string
  href: string
  priority: 'high' | 'medium' | 'low'
}

export type MonthlySummary = {
  headline: string
  body: string
  highlights: string[]
}

export type FinancialSearchResult = {
  id: string
  title: string
  detail: string
  href: string
  label: string
  priority: AiNextStep['priority']
}

export type DashboardAiInsights = {
  nextSteps: AiNextStep[]
  monthlySummary: MonthlySummary
  searchResults: FinancialSearchResult[]
}

export function getDashboardAiInsights(period: string, currency: string, totals: ReturnType<typeof overview>,
  includeInvoices: boolean, includeBills: boolean) {
  return runAiTask<DashboardAiInsights>('dashboard_insights', {
    period, currency, spending: totals.spending, missingReceipts: totals.missingReceipts,
    ...(includeInvoices && { received: totals.received, outstanding: totals.outstanding, overdueInvoices: totals.overdueInvoices }),
    ...(includeBills && { payable: totals.payable, overdueBills: totals.overdueBills }),
  })
}
