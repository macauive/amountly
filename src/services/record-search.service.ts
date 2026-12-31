import { z } from 'zod/v3'
import { getSupabaseClient } from '@/lib/supabase'
import { recordFiltersSchema, recordKinds, searchRecordSchema, type RecordFilters } from '@/lib/record-search'

const cursorSchema = z.object({
  priority:z.union([z.literal(0),z.literal(1)]),date:z.string().date(),
  id:z.string().uuid(),kind:z.enum(recordKinds),
})
export type SearchCursor = z.infer<typeof cursorSchema>
export const searchPageSize = 50

export async function searchRecords(input:RecordFilters, today:string, after?:SearchCursor, signal?:AbortSignal) {
  const filters = recordFiltersSchema.parse(input)
  const cursor = cursorSchema.optional().parse(after)
  const request = getSupabaseClient().rpc('search_records',{
    p_query:filters.q, p_start:filters.start || null, p_end:filters.end || null, p_today:z.string().date().parse(today),
    p_currency:filters.currency, p_kind:filters.kind, p_status:filters.status, p_receipt:filters.receipt,
    p_after_rank:cursor?.priority ?? null, p_after_date:cursor?.date ?? null,
    p_after_id:cursor?.id ?? null, p_after_kind:cursor?.kind ?? null,
  })
  const {data,error} = await (signal ? request.abortSignal(signal) : request)
  if (error) throw new Error('Search unavailable')
  const rows = z.array(cursorSchema.passthrough()).max(searchPageSize+1).parse(data)
  const records = rows.map(({priority,...record})=>searchRecordSchema.parse(record))
  if (new Set(records.map(r=>`${r.kind}:${r.id}`)).size !== records.length) throw new Error('Duplicate search records')
  const next = rows.length > searchPageSize ? cursorSchema.parse(rows[searchPageSize-1]) : undefined
  return {records:records.slice(0,searchPageSize),next}
}
