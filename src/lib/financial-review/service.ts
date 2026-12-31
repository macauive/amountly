import type { DataClient } from '@/lib/platform/data'
import { z } from 'zod/v3'
import { Capability } from '@/types/enums'
import { hasCapability } from '@/lib/capabilities'
import { actorSchema, snapshotSchema, periodSchema, ReviewError, addDays, type Actor, type Period, type Snapshot } from '@/lib/financial-review/contracts'
import { calculateReview } from '@/lib/financial-review/calculate'

export type ReviewClient = Pick<DataClient, 'from' | 'rpc'> & {
  auth: { getUser: () => Promise<{ data: { user: { id: string } | null }; error: unknown }> }
}

// Only server-authenticated clients may call this service. No owner IDs come from tool input.
export async function readActor(client: ReviewClient): Promise<Actor> {
  const { data, error } = await client.auth.getUser()
  if (error || !data.user) throw new ReviewError(401, 'Sign in to review your finances.')
  const result = await client.from('users').select('id,organization_id,account_type,role,is_active').eq('id', data.user.id).single()
  if (result.error) throw new ReviewError(503)
  const actor = actorSchema.safeParse(result.data)
  if (!actor.success || actor.data.id !== data.user.id || (actor.data.account_type === 'business' && !actor.data.organization_id)) throw new ReviewError(403)
  return actor.data
}

type Domain = 'all' | 'invoices' | 'bills' | 'expenses'
export async function loadReviewSnapshot(client: ReviewClient, actorInput: Actor, periodInput: Period, domain: Domain = 'all'): Promise<Snapshot> {
  const actor = actorSchema.parse(actorInput), period = periodSchema.parse(periodInput)
  const can = (capability: Capability) => hasCapability(actor.account_type, actor.role, capability)
  const {data,error} = await client.rpc('review_snapshot', {
    p_start:period.start, p_end:period.end, p_currency:period.currency, p_domain:domain,
  })
  if (error) throw new ReviewError(503)
  if (typeof data === 'object' && data && 'limit' in data && data.limit === true) throw new ReviewError(413, 'Too many records for one review. No partial totals were returned.')
  const result = z.object({actor:actorSchema,snapshot:snapshotSchema}).strict().parse(data)
  if (result.actor.id !== actor.id || result.actor.organization_id !== actor.organization_id ||
    result.actor.account_type !== actor.account_type || result.actor.role !== actor.role) throw new ReviewError(403)
  const {snapshot} = result
  const include = (name: Domain) => domain === 'all' || domain === name
  if (snapshot.invoices.length && (!include('invoices') || !can(Capability.viewInvoices))) throw new ReviewError(403)
  if (snapshot.bills.some(row => !include('bills') || (row.kind === 'bills'
    ? actor.account_type !== 'personal' || !can(Capability.viewBills)
    : !can(Capability.viewAccountsPayable)))) throw new ReviewError(403)
  const start = domain === 'expenses' ? period.start : addDays(period.start, -90)
  if (snapshot.expenses.some(row => !include('expenses') || !can(Capability.viewOwnExpenses) ||
    row.archived_at !== null || row.status === 'REJECTED' || row.expense_date < start || row.expense_date > period.end))
    throw new ReviewError(403)
  // Defense in depth if a query or future RLS policy accidentally broadens.
  for (const row of [...snapshot.invoices, ...snapshot.bills, ...snapshot.expenses]) {
    const belongs = actor.account_type === 'business' ? row.organization_id === actor.organization_id
      : row.organization_id === null && row.user_id === actor.id
    if (!belongs || row.currency !== period.currency) throw new ReviewError(403)
  }
  if (!can(Capability.viewTeamExpenses) && snapshot.expenses.some(e => e.user_id !== actor.id)) throw new ReviewError(403)
  const ids = new Set(snapshot.invoices.map(i => i.id))
  if (snapshot.payments.some(p => !ids.has(p.invoice_id))) throw new ReviewError(403)
  return snapshot
}
export async function reviewForClient(client: ReviewClient, period: Period, asOf: string, domain: Domain = 'all') {
  const actor = await readActor(client)
  return calculateReview(await loadReviewSnapshot(client, actor, period, domain), period, asOf)
}
export function safeReviewFailure(error: unknown) {
  if (error instanceof ReviewError) return { status: error.status, message: error.message }
  if (error instanceof z.ZodError) return { status: 422, message: 'Some financial records could not be validated. No partial review was returned.' }
  return { status: 503, message: 'Could not load the financial review. Try again.' }
}

export const recordQuerySchema = z.object({ kind: z.enum(['invoices', 'bills', 'vendor_bills', 'expenses']), id: z.string().uuid() }).strict()
export function summarizeRecord(kind: z.infer<typeof recordQuerySchema>['kind'], input: unknown) {
  const schema = kind === 'invoices' ? snapshotSchema.shape.invoices.element
    : kind === 'expenses' ? snapshotSchema.shape.expenses.element : snapshotSchema.shape.bills.element
  const row = schema.parse(input)
  return { id: row.id, kind, label: ('invoice_number' in row ? row.invoice_number : 'name' in row ? row.name : row.description || 'Expense').slice(0, 160),
    amount: 'total' in row ? row.total : row.amount, currency: row.currency, status: row.status,
    date: 'expense_date' in row ? row.expense_date : row.due_date,
    receiptAttached: 'receipt_path' in row ? !!(row.receipt_path?.trim() || row.receipt_url?.trim()) : undefined }
}
export async function readSourceRecord(client: ReviewClient, input: unknown) {
  const query = recordQuerySchema.parse(input), actor = await readActor(client)
  const can = (cap: Capability) => hasCapability(actor.account_type, actor.role, cap)
  const permission = query.kind === 'invoices' ? can(Capability.viewInvoices) : query.kind === 'bills' ? actor.account_type === 'personal' && can(Capability.viewBills)
    : query.kind === 'vendor_bills' ? can(Capability.viewAccountsPayable) : can(Capability.viewOwnExpenses)
  if (!permission) throw new ReviewError(403)
  const columns = {
    invoices: 'id,user_id,organization_id,invoice_number,total,currency,issue_date,due_date,status',
    bills: 'id,user_id,name,amount,currency,due_date,status',
    vendor_bills: 'id,user_id,organization_id,bill_number,total,currency,due_date,status',
    expenses: 'id,user_id,description,amount,currency,expense_date,category,status,receipt_path,receipt_url,archived_at',
  }
  let read = client.from(query.kind).select(columns[query.kind]).eq('id', query.id)
  if (query.kind === 'expenses') {
    read = read.is('archived_at', null)
    if (!can(Capability.viewTeamExpenses)) read = read.eq('user_id', actor.id)
  } else if (query.kind === 'bills') read = read.eq('user_id', actor.id)
  else if (actor.account_type === 'business') read = read.eq('organization_id', z.string().uuid().parse(actor.organization_id))
  else read = read.eq('user_id', actor.id).is('organization_id', null)
  const result = await read.single()
  if (result.error || !result.data) throw new ReviewError(404, 'This record is unavailable or outside your access.')
  const raw = z.record(z.unknown()).parse(result.data)
  if (query.kind === 'expenses') {
    const ownerId = z.string().uuid().parse(raw.user_id)
    if (ownerId !== actor.id) {
      if (actor.account_type !== 'business' || !can(Capability.viewTeamExpenses)) throw new ReviewError(403)
      const profile = await client.from('users').select('id,organization_id').eq('id', ownerId).eq('organization_id', z.string().uuid().parse(actor.organization_id)).single()
      if (profile.error || profile.data?.id !== ownerId || profile.data?.organization_id !== actor.organization_id) throw new ReviewError(403)
    }
    raw.organization_id = actor.account_type === 'business' ? actor.organization_id : null
  }
  if (raw.id !== query.id || (actor.account_type === 'business' ? raw.organization_id !== actor.organization_id
    : raw.user_id !== actor.id || (query.kind !== 'bills' && raw.organization_id !== null))) throw new ReviewError(403)
  if (query.kind === 'expenses' && !can(Capability.viewTeamExpenses) && raw.user_id !== actor.id) throw new ReviewError(403)
  const normalized = query.kind === 'bills' ? { ...raw, organization_id: null, kind: 'bills' }
    : query.kind === 'vendor_bills' ? { ...raw, name: raw.bill_number, amount: raw.total, kind: 'vendor_bills' } : raw
  return summarizeRecord(query.kind, normalized)
}
