import { dateInputValue } from '@/lib/date-format'
import type { DataClient } from '@/lib/platform/data'
import { z } from 'zod/v3'
import { reportPeriod, workspacePeriodCsv } from '@/lib/reporting'

export const workspaceReportQuery = z.object({
  year: z.string().regex(/^(20\d{2}|2100)$/).transform(Number),
  month: z.string().regex(/^(?:[1-9]|1[0-2])$/).transform(Number),
  currency: z.enum(['USD', 'EUR', 'GBP', 'CAD', 'AUD']),
  basis: z.enum(['cash', 'accrual']),
}).strict()

export class ReportLimitError extends Error {}
const amount = z.union([z.number(), z.string().regex(/^-?\d+(?:\.\d+)?$/)]).pipe(z.coerce.number().finite().min(-1e12).max(1e12))
const date = z.string().max(40).refine(value => {
  const day = value.slice(0, 10)
  const parsed = new Date(value)
  return /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value) && !isNaN(parsed.getTime())
    && new Date(`${day}T00:00:00Z`).toISOString().slice(0,10) === day
}).transform(dateInputValue)
const invoice = z.object({ invoice_number:z.string().max(100),currency:z.string().length(3),status:z.enum(['SENT','PAID','OVERDUE']) })
const issued = invoice.extend({ id:z.string().uuid(),issue_date:date,total:amount })
const receipt = z.object({ id:z.string().uuid(),amount,paid_on:date,invoice,
  reversal:z.union([z.object({id:z.string().uuid()}),z.array(z.object({id:z.string().uuid()})).max(1)]).nullable() })
const expense = z.object({ id:z.string().uuid(),expense_date:date,amount,currency:z.string().length(3),
  description:z.string().max(10000).nullable(),merchant:z.string().max(500).nullable(),status:z.enum(['DRAFT','SUBMITTED','APPROVED','REIMBURSED']) })
export const expenseEvidenceSchema = expense.extend({
  user_id:z.string().uuid(), category:z.string().max(100).nullable().transform(value=>value?.trim() || 'Uncategorized'),
  receipt_path:z.string().max(200).nullable(), receipt_url:z.string().max(2048).nullable(),
  reviewed_at:z.string().datetime({offset:true}).nullable(),
})
export type ExpenseEvidence = z.infer<typeof expenseEvidenceSchema>
export type ReportRow = { id:string; date:string; type:string; name:string; amount:number; status:string }
export type ReportScope = { ownerId:string; period:ReturnType<typeof reportPeriod>; deadline?:number }

// The database resolves the active workspace from the session. Income and
// expenses share one statement snapshot, including any payment reversals.
export async function loadWorkspaceReport(client: Pick<DataClient,'rpc'>, query: z.infer<typeof workspaceReportQuery>, scope?:ReportScope) {
  const period = scope?.period ?? reportPeriod(query.year,query.month)
  const rows: ReportRow[] = []
  const expenses:ExpenseEvidence[] = []
  if (scope) z.string().uuid().parse(scope.ownerId)
  function checkScope(owner:string | undefined, day:string, currency:string) {
    if ((scope && owner !== scope.ownerId) || day < period.start || day >= period.endExclusive || currency !== query.currency)
      throw new Error('Report scope mismatch')
  }
  let estimatedBytes = 0
  function add(row: typeof rows[number]) {
    estimatedBytes += new TextEncoder().encode(row.name).byteLength * 2 + 256
    if (estimatedBytes > 2_000_000) throw new ReportLimitError()
    rows.push(row)
  }
  function checkDeadline() {
    if (scope?.deadline && Date.now() > scope.deadline) throw new Error('Report timed out')
  }
  checkDeadline()
  const {data,error} = await client.rpc('report_snapshot', {
    p_start: period.start, p_end_exclusive: period.endExclusive, p_currency: query.currency,
    p_basis: query.basis, p_evidence: !!scope,
  })
  checkDeadline()
  if (error) throw new Error('Report read failed')
  if (typeof data === 'object' && data && 'limit' in data && data.limit === true) throw new ReportLimitError()
  const snapshot = z.object({income:z.array(z.unknown()),expenses:z.array(z.unknown())}).strict().parse(data)
  if (snapshot.income.length > 10000 || snapshot.expenses.length > 10000) throw new ReportLimitError()
  if (query.basis === 'cash') {
    const owned = receipt.extend({invoice:invoice.extend({user_id:z.string().uuid()})})
    for (const raw of snapshot.income) {
      const row = receipt.parse(raw)
      checkScope(scope && owned.parse(raw).invoice.user_id,row.paid_on,row.invoice.currency)
      const reversed = Array.isArray(row.reversal) ? row.reversal.length > 0 : !!row.reversal
      if (!reversed) add({id:row.id,date:row.paid_on,type:'income',name:row.invoice.invoice_number,amount:row.amount,status:'RECEIVED'})
    }
  } else {
    const owned = issued.extend({user_id:z.string().uuid()})
    for (const raw of snapshot.income) {
      const row = issued.parse(raw)
      checkScope(scope && owned.parse(raw).user_id,row.issue_date,row.currency)
      add({id:row.id,date:row.issue_date,type:'income',name:row.invoice_number,amount:row.total,status:row.status})
    }
  }
  for (const raw of snapshot.expenses) {
    const row = expense.parse(raw)
    const evidence = scope && expenseEvidenceSchema.parse(raw)
    checkScope(evidence?.user_id,row.expense_date,row.currency)
    if (evidence) expenses.push(evidence)
    add({id:row.id,date:row.expense_date,type:'expense',name:row.description || row.merchant || 'Expense',amount:row.amount,status:row.status})
  }
  rows.sort((a,b)=>a.date.localeCompare(b.date))
  const csv = workspacePeriodCsv(rows,period,query.currency,query.basis)
  if (new TextEncoder().encode(csv).byteLength > 2_000_000) throw new ReportLimitError()
  return { csv, filename:`amountly-workspace-${period.start}-${period.end}-${query.currency}.csv`,rows,expenses,period }
}
