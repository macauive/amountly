import { getSupabaseClient } from '@/lib/supabase'
import { readPages } from '@/services/read-pages'
import type { BillSummary, ExpenseSummary } from '@/lib/overview'

export function getOverviewExpenses() {
  return readPages<ExpenseSummary>(getSupabaseClient().from('expenses')
    .select('id,user_id,amount,currency,merchant,description,expense_date,status,receipt_path,receipt_url,reviewed_at,archived_at')
    .is('archived_at',null).order('expense_date',{ascending:false}).order('id'))
}
export function getOverviewBills(mode:'vendor'|'personal'|null) {
  if (!mode) return Promise.resolve([])
  const vendor=mode==='vendor'
  return readPages<BillSummary>(getSupabaseClient().from(vendor?'vendor_bills':'bills')
    .select(vendor?'currency,status,due_date,total':'currency,status,due_date,amount')
    .in('status',['upcoming','due','overdue']).order('id'))
}
