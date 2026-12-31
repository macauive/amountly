import { getBrowserClient } from '@/lib/platform/browser'
import { z } from 'zod/v3'
import { ExpenseStatus } from '@/types/enums'

const count = z.number().int().nonnegative().safe()
const amount = z.number().finite().min(-Number.MAX_SAFE_INTEGER / 100).max(Number.MAX_SAFE_INTEGER / 100)
const currency = z.string().regex(/^[A-Z]{3}$/)
const recent = z.object({
  id:z.string().uuid(), amount, expense_date:z.string().datetime({offset:true}),
  status:z.nativeEnum(ExpenseStatus), merchant:z.string().max(1000).nullable(),
  description:z.string().max(1000).nullable(), reviewed_at:z.string().datetime({offset:true}).nullable(),
}).strict()
const summaries = {
  expenses:z.object({currency,spending:amount,missingReceipts:count,review:count,drafts:count,recent:z.array(recent).max(5)}).strict(),
  invoices:z.object({currency,received:amount,outstanding:amount,overdueInvoices:count}).strict(),
  bills:z.object({currency,payable:amount,overdueBills:count}).strict(),
}
async function readTotals<T extends {currency:string}>(domain:keyof typeof summaries, today:string, schema:z.ZodType<T>) {
  const {data,error} = await getBrowserClient().rpc('overview_totals',{p_domain:domain,p_today:z.string().date().parse(today)})
  if (error) throw new Error('Overview unavailable')
  const rows = z.array(schema).parse(data)
  if (new Set(rows.map(row=>row.currency)).size!==rows.length) throw new Error('Duplicate currency totals')
  return rows
}
export const getOverviewExpenses = (today:string) => readTotals('expenses',today,summaries.expenses)
export const getOverviewInvoices = (today:string) => readTotals('invoices',today,summaries.invoices)
export const getOverviewBills = (today:string) => readTotals('bills',today,summaries.bills)
