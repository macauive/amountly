import { TaxFilingStatus } from '@/types/enums'
import { format } from 'date-fns'
import { getSupabaseClient } from '@/lib/supabase'
import type { TaxFiling, CreateTaxFilingInput, UpdateTaxFilingInput } from '@/types/models'

export async function getTaxFilings(): Promise<TaxFiling[]> {
  const supabase = getSupabaseClient()
  const rows: TaxFiling[] = []
  for (let offset = 0; ; offset += 200) {
    const { data, error } = await supabase.from('tax_filings').select('*')
      .order('due_date').order('id').range(offset, offset + 199)
    if (error) throw new Error('Could not load filing reminders.')
    rows.push(...(data ?? []) as TaxFiling[])
    if (!data || data.length < 200) return rows
  }
}

export async function createTaxFiling(input: CreateTaxFilingInput): Promise<TaxFiling> {
  const supabase = getSupabaseClient()
  const { data, error } = await supabase
    .from('tax_filings')
    .insert(input)
    .select()
    .single()

  if (error) throw new Error('Filing could not be saved. Refresh and check for changes.')
  return data as TaxFiling
}

export async function updateTaxFiling(id: string, input: UpdateTaxFilingInput, version: string): Promise<TaxFiling> {
  const supabase = getSupabaseClient()
  const { data, error } = await supabase
    .from('tax_filings')
    .update(input)
    .eq('id', id)
    .eq('updated_at', version)
    .select()
    .single()

  if (error) throw new Error('Filing could not be saved. Refresh and check for changes.')
  return data as TaxFiling
}

export async function deleteTaxFiling(id: string, version: string): Promise<void> {
  const supabase = getSupabaseClient()
  const { error } = await supabase
    .from('tax_filings')
    .delete()
    .eq('id', id)
    .eq('updated_at', version).select('id').single()

  if (error) throw new Error('Filing could not be saved. Refresh and check for changes.')
}

export async function markTaxFilingFiled(id: string, version: string): Promise<TaxFiling> {
  return updateTaxFiling(id, {
    status: TaxFilingStatus.filed,
    filed_date: format(new Date(), 'yyyy-MM-dd'),
  }, version)
}

// Seed standard quarterly estimated tax deadlines for the current year
export async function seedQuarterlyEstimates(year: number): Promise<void> {
  const { error } = await getSupabaseClient().rpc('seed_quarterly_estimates', { p_year: year })
  if (error) throw new Error('Could not add filing reminders. Reload before retrying.')
}
