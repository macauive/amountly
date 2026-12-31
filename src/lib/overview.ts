import type { Bill, Expense, Invoice, VendorBill } from '@/types/models'
import { Capability, type AccountType } from '@/types/enums'
import { dateInputValue } from '@/lib/date-format'
import { effectiveBillStatus } from '@/lib/bill-status'
import { expenseNeedsReview } from '@/lib/expense-navigation'

export function billMode(account: AccountType, can: (capability: Capability) => boolean) {
  if (account === 'personal' && can(Capability.viewBills)) return 'personal'
  if (account === 'business' && can(Capability.viewAccountsPayable)) return 'vendor'
  return null
}

export type ExpenseSummary = Pick<Expense,'id'|'user_id'|'amount'|'currency'|'merchant'|'description'|'expense_date'|'status'|'receipt_path'|'receipt_url'|'reviewed_at'|'archived_at'>
export type BillSummary = Pick<Bill,'currency'|'status'|'due_date'|'amount'> | Pick<VendorBill,'currency'|'status'|'due_date'|'total'>

export function overview(period: string, currency: string, expenses: ExpenseSummary[], invoices: Invoice[],
  bills: BillSummary[], now = new Date()) {
  const inMonth = (day: string) => dateInputValue(day).slice(0,7) === period
  const active = expenses.filter(e => !e.archived_at && e.currency === currency)
  const recorded = active.filter(e => e.status !== 'REJECTED' && inMonth(e.expense_date))
  const sameCurrency = invoices.filter(i => i.currency === currency)
  const outstanding = sameCurrency.filter(i => ['SENT','OVERDUE'].includes(i.status) && Number(i.balance_due) > 0)
  const payments = sameCurrency.flatMap(i => i.payments ?? []).filter(p => !p.reversal && inMonth(p.paid_on))
  const open = bills.filter(b => b.currency === currency && !['paid','cancelled'].includes(b.status))
  const sum = (values: number[]) => values.reduce((total, value) => total + Math.round(value * 100), 0) / 100
  return {
    received: sum(payments.map(p => p.amount)),
    outstanding: sum(outstanding.map(i => Number(i.balance_due))),
    spending: sum(recorded.map(e => e.amount)),
    payable: sum(open.map(b => 'total' in b ? b.total : b.amount)),
    overdueBills: open.filter(b => effectiveBillStatus(b, now) === 'overdue').length,
    overdueInvoices: outstanding.filter(i => i.status === 'OVERDUE').length,
    missingReceipts: recorded.filter(e => !e.receipt_path && !e.receipt_url).length,
    review: active.filter(expenseNeedsReview).length,
    drafts: active.filter(e => e.status === 'DRAFT').length,
  }
}
