import { getSupabaseClient } from '@/lib/supabase'
import { mapInvoice, serializeInvoiceStatus } from '@/lib/invoice-records'
import type { Invoice, CreateInvoiceInput, CreateInvoiceLineItemInput, InvoicePayment } from '@/types/models'
import { recordError, RecordSaveError } from '@/services/review.service'

export interface InvoiceFilters {
  status?: string
  clientId?: string
  userId?: string
  organizationId?: string | null
}

export function getInvoices(filters?: InvoiceFilters): Promise<Invoice[]> {
  return listInvoices(filters, false)
}

export function getOverviewInvoices(filters:InvoiceFilters) {
  return listInvoices(filters, true)
}

async function listInvoices(filters:InvoiceFilters | undefined, summary:boolean):Promise<Invoice[]> {
  const supabase = getSupabaseClient()
  const table = supabase.from('invoices')
  let query = (summary
    ? table.select('id,status,total,currency,due_date')
    : table.select('*, client:clients(*), project:projects(*), time_links:invoice_time_links(time_entry_id,released_at)'))
    .order('created_at', { ascending: false }).order('id')

  if (filters?.status) {
    query = query.eq('status', serializeInvoiceStatus(filters.status) ?? filters.status)
  }
  if (filters?.clientId) {
    query = query.eq('client_id', filters.clientId)
  }
  if (filters?.organizationId) {
    query = query.eq('organization_id', filters.organizationId)
  } else if (filters?.userId) {
    query = query.eq('user_id', filters.userId)
  }

  const rows: Record<string, unknown>[] = []
  for (let offset = 0; ; offset += 200) {
    const { data, error } = await query.range(offset, offset + 199)
    if (error) throw new Error('Could not load invoices. Please try again.')
    rows.push(...(data ?? []))
    if (!data || data.length < 200) break
  }
  const payments: InvoicePayment[] = []
  for (let offset=0; offset<rows.length; offset+=100) {
    payments.push(...await getAllPayments(rows.slice(offset,offset+100).map(row=>String(row.id)),summary))
  }
  const grouped = new Map<string, InvoicePayment[]>()
  for (const payment of payments) {
    if (!grouped.has(payment.invoice_id)) grouped.set(payment.invoice_id, [])
    grouped.get(payment.invoice_id)!.push(payment)
  }
  return rows.map(row => mapInvoice({ ...row, payments: grouped.get(String(row.id)) ?? [] }))
}

export async function getInvoice(id: string): Promise<Invoice | null> {
  const supabase = getSupabaseClient()
  const { data, error } = await supabase
    .from('invoices')
    .select('*, client:clients(*), project:projects(*), line_items:invoice_line_items(*), events:invoice_events(*), legacy_reviews:legacy_payment_reviews(id,action,evidence,original_paid_at,original_total,original_currency,created_at), time_links:invoice_time_links(time_entry_id,released_at)')
    .eq('id', id)
    .single()

  if (error) throw new Error('Could not load invoices. Please try again.')
  return data ? mapInvoice({ ...data, payments: await getAllPayments(id) }) : null
}

export type LegacyPaymentReviewInput = { action: 'reopen'; evidence: string } | {
  action: 'record_payment'; evidence: string; amount: number; paid_on: string; method: InvoicePayment['method']; reference: string
}

export async function reviewLegacyPayment(invoice: Pick<Invoice, 'id' | 'updated_at'>, input: LegacyPaymentReviewInput, requestId: string): Promise<void> {
  const { error } = await getSupabaseClient().rpc('review_legacy_payment', {
    p_id: requestId, p_invoice_id: invoice.id, p_expected_updated_at: invoice.updated_at, p_data: input,
  })
  if (error) throw recordError(error.code)
}

export async function getLegacyPaidInvoices(): Promise<Invoice[]> {
  return (await getInvoices({ status: 'PAID' })).filter(invoice => !invoice.payments?.length)
}


async function getAllPayments(invoiceId: string | string[], summary=false): Promise<InvoicePayment[]> {
  const rows: InvoicePayment[] = []
  let query = getSupabaseClient().from('invoice_payments').select(summary ? 'id,invoice_id,amount,paid_on,reversal:invoice_payment_reversals(id)' :
    'id,invoice_id,amount,paid_on,method,reference,created_at,reversal:invoice_payment_reversals(id,reason,created_at)').order('id')
  query = Array.isArray(invoiceId) ? query.in('invoice_id', invoiceId) : query.eq('invoice_id', invoiceId)
  for (let offset = 0; ; offset += 200) {
    const { data, error } = await query.range(offset, offset + 199)
    if (error) throw new Error('Could not load payments. Please try again.')
    rows.push(...(data ?? []) as unknown as InvoicePayment[])
    if (!data || data.length < 200) break
  }
  return rows
}

function workflowError(code?: string): Error & { code?: string } {
  const messages: Record<string, string> = {
    REQUEST_REJECTED: 'Check the invoice fields and current status. Reload before retrying.',
    'PT409': 'This record changed or the selected time is already reserved. Reload before retrying.',
    '23505': 'That invoice number or request already exists. Reload before retrying.',
    '42501': 'You do not have permission to make this change.',
    '22023': 'Check the invoice state, dates, amounts, and outstanding balance before retrying.',
    '22007': 'Check the invoice dates before retrying.',
    '22008': 'Check the invoice dates before retrying.',
    '22P02': 'Check the invoice fields before retrying.',
    '23514': 'Check the invoice amounts before retrying.',
  }
  return Object.assign(new RecordSaveError(messages[code ?? ''] ?? 'The change could not be confirmed. Retry the original request to check its status.', recordError(code).outcome), {
    code: code && messages[code] ? code : undefined,
  })
}

type LineInput = Omit<CreateInvoiceLineItemInput, 'invoice_id'>
export async function saveInvoiceDraft(id: string, input: CreateInvoiceInput, lines: LineInput[], expectedUpdatedAt?: string): Promise<string> {
  const { data, error } = await getSupabaseClient().rpc('save_invoice', {
    p_id: id,
    p_expected_updated_at: expectedUpdatedAt ?? null,
    p_data: {
      client_id: input.client_id, project_id: input.project_id ?? null,
      invoice_number: input.invoice_number || null, issue_date: input.issue_date.slice(0, 10),
      due_date: input.due_date.slice(0, 10), tax_rate: input.tax_rate,
      currency: input.currency, notes: input.notes ?? '',
    },
    p_lines: lines.map(({ description, quantity, rate }) => ({ description, quantity, rate })),
  })
  if (error) throw workflowError(error.code)
  return String(data)
}

export async function createInvoice(input: CreateInvoiceInput, lines: LineInput[]): Promise<Invoice> {
  const id = await saveInvoiceDraft(crypto.randomUUID(), input, lines)
  const invoice = await getInvoice(id)
  if (!invoice) throw new Error('Invoice saved. Reload the list to view it.')
  return invoice
}

export async function invoiceAction(invoice: Invoice, action: 'issue' | 'delete' | 'cancel', sender?: {name:string;email:string}): Promise<void> {
  if (action === 'issue') {
    if (!sender?.name.trim()) throw new Error('Enter a billing name.')
    const {error} = await getSupabaseClient().rpc('issue_with_sender', {
      p_id:invoice.id, p_expected_updated_at:invoice.updated_at, p_name:sender.name.trim(), p_email:sender.email.trim() || null
    })
    if (error) throw workflowError(error.code)
    return
  }
  const { error } = await getSupabaseClient().rpc('invoice_action', {
    p_id: invoice.id, p_action: action, p_expected_updated_at: invoice.updated_at,
  })
  if (error) throw workflowError(error.code)
}

export async function recordInvoicePayment(invoiceId: string, payment: Omit<InvoicePayment, 'invoice_id' | 'created_at'>): Promise<void> {
  const { error } = await getSupabaseClient().rpc('record_invoice_payment', {
    p_id: payment.id, p_invoice_id: invoiceId, p_amount: payment.amount,
    p_paid_on: payment.paid_on, p_method: payment.method, p_reference: payment.reference,
  })
  if (error) throw workflowError(error.code)
}

export async function reverseInvoicePayment(id: string, paymentId: string, reason: string): Promise<void> {
  const { error } = await getSupabaseClient().rpc('reverse_invoice_payment', { p_id: id, p_payment_id: paymentId, p_reason: reason })
  if (error) throw workflowError(error.code)
}

export async function createInvoiceFromTime(id: string, entryIds: string[], data: {
  project_id: string; client_id: string; issue_date: string; due_date: string; currency: string; tax_rate: number
}): Promise<string> {
  const { data: saved, error } = await getSupabaseClient().rpc('create_invoice_from_time', { p_id: id, p_entry_ids: entryIds, p_data: data })
  if (error) throw workflowError(error.code)
  return String(saved)
}
