import { getBrowserClient } from '@/lib/platform/browser'
import type { Expense, CreateExpenseInput, UpdateExpenseInput } from '@/types/models'
import { recordError } from '@/services/review.service'

export interface ExpenseFilters {
  startDate?: string
  endDate?: string
  category?: string
  status?: string
  projectId?: string
}

export async function getExpenses(filters?: ExpenseFilters): Promise<Expense[]> {
  const db = getBrowserClient()
  let query = db
    .from('expenses')
    .select('*, project:projects(*)')
    .is('archived_at', null)
    .order('expense_date', { ascending: false })

  if (filters?.startDate) {
    query = query.gte('expense_date', `${filters.startDate}T00:00:00Z`)
  }
  if (filters?.endDate) {
    query = query.lt('expense_date', new Date(Date.parse(`${filters.endDate}T00:00:00Z`) + 86400000).toISOString())
  }
  if (filters?.category) {
    query = query.eq('category', filters.category)
  }
  if (filters?.status) {
    query = query.eq('status', filters.status)
  }
  if (filters?.projectId) {
    query = query.eq('project_id', filters.projectId)
  }

  const rows: Expense[] = []
  for(let offset=0; ; offset+=200) {
    const {data,error}=await query.order('id').range(offset,offset+199)
    if(error) throw new Error('Could not load expenses.')
    rows.push(...(data ?? []) as Expense[])
    if(!data || data.length<200) return rows
  }
}

export async function getExpense(id: string): Promise<Expense | null> {
  const db = getBrowserClient()
  const { data, error } = await db
    .from('expenses')
    .select('*, project:projects(*)')
    .eq('id', id)
    .single()

  if (error) throw recordError(error.code)
  return data as Expense
}

export async function createExpense(input: CreateExpenseInput, requestId = crypto.randomUUID()): Promise<Expense> {
  const db = getBrowserClient()
  const { error } = await db.rpc('create_money_record', { p_kind: 'expenses', p_id: requestId, p_data: input })
  if (error) throw recordError(error.code)
  const { data, error: readError } = await db.from('expenses').select('*').eq('id', requestId).single()
  if (readError) throw recordError()
  return data as Expense
}

export async function updateExpense(id: string, input: UpdateExpenseInput, expectedUpdatedAt: string): Promise<Expense> {
  const db = getBrowserClient()
  const { data, error } = await db
    .from('expenses')
    .update(input)
    .eq('id', id)
    .eq('updated_at', expectedUpdatedAt)
    .select()
    .single()

  if (error) throw recordError(error.code)
  return data as Expense
}

export async function archiveExpense(id: string, expectedUpdatedAt: string): Promise<void> {
  const db = getBrowserClient()
  const { error } = await db
    .from('expenses')
    .update({ archived_at: new Date().toISOString() })
    .eq('id', id)
    .eq('updated_at', expectedUpdatedAt)
    .select('id').single()

  if (error) throw recordError(error.code)
}

// Retain an idempotency key only while the selected File is live.
const uploadIds = new WeakMap<File,string>()
export async function uploadReceipt(file: File, capture?: { id: string; revision: number }): Promise<string> {
  const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
  const maxBytes = 10 * 1024 * 1024

  if (!allowedTypes.has(file.type)) {
    throw new Error('Receipt must be a JPEG, PNG, WebP, or PDF file')
  }

  if (file.size > maxBytes) {
    throw new Error('Receipt must be smaller than 10 MB')
  }

  const id = uploadIds.get(file) ?? crypto.randomUUID()
  uploadIds.set(file,id)
  const headers: Record<string,string> = { 'Content-Type': file.type, 'x-upload-id':id }
  if (capture && capture.revision > 0) { headers['x-capture-id'] = capture.id; headers['x-capture-revision'] = String(capture.revision) }
  const response = await fetch('/api/receipts/upload', { method: 'PUT', headers, body: file })
  if (!response.ok) throw new Error(response.status === 413 ? 'Receipt storage is full. Contact support before uploading more files.' : response.status === 409 ? 'This capture changed. Reopen it before saving.' : 'Could not upload the receipt. Try again.')
  const data = await response.json()
  if (typeof data.path !== 'string' || !/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/.test(data.path)) throw new Error('Invalid receipt response.')
  return data.path
}

export async function getReceiptUrl(expense: Expense): Promise<string> {
  const path = expense.receipt_path
  if (!path || !/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/.test(path)) throw new Error('No valid receipt is attached.')
  return `/api/receipts/${path}`
}
