'use client'
import { escapeCsvValue } from '@/lib/csv'
import { useDisplayDate } from '@/hooks/useDisplayDate'
import { WorkspacePeriodReport } from '@/components/WorkspacePeriodReport'
import { incomeRecords,expenseRecords,sumMoney,estimateFederalTax,estimateSETax,taxQuarters,supportedTaxYear,taxSources,type IncomeBasis } from '@/lib/reporting'

import { useState, useEffect, useRef } from 'react'
import { useAuth } from '@/contexts/AuthContext'
import { useAppState } from '@/contexts/AppStateContext'
import { getExpenses } from '@/services/expenses.service'
import { getInvoices } from '@/services/invoices.service'
import {
  getTaxFilings,
  createTaxFiling,
  updateTaxFiling,
  deleteTaxFiling,
  markTaxFilingFiled,
  seedQuarterlyEstimates,
} from '@/services/tax.service'
import type { Expense, Invoice, TaxFiling } from '@/types/models'
import {
  AccountType,
  Capability,
  InvoiceStatus,
  TaxFilingStatus,
  taxFilingStatusLabels,
} from '@/types/enums'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Plus,
  Calculator,
  Loader2,
  Trash2,
  Pencil,
  CheckCircle,
  AlertCircle,
  Clock,
  FileText,
  Download,
  CalendarClock,
  Wand2,
  DollarSign,
  TrendingUp,
  Receipt,
} from 'lucide-react'
import { toast } from 'sonner'
import { format, parseISO, differenceInCalendarDays, startOfDay, isWithinInterval, addDays } from 'date-fns'
import { useRouter } from 'next/navigation'

// ─── Helpers ──────────────────────────────────────────────────

const CURRENT_YEAR = new Date().getFullYear()

function formatCurrency(n: number) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n)
}

function getStatusVariant(status: TaxFilingStatus): 'default' | 'secondary' | 'outline' | 'destructive' {
  switch (status) {
    case TaxFilingStatus.filed:
    case TaxFilingStatus.accepted: return 'default'
    case TaxFilingStatus.inProgress: return 'secondary'
    case TaxFilingStatus.rejected: return 'destructive'
    default: return 'outline'
  }
}

function getDueBadge(dueDate: string, status: TaxFilingStatus) {
  if (status === TaxFilingStatus.filed || status === TaxFilingStatus.accepted) return null
  const days = differenceInCalendarDays(parseISO(dueDate), new Date())
  if (days < 0) return { label: `${Math.abs(days)}d overdue`, variant: 'destructive' as const }
  if (days <= 14) return { label: days===0?'Due today':`${days}d left`, variant: 'secondary' as const }
  return null
}

// US Tax brackets 2025 (single filer, approximate)
const FORM_TYPES = [
  '1040-ES', '1040', '1099-NEC', '1099-MISC', 'W-2',
  '941', '940', 'W-3', 'Sales Tax Return', 'State Return', 'Other',
]

type TaxReadinessItem = {
  id: string
  label: string
  detail: string
  done: boolean
  badge: string
  tone: 'ready' | 'watch' | 'action'
}

type TaxPrepReminder = {
  id: string
  title: string
  detail: string
  href: string
  badge: string
  tone: 'action' | 'watch' | 'ready'
}

type TaxPacketRow = {
  record_type: string
  date: string
  name: string
  category: string
  status: string
  amount: number | string
  notes: string
  currency: string
  basis: string
}

// ─── Quarter Cards ────────────────────────────────────────────

interface QuarterInfo {
  label: string
  period: string
  start: string
  end: string
  dueDate: string
  filing?: TaxFiling
}

function getQuarters(year:number):QuarterInfo[] { return taxQuarters(year) }

function downloadTaxPacketCsv(rows: TaxPacketRow[], filename: string) {
  const headers: (keyof TaxPacketRow)[] = ['record_type', 'date', 'name', 'category', 'status', 'amount', 'currency', 'basis', 'notes']
  const csv = [
    headers.join(','),
    ...rows.map(row => headers.map(header => escapeCsvValue(row[header])).join(',')),
  ].join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

// ─── Main Page ────────────────────────────────────────────────

export default function TaxPage() {
  const { user } = useAuth()
  return <TaxWorkspace key={`${user?.id ?? 'signed-out'}:${user?.organization_id ?? ''}:${user?.account_type ?? ''}:${user?.role ?? ''}`} />
}

function TaxWorkspace() {
  const displayDate = useDisplayDate()
  const router = useRouter()
  const { user } = useAuth()
  const { hasCapability } = useAppState()
  const mounted = useRef(false)
  const loadVersion = useRef(0)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; loadVersion.current += 1 }
  }, [])
  const [selectedYear,setSelectedYear]=useState(CURRENT_YEAR)
  const [reportCurrency,setReportCurrency]=useState('USD')
  const [basis,setBasis]=useState<IncomeBasis>('cash')
  useEffect(() => {
    const currency = user?.preferences?.default_currency
    if (typeof currency === 'string' && ['USD','EUR','GBP','CAD','AUD'].includes(currency)) setReportCurrency(currency)
    setBasis(user?.preferences?.accounting_basis === 'accrual' ? 'accrual' : 'cash')
  }, [user?.id])
  const formatReportCurrency=(amount:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:reportCurrency}).format(amount)

  const accountType = user?.account_type || AccountType.personal
  const showQuarters = accountType !== AccountType.personal && supportedTaxYear(selectedYear)
  const canEstimate = hasCapability(Capability.generateTaxEstimates) && accountType === AccountType.freelancer && reportCurrency === 'USD' && supportedTaxYear(selectedYear)
  const canExport = hasCapability(Capability.exportTaxDocuments)

  const [allFilings, setFilings] = useState<TaxFiling[]>([])
  const [allExpenses, setTaxExpenses] = useState<Expense[]>([])
  const [taxInvoices, setTaxInvoices] = useState<Invoice[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [seeding, setSeeding] = useState(false)

  // Form state
  const [dialogOpen, setDialogOpen] = useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [selectedFiling, setSelectedFiling] = useState<TaxFiling | null>(null)
  const [saving, setSaving] = useState(false)
  const [exportDialogOpen, setExportDialogOpen] = useState(false)

  const [formData, setFormData] = useState({
    name: '',
    form_type: '1040-ES',
    tax_period_start: `${selectedYear}-01-01`,
    tax_period_end: `${selectedYear}-12-31`,
    due_date: '',
    amount_due: '',
    amount_paid: '',
    notes: '',
  })

  // Tax estimator inputs
  const [grossIncome, setGrossIncome] = useState('')
  const [expenses, setExpenses] = useState('')

  const filings=allFilings.filter(filing=>(filing.tax_period_start||filing.due_date).slice(0,4)===String(selectedYear))
  const taxExpenses=expenseRecords(allExpenses,selectedYear,reportCurrency)
  useEffect(() => { if(user)void loadData() }, [user?.id,user?.organization_id])

  const loadData = async () => {
    if (!mounted.current || !user) return
    const version = ++loadVersion.current
    setLoading(true)
    setFilings([])
    setTaxExpenses([])
    setTaxInvoices([])
    try {
      setError(null)
      const [filingsData, expensesData, invoicesData] = await Promise.all([
        getTaxFilings(),
        getExpenses(),
        getInvoices({
          userId: user?.id,
          organizationId: user?.organization_id,
        }),
      ])
      if (!mounted.current || version !== loadVersion.current) return
      setFilings(filingsData)
      setTaxExpenses(expensesData)
      setTaxInvoices(invoicesData)
    } catch {
      if (!mounted.current || version !== loadVersion.current) return
      const msg = 'Could not load tax records. Check your access and try again.'
      setError(msg)
      toast.error(msg)
    } finally {
      if (mounted.current && version === loadVersion.current) setLoading(false)
    }
  }

  // ─── Handlers ────────────────────────────────────────────────

  const openCreate = () => {
    setSelectedFiling(null)
    setFormData({
      name: '',
      form_type: '1040-ES',
      tax_period_start: `${selectedYear}-01-01`,
      tax_period_end: `${selectedYear}-12-31`,
      due_date: format(new Date(), 'yyyy-MM-dd'),
      amount_due: '',
      amount_paid: '',
      notes: '',
    })
    setDialogOpen(true)
  }

  const openEdit = (filing: TaxFiling) => {
    setSelectedFiling(filing)
    setFormData({
      name: filing.name,
      form_type: filing.form_type,
      tax_period_start: filing.tax_period_start,
      tax_period_end: filing.tax_period_end,
      due_date: filing.due_date,
      amount_due: filing.amount_due?.toString() || '',
      amount_paid: filing.amount_paid?.toString() || '',
      notes: filing.notes || '',
    })
    setDialogOpen(true)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    try {
      const input = {
        name: formData.name,
        form_type: formData.form_type,
        tax_period_start: formData.tax_period_start,
        tax_period_end: formData.tax_period_end,
        due_date: formData.due_date,
        amount_due: formData.amount_due ? parseFloat(formData.amount_due) : null,
        amount_paid: formData.amount_paid ? parseFloat(formData.amount_paid) : null,
        notes: formData.notes || null,
      }
      if (selectedFiling) {
        await updateTaxFiling(selectedFiling.id, input, selectedFiling.updated_at)
        toast.success('Filing updated')
      } else {
        await createTaxFiling({ ...input, status: TaxFilingStatus.notStarted, user_id: user?.id!,
          organization_id: user?.account_type === AccountType.business ? user.organization_id ?? undefined : undefined })
        toast.success('Filing added')
      }
      setDialogOpen(false)
      loadData()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!selectedFiling) return
    try {
      await deleteTaxFiling(selectedFiling.id, selectedFiling.updated_at)
      toast.success('Filing deleted')
      setDeleteDialogOpen(false)
      loadData()
    } catch {
      toast.error('Failed to delete')
    }
  }

  const handleMarkFiled = async (filing: TaxFiling) => {
    try {
      await markTaxFilingFiled(filing.id, filing.updated_at)
      toast.success('Marked as filed')
      loadData()
    } catch {
      toast.error('Failed to update')
    }
  }

  const handleSeedQuarterly = async () => {
    if (!showQuarters) return
    if (!user) return
    setSeeding(true)
    try {
      await seedQuarterlyEstimates(selectedYear)
      toast.success(`${selectedYear} quarterly estimates added`)
      loadData()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to seed')
    } finally {
      setSeeding(false)
    }
  }

  const handleDownloadTaxPacket = () => {
    if (taxPacketRows.length === 0) {
      toast.error('No tax records to export')
      return
    }

    downloadTaxPacketCsv(taxPacketRows, `amountly-tax-packet-${selectedYear}.csv`)
    toast.success('Tax packet downloaded')
  }

  // ─── Computed ────────────────────────────────────────────────

  const quarters = showQuarters ? getQuarters(selectedYear) : []
  const quarterFilings = filings.filter(f => f.form_type === '1040-ES')

  // Prefer exact dates for legacy reminders and allow manual period matching.
  const quartersWithFilings = quarters.map(q => ({
    ...q,
    filing: quarterFilings.find(f => f.due_date === q.dueDate)
      ?? quarterFilings.find(f => f.tax_period_start === q.start && f.tax_period_end === q.end && !quarters.some(other=>other.dueDate===f.due_date)),
  }))

  const trackedQuarters = quartersWithFilings.filter(q => q.filing).length
  const hasQuarterlyFilings = trackedQuarters === 4

  const overdueFiled = filings.filter(
    f => differenceInCalendarDays(parseISO(f.due_date.slice(0,10)), new Date()) < 0 && f.status !== TaxFilingStatus.filed && f.status !== TaxFilingStatus.accepted
  )
  const dueThisMonth = filings.filter(
    f => isWithinInterval(parseISO(f.due_date), { start: startOfDay(new Date()), end: addDays(new Date(), 30) }) &&
      f.status !== TaxFilingStatus.filed && f.status !== TaxFilingStatus.accepted
  )

  // Tax estimator
  const netIncome = (parseFloat(grossIncome) || 0) - (parseFloat(expenses) || 0)
  const seTax = canEstimate ? estimateSETax(netIncome * 0.9235,selectedYear) : 0
  const seDeduction = seTax / 2
  const adjustedIncome = netIncome - seDeduction
  const federalTax = canEstimate ? estimateFederalTax(adjustedIncome,selectedYear) : 0
  const totalTax = federalTax + seTax
  const quarterlyPayment = totalTax / 4
  const hasEstimatorInputs = grossIncome.trim() !== '' && expenses.trim() !== ''
  const uncategorizedTaxExpenses = taxExpenses.filter(expense => !expense.category)
  const recentTaxExpenses = taxExpenses.filter((expense) => {
    const expenseDate = parseISO(expense.expense_date)
    return isWithinInterval(expenseDate, { start: addDays(new Date(), -45), end: new Date() })
  })
  const incomeRows=incomeRecords(taxInvoices,selectedYear,reportCurrency,basis)
  const taxExpenseTotal=sumMoney(taxExpenses)
  const taxIncomeTotal=sumMoney(incomeRows)
  const exportNotes = [
    'Expenses use their recorded expense date and have not been verified as deductible or paid. Review supporting documents.',
    `${basis === 'cash' ? 'Income includes unreversed payment events dated in this year; legacy paid flags without payment evidence are excluded.' : 'Income includes issued invoices dated in this year, whether or not paid.'} Currency: ${reportCurrency}.`,
  ]
  const exportWarnings = [
    ...(overdueFiled.length > 0 ? [`${overdueFiled.length} filing${overdueFiled.length === 1 ? '' : 's'} are overdue.`] : []),
    ...(uncategorizedTaxExpenses.length > 0 ? [`${uncategorizedTaxExpenses.length} expense${uncategorizedTaxExpenses.length === 1 ? '' : 's'} are missing categories.`] : []),
    ...(taxExpenses.length === 0 ? ['No expenses are included for this tax year.'] : []),
    ...(accountType !== AccountType.personal && incomeRows.length === 0 ? ['No income records match this year, currency, and basis.'] : []),
  ]
  const taxPacketRows: TaxPacketRow[] = [
    ...taxExpenses.map((expense) => ({
      currency:expense.currency, basis:'recorded_expense_date',
      record_type: 'expense',
      date: expense.expense_date,
      name: expense.merchant || expense.description || 'Expense',
      category: expense.category || 'Uncategorized',
      status: expense.status,
      amount: expense.amount,
      notes: expense.notes || '',
    })),
    ...incomeRows.map(row=>({record_type:basis==='cash'?'payment':'invoice',date:row.date,name:row.name,category:'Income',status:row.status,amount:row.amount,currency:row.currency,basis,notes:''})),
    ...filings.map((filing) => ({
      currency:'USD',basis:'filing_record',
      record_type: 'filing',
      date: filing.due_date,
      name: filing.name,
      category: filing.form_type,
      status: filing.status,
      amount: filing.amount_due ?? '',
      notes: filing.notes || '',
    })),
  ]

  const taxReadinessItems: TaxReadinessItem[] = [
    {
      id: 'deadlines',
      label: 'Tracked deadlines',
      detail: overdueFiled.length > 0
        ? `${overdueFiled.length} filing${overdueFiled.length === 1 ? '' : 's'} need attention before export.`
        : dueThisMonth.length > 0
          ? `${dueThisMonth.length} deadline${dueThisMonth.length === 1 ? '' : 's'} coming up in the next 30 days.`
          : 'No overdue or near-term filings are currently tracked.',
      done: !!filings.length && overdueFiled.length === 0 && dueThisMonth.length === 0,
      badge: !filings.length ? 'None tracked' : overdueFiled.length > 0 ? 'Action' : dueThisMonth.length > 0 ? 'Soon' : 'Ready',
      tone: !filings.length ? 'watch' : overdueFiled.length > 0 ? 'action' : dueThisMonth.length > 0 ? 'watch' : 'ready',
    },
    ...(showQuarters ? [{
      id: 'quarterly',
      label: `${selectedYear} quarterly filing coverage`,
      detail: `${trackedQuarters} of 4 periods tracked. Adding quarters preserves existing filings.`,
      done: hasQuarterlyFilings,
      badge: hasQuarterlyFilings ? 'Ready' : 'Add quarters',
      tone: hasQuarterlyFilings ? 'ready' : 'action',
    } satisfies TaxReadinessItem] : []),
    ...(canEstimate ? [{
      id: 'estimator',
      label: 'Estimator has income and expense inputs',
      detail: hasEstimatorInputs
        ? `Estimated quarterly payment is ${formatCurrency(Math.max(0, quarterlyPayment))}.`
        : 'Enter annual income and deductible expenses to get a rough tax planning number.',
      done: hasEstimatorInputs,
      badge: hasEstimatorInputs ? 'Estimated' : 'Needs inputs',
      tone: hasEstimatorInputs ? 'ready' : 'watch',
    } satisfies TaxReadinessItem] : []),
    ...(canExport ? [{
      id: 'export',
      label: 'Export checks',
      detail: exportWarnings.length ? exportWarnings.join(' ') : 'No outstanding export flags for this selection.',
      done: !exportWarnings.length,
      badge: exportWarnings.length ? 'Review' : 'Ready',
      tone: exportWarnings.length ? 'watch' : 'ready',
    } satisfies TaxReadinessItem] : []),
  ]

  const taxPrepReminders: TaxPrepReminder[] = [
    ...(uncategorizedTaxExpenses.length > 0 ? [{
      id: 'categorize-expenses',
      title: `${uncategorizedTaxExpenses.length} expense${uncategorizedTaxExpenses.length === 1 ? '' : 's'} need categories`,
      detail: 'Categorize them before export so deductible spending does not turn into a cleanup project.',
      href: '/expenses',
      badge: 'Action',
      tone: 'action',
    } satisfies TaxPrepReminder] : []),
    ...(taxExpenses.length === 0 ? [{
      id: 'missing-expenses',
      title: 'No expense records found for this tax year',
      detail: 'Add spending as it happens so Tax Prep has something useful to summarize.',
      href: '/expenses',
      badge: 'Start',
      tone: 'watch',
    } satisfies TaxPrepReminder] : []),
    ...(taxExpenses.length > 0 && recentTaxExpenses.length === 0 ? [{
      id: 'stale-expenses',
      title: 'Expense records look stale',
      detail: 'No expenses have been added in the last 45 days. Capture recent spending before estimating taxes.',
      href: '/expenses',
      badge: 'Review',
      tone: 'watch',
    } satisfies TaxPrepReminder] : []),
    ...(accountType !== AccountType.personal && incomeRows.length === 0 ? [{
      id: 'missing-income',
      title: 'No invoice income is ready for tax prep',
      detail: 'Review issued invoices and recorded payments for the selected year, currency, and income basis.',
      href: '/invoices',
      badge: 'Review',
      tone: 'watch',
    } satisfies TaxPrepReminder] : []),
  ]

  const visibleTaxPrepReminders = taxPrepReminders.length > 0
    ? taxPrepReminders
    : [{
        id: 'tax-ready',
        title: 'Tax prep records look current',
        detail: 'Expenses, income records, and filing deadlines are ready for a closer review.',
        href: '/tax',
        badge: 'Ready',
        tone: 'ready',
      } satisfies TaxPrepReminder]

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="p-6">
        <Card>
          <CardContent className="text-center py-12">
            <Calculator className="w-12 h-12 mx-auto mb-4 text-destructive opacity-50" />
            <p className="text-destructive font-medium">Error loading tax data</p>
            <p className="text-sm text-muted-foreground mt-2">{error}</p>
            <Button onClick={loadData} className="mt-4">Try Again</Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="p-6 space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold">Tax</h1>
          <p className="text-muted-foreground">
            {selectedYear} tax year · {accountType === AccountType.personal ? 'Personal' : accountType === AccountType.freelancer ? 'Self-employed' : 'Business'}
          </p>
        </div>
        <Button onClick={openCreate} className="gap-2">
          <Plus className="w-4 h-4" />
          Add Filing
        </Button>
      </div>

      <div className="flex flex-wrap items-end gap-4 rounded-lg border p-4">
        {!supportedTaxYear(selectedYear) && <p role="status" className="w-full">Records only for {selectedYear}. Estimates and automatic deadlines are awaiting review.</p>}
        <div><Label htmlFor="report-year">Tax year</Label><select id="report-year" className="block rounded border bg-background p-2" value={selectedYear} onChange={event=>setSelectedYear(Number(event.target.value))}>{Array.from({length:101},(_,i)=>2100-i).map(year=><option key={year}>{year}</option>)}</select></div>
        <div><Label htmlFor="report-currency">Currency</Label><select id="report-currency" className="block rounded border bg-background p-2" value={reportCurrency} onChange={event=>setReportCurrency(event.target.value)}>{['USD','EUR','GBP','CAD','AUD'].map(code=><option key={code}>{code}</option>)}</select></div>
        <div><Label htmlFor="report-basis">Income basis</Label><select id="report-basis" className="block rounded border bg-background p-2" value={basis} onChange={event=>setBasis(event.target.value as IncomeBasis)}><option value="cash">Cash received</option><option value="accrual">Accrual: issued invoices</option></select></div>
        <p className="w-full text-sm text-muted-foreground">Tax figures use calendar years; Workspace reports also support your saved fiscal period. Currencies are reported separately without conversion. Filing amounts and U.S. estimates are USD. <a className="underline" href={taxSources.irs} target="_blank" rel="noreferrer">IRS rates</a> · <a className="underline" href={taxSources.ssa} target="_blank" rel="noreferrer">SSA limits</a> · <a className="underline" href={taxSources.deadlines} target="_blank" rel="noreferrer">Federal deadlines</a>. Disaster relief and other exceptions may change deadlines.</p>
      </div>

      {/* Summary Cards */}
      <div className="record-summary grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Total Filings</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{filings.length}</div>
            <p className="text-xs text-muted-foreground">
              {filings.filter(f => f.status === TaxFilingStatus.filed || f.status === TaxFilingStatus.accepted).length} filed
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-destructive">Overdue</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-destructive">{overdueFiled.length}</div>
            <p className="text-xs text-muted-foreground">past due date</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Due Next 30 Days</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{dueThisMonth.length}</div>
            <p className="text-xs text-muted-foreground">upcoming deadlines</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Amount Due</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {formatCurrency(
                filings
                  .reduce((s, f) => s + Math.max(0, (f.amount_due ?? 0) - (f.amount_paid ?? 0)), 0)
              )}
            </div>
            <p className="text-xs text-muted-foreground">remaining after recorded payments</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-4">
            <div>
              <CardTitle className="text-base flex items-center gap-2">
                <Wand2 className="w-4 h-4" />
                Amountly Tax Readiness
              </CardTitle>
              <p className="text-sm text-muted-foreground mt-1">
                A plain-English check before you estimate, pay, or export. Estimates are planning aids, not tax advice.
              </p>
            </div>
            <Badge variant="outline" className="shrink-0">
              {taxReadinessItems.filter(item => item.done).length}/{taxReadinessItems.length} ready
            </Badge>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {taxReadinessItems.map((item) => (
              <div
                key={item.id}
                className="flex gap-3 rounded-lg border bg-muted/30 p-4"
              >
                {item.done ? (
                  <CheckCircle className="mt-0.5 h-5 w-5 shrink-0 text-green-600" />
                ) : (
                  <AlertCircle className={`mt-0.5 h-5 w-5 shrink-0 ${item.tone === 'action' ? 'text-destructive' : 'text-orange-500'}`} />
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-medium">{item.label}</p>
                    <Badge
                      variant={item.tone === 'action' ? 'destructive' : item.done ? 'default' : 'secondary'}
                      className="text-xs"
                    >
                      {item.badge}
                    </Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">{item.detail}</p>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Receipt className="w-4 h-4" />
            Tax Prep Reminders
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Amountly checks for missing or stale records that can make tax prep harder later.
          </p>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {visibleTaxPrepReminders.map((reminder) => (
              <div key={reminder.id} className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-medium">{reminder.title}</p>
                    <Badge variant={reminder.tone === 'action' ? 'destructive' : reminder.tone === 'ready' ? 'default' : 'secondary'}>
                      {reminder.badge}
                    </Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">{reminder.detail}</p>
                </div>
                {reminder.href !== '/tax' && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => router.push(reminder.href)}
                    className="shrink-0"
                  >
                    Review
                  </Button>
                )}
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {canExport && (
        <Card>
          <CardHeader>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <CardTitle className="text-base flex items-center gap-2">
                  <Download className="w-4 h-4" />
                  Tax Export Packet
                </CardTitle>
                <p className="text-sm text-muted-foreground mt-1">
                  Review the records Amountly will include before downloading a CSV for your tax workspace.
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => setExportDialogOpen(true)}
                className="shrink-0 gap-2"
              >
                <Download className="h-4 w-4" />
                Review export
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <div className="rounded-lg border bg-muted/30 p-3">
                <p className="text-xs text-muted-foreground">Expenses</p>
                <p className="text-xl font-semibold">{taxExpenses.length}</p>
                <p className="text-xs text-muted-foreground">{formatReportCurrency(taxExpenseTotal)}</p>
              </div>
              <div className="rounded-lg border bg-muted/30 p-3">
                <p className="text-xs text-muted-foreground">Income records</p>
                <p className="text-xl font-semibold">{incomeRows.length}</p>
                <p className="text-xs text-muted-foreground">{formatReportCurrency(taxIncomeTotal)}</p>
              </div>
              <div className="rounded-lg border bg-muted/30 p-3">
                <p className="text-xs text-muted-foreground">Filings</p>
                <p className="text-xl font-semibold">{filings.length}</p>
                <p className="text-xs text-muted-foreground">{overdueFiled.length} overdue</p>
              </div>
              <div className="rounded-lg border bg-muted/30 p-3">
                <p className="text-xs text-muted-foreground">Readiness</p>
                <p className="text-xl font-semibold">{exportWarnings.length === 0 ? 'Ready' : `${exportWarnings.length} flag${exportWarnings.length===1?'':'s'}`}</p>
                <p className="text-xs text-muted-foreground">review before filing</p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Main Tabs */}
      <Tabs key={`${selectedYear}-${reportCurrency}`} defaultValue={showQuarters ? 'quarterly' : 'filings'}>
        <TabsList className="flex-wrap h-auto gap-1">
          <TabsTrigger value="workspace">Workspace reports</TabsTrigger>
          {showQuarters && (
            <TabsTrigger value="quarterly" className="gap-2">
              <CalendarClock className="w-4 h-4" />
              Quarterly Estimates
            </TabsTrigger>
          )}
          <TabsTrigger value="filings" className="gap-2">
            <FileText className="w-4 h-4" />
            Filings & Deadlines
          </TabsTrigger>
          {canEstimate && (
            <TabsTrigger value="estimator" className="gap-2">
              <Calculator className="w-4 h-4" />
              Tax Estimator
            </TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="workspace" className="mt-4"><WorkspacePeriodReport invoices={taxInvoices} expenses={allExpenses} currency={reportCurrency} basis={basis} canExport={canExport} /></TabsContent>

        {/* ── Quarterly Estimates ── */}
        {showQuarters && (
          <TabsContent value="quarterly" className="mt-4 space-y-4">
            <div className="flex justify-between items-center">
              <div>
                <h2 className="font-semibold">{selectedYear} Quarterly Estimated Taxes</h2>
                <p className="text-sm text-muted-foreground">
                  Standard federal estimated-tax dates for individuals. Whether a payment is required depends on your tax situation.
                </p>
              </div>
              {!hasQuarterlyFilings && (
                <Button variant="outline" onClick={handleSeedQuarterly} disabled={seeding} className="gap-2">
                  {seeding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
                  Add {selectedYear} Quarters
                </Button>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
              {quartersWithFilings.map((quarter) => {
                const isPastDue = !!quarter.filing && differenceInCalendarDays(parseISO(quarter.dueDate), new Date()) < 0
                const daysLeft = differenceInCalendarDays(parseISO(quarter.dueDate), new Date())
                const isFiled = quarter.filing?.status === TaxFilingStatus.filed || quarter.filing?.status === TaxFilingStatus.accepted
                const isUrgent = !!quarter.filing && daysLeft >= 0 && daysLeft <= 14

                return (
                  <Card key={quarter.label} className={`relative ${isFiled ? 'border-green-200 dark:border-green-800' : isPastDue && !isFiled ? 'border-destructive/50' : isUrgent ? 'border-orange-200 dark:border-orange-800' : ''}`}>
                    <CardHeader className="pb-2">
                      <div className="flex justify-between items-start">
                        <div>
                          <CardTitle className="text-base">{quarter.label} {selectedYear}</CardTitle>
                          <p className="text-xs text-muted-foreground mt-0.5">{quarter.period}</p>
                        </div>
                        {isFiled ? (
                          <CheckCircle className="w-5 h-5 text-green-600" />
                        ) : isPastDue ? (
                          <AlertCircle className="w-5 h-5 text-destructive" />
                        ) : isUrgent ? (
                          <Clock className="w-5 h-5 text-orange-500" />
                        ) : null}
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">Due date</span>
                        <span className="font-medium">{displayDate(quarter.dueDate)}</span>
                      </div>
                      {!isFiled && (
                        <div className="flex justify-between text-sm">
                          <span className="text-muted-foreground">Status</span>
                          <span className={`font-medium ${isPastDue ? 'text-destructive' : isUrgent ? 'text-orange-500' : 'text-muted-foreground'}`}>
                            {!quarter.filing ? 'Not tracked' : isPastDue ? `${Math.abs(daysLeft)}d overdue` : daysLeft === 0 ? 'Due today' : `${daysLeft}d left`}
                          </span>
                        </div>
                      )}
                      {quarter.filing?.amount_due != null && (
                        <div className="flex justify-between text-sm">
                          <span className="text-muted-foreground">Amount due</span>
                          <span className="font-medium">{formatCurrency(quarter.filing.amount_due)}</span>
                        </div>
                      )}
                      {quarter.filing?.amount_paid != null && (
                        <div className="flex justify-between text-sm">
                          <span className="text-muted-foreground">Amount paid</span>
                          <span className="font-medium text-green-600">{formatCurrency(quarter.filing.amount_paid)}</span>
                        </div>
                      )}

                      <div className="pt-1">
                        {quarter.filing ? (
                          <div className="flex gap-2">
                            {!isFiled && (
                              <Button
                                size="sm"
                                className="flex-1 gap-1"
                                onClick={() => handleMarkFiled(quarter.filing!)}
                              >
                                <CheckCircle className="w-3 h-3" />
                                Mark filed
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="outline"
                              aria-label={`Edit ${quarter.label} filing`} onClick={() => openEdit(quarter.filing!)}
                            >
                              <Pencil className="w-3 h-3" />
                            </Button>
                          </div>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            className="w-full gap-1"
                            onClick={() => {
                              setFormData({
                                name: `${quarter.label} ${selectedYear} Estimated Tax`,
                                form_type: '1040-ES',
                                tax_period_start: quarter.start,
                                tax_period_end: quarter.end,
                                due_date: quarter.dueDate,
                                amount_due: '',
                                amount_paid: '',
                                notes: '',
                              })
                              setSelectedFiling(null)
                              setDialogOpen(true)
                            }}
                          >
                            <Plus className="w-3 h-3" />
                            Add filing
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                )
              })}
            </div>

          </TabsContent>
        )}

        {/* ── Filings & Deadlines ── */}
        <TabsContent value="filings" className="mt-4 space-y-4">
          {overdueFiled.length > 0 && (
            <div className="flex items-center gap-3 p-4 rounded-lg bg-destructive/10 border border-destructive/20">
              <AlertCircle className="w-5 h-5 text-destructive shrink-0" />
              <div>
                <p className="text-sm font-medium text-destructive">
                  {overdueFiled.length} overdue {overdueFiled.length === 1 ? 'filing' : 'filings'}
                </p>
                <p className="text-xs text-muted-foreground">
                  {overdueFiled.map(f => f.name).join(', ')}
                </p>
              </div>
            </div>
          )}

          {filings.length === 0 ? (
            <Card>
              <CardContent className="text-center py-12">
                <FileText className="w-12 h-12 mx-auto mb-4 text-muted-foreground opacity-50" />
                <p className="text-muted-foreground">No filings tracked yet</p>
                <p className="text-sm text-muted-foreground mb-4">Add tax deadlines to stay on top of your obligations</p>
                <div className="flex justify-center gap-2">
                  {showQuarters && (
                    <Button variant="outline" onClick={handleSeedQuarterly} disabled={seeding} className="gap-2">
                      {seeding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
                      Add {selectedYear} Quarters
                    </Button>
                  )}
                  <Button onClick={openCreate} className="gap-2">
                    <Plus className="w-4 h-4" />
                    Add Filing
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardContent className="pt-6">
                <Table className="mobile-records">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Filing</TableHead>
                      <TableHead>Form</TableHead>
                      <TableHead>Period</TableHead>
                      <TableHead>Due Date</TableHead>
                      <TableHead className="text-right">Amount Due</TableHead>
                      <TableHead className="text-right">Amount Paid</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filings.map((filing) => {
                      const dueBadge = getDueBadge(filing.due_date, filing.status)
                      return (
                        <TableRow key={filing.id}>
                          <TableCell data-label="Filing" className="font-medium">{filing.name}</TableCell>
                          <TableCell data-label="Form">
                            <Badge variant="outline" className="font-mono text-xs">{filing.form_type}</Badge>
                          </TableCell>
                          <TableCell data-label="Period" className="text-sm text-muted-foreground">
                            {filing.tax_period_start && filing.tax_period_end
                              ? `${format(parseISO(filing.tax_period_start), 'MMM d')} – ${displayDate(filing.tax_period_end)}`
                              : '—'}
                          </TableCell>
                          <TableCell data-label="Due Date">
                            <div className="flex flex-col">
                              <span>{displayDate(filing.due_date)}</span>
                              {dueBadge && (
                                <Badge variant={dueBadge.variant} className="text-xs w-fit mt-0.5">
                                  {dueBadge.label}
                                </Badge>
                              )}
                            </div>
                          </TableCell>
                          <TableCell data-label="Amount Due" className="text-right">
                            {filing.amount_due != null ? formatCurrency(filing.amount_due) : '—'}
                          </TableCell>
                          <TableCell data-label="Amount Paid" className="text-right">
                            {filing.amount_paid != null
                              ? <span className="text-green-600">{formatCurrency(filing.amount_paid)}</span>
                              : '—'}
                          </TableCell>
                          <TableCell data-label="Status">
                            <Badge variant={getStatusVariant(filing.status)}>
                              {taxFilingStatusLabels[filing.status]}
                            </Badge>
                          </TableCell>
                          <TableCell data-label="Actions" className="text-right">
                            {filing.status !== TaxFilingStatus.filed && filing.status !== TaxFilingStatus.accepted && (
                              <Button
                                variant="ghost"
                                size="icon"
                                title="Mark as Filed"
                                onClick={() => handleMarkFiled(filing)}
                              >
                                <CheckCircle className="w-4 h-4 text-green-600" />
                              </Button>
                            )}
                            <Button variant="ghost" size="icon" onClick={() => openEdit(filing)}>
                              <Pencil className="w-4 h-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => { setSelectedFiling(filing); setDeleteDialogOpen(true) }}
                            >
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* ── Tax Estimator ── */}
        {canEstimate && (
          <TabsContent value="estimator" className="mt-4 space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Inputs */}
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Income & Expense Inputs</CardTitle>
                  <p className="text-sm text-muted-foreground">
                    Illustrative {selectedYear} federal estimate for a single filer with self-employment income only. Excludes credits, QBI, state tax, other wages, capital gains, and additional Medicare tax. This is not a payment instruction.
                  </p>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-2">
                    <Label>Gross Income (Annual)</Label>
                    <div className="flex items-center gap-2">
                      <DollarSign className="w-4 h-4 text-muted-foreground" />
                      <Input
                        type="number"
                        step="100"
                        placeholder="0.00"
                        value={grossIncome}
                        onChange={(e) => setGrossIncome(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label>Business Expenses (Annual)</Label>
                    <div className="flex items-center gap-2">
                      <DollarSign className="w-4 h-4 text-muted-foreground" />
                      <Input
                        type="number"
                        step="100"
                        placeholder="0.00"
                        value={expenses}
                        onChange={(e) => setExpenses(e.target.value)}
                      />
                    </div>
                    <p className="text-xs text-muted-foreground">Include all deductible business expenses</p>
                  </div>
                </CardContent>
              </Card>

              {/* Results */}
              <Card>
                <CardHeader>
                  <CardTitle className="text-base flex items-center gap-2">
                    <TrendingUp className="w-4 h-4" />
                    Estimated Tax Liability
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex justify-between text-sm py-2 border-b">
                    <span className="text-muted-foreground">Gross Income</span>
                    <span className="font-medium">{formatCurrency(parseFloat(grossIncome) || 0)}</span>
                  </div>
                  <div className="flex justify-between text-sm py-2 border-b">
                    <span className="text-muted-foreground">Business Expenses</span>
                    <span className="font-medium text-green-600">− {formatCurrency(parseFloat(expenses) || 0)}</span>
                  </div>
                  <div className="flex justify-between text-sm py-2 border-b">
                    <span className="text-muted-foreground">Net Income</span>
                    <span className="font-medium">{formatCurrency(netIncome)}</span>
                  </div>
                  {canEstimate && (
                    <>
                      <div className="flex justify-between text-sm py-2 border-b">
                        <span className="text-muted-foreground">Self-Employment Tax (15.3%)</span>
                        <span className="font-medium">{formatCurrency(seTax)}</span>
                      </div>
                      <div className="flex justify-between text-sm py-2 border-b">
                        <span className="text-muted-foreground">SE Deduction (½ of SE tax)</span>
                        <span className="font-medium text-green-600">− {formatCurrency(seDeduction)}</span>
                      </div>
                    </>
                  )}
                  <div className="flex justify-between text-sm py-2 border-b">
                    <span className="text-muted-foreground">Est. Federal Income Tax</span>
                    <span className="font-medium">{formatCurrency(federalTax)}</span>
                  </div>
                  <div className="flex justify-between font-semibold text-base py-2 border-t-2">
                    <span>Total Estimated Tax</span>
                    <span className={totalTax > 0 ? 'text-orange-600' : ''}>{formatCurrency(totalTax)}</span>
                  </div>
                  {totalTax > 0 && (
                    <div className="p-3 rounded-lg bg-blue-50 dark:bg-blue-950 border border-blue-100 dark:border-blue-900">
                      <p className="text-sm font-medium">Quarterly payment</p>
                      <p className="text-2xl font-bold text-blue-600">{formatCurrency(quarterlyPayment)}</p>
                      <p className="text-xs text-muted-foreground">per quarter (Q1–Q4)</p>
                    </div>
                  )}
                  <p className="text-xs text-muted-foreground pt-2">
                    * Illustrative {selectedYear} single-filer estimate using a {formatCurrency(selectedYear === 2025 ? 15750 : 16100)} standard deduction. Excludes other wages, credits, QBI, state taxes, additional Medicare tax and retirement deductions.
                  </p>
                </CardContent>
              </Card>
            </div>
          </TabsContent>
        )}

      </Tabs>

      {/* ── Create/Edit Dialog ── */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{selectedFiling ? 'Edit Filing' : 'Add Filing'}</DialogTitle>
            <DialogDescription>Track a tax deadline or filing</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmit}>
            <div className="grid gap-4 py-4">
              <div className="space-y-2">
                <Label htmlFor="name">Name *</Label>
                <Input
                  id="name"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder={`e.g. Q1 ${selectedYear} Estimated Tax`}
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="form_type">Form Type *</Label>
                  <Select
                    value={formData.form_type}
                    onValueChange={(v) => setFormData({ ...formData, form_type: v })}
                  >
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {FORM_TYPES.map(f => <SelectItem key={f} value={f}>{f}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="due_date">Due Date *</Label>
                  <Input
                    id="due_date"
                    name="due_date"
                    type="date"
                    value={formData.due_date}
                    onChange={(e) => setFormData({ ...formData, due_date: e.target.value })}
                    required
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Period Start</Label>
                  <Input
                    type="date"
                    value={formData.tax_period_start}
                    onChange={(e) => setFormData({ ...formData, tax_period_start: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Period End</Label>
                  <Input
                    type="date"
                    value={formData.tax_period_end}
                    onChange={(e) => setFormData({ ...formData, tax_period_end: e.target.value })}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Amount Due</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={formData.amount_due}
                    onChange={(e) => setFormData({ ...formData, amount_due: e.target.value })}
                    placeholder="0.00"
                  />
                </div>
                <div className="space-y-2">
                  <Label>Amount Paid</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={formData.amount_paid}
                    onChange={(e) => setFormData({ ...formData, amount_paid: e.target.value })}
                    placeholder="0.00"
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label>Notes</Label>
                <Textarea
                  value={formData.notes}
                  onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                  rows={2}
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={saving}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {selectedFiling ? 'Save Changes' : 'Add Filing'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ── Delete ── */}
      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Filing</AlertDialogTitle>
            <AlertDialogDescription>
              Delete &quot;{selectedFiling?.name}&quot;? This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} className="bg-destructive text-destructive-foreground">
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Export Review ── */}
      <Dialog open={exportDialogOpen} onOpenChange={setExportDialogOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Review Tax Export Packet</DialogTitle>
            <DialogDescription>
              Download a CSV summary of tax-year records. Review with a tax professional before filing.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Expense total</p>
                <p className="text-lg font-semibold">{formatReportCurrency(taxExpenseTotal)}</p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Income total</p>
                <p className="text-lg font-semibold">{formatReportCurrency(taxIncomeTotal)}</p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">CSV rows</p>
                <p className="text-lg font-semibold">{taxPacketRows.length}</p>
              </div>
            </div>

            <div className="rounded-lg border bg-muted/30 p-4">
              <p className="text-sm font-medium">Included records</p>
              <div className="mt-3 grid grid-cols-1 gap-2 text-sm text-muted-foreground sm:grid-cols-3">
                <p>{taxExpenses.length} expenses</p>
                <p>{incomeRows.length} income rows</p>
                <p>{filings.length} filing deadlines</p>
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-sm font-medium">Review flags</p>
              {exportNotes.map(note => <p key={note}>{note}</p>)}
              {exportWarnings.length > 0 ? (
                <div className="space-y-2">
                  {exportWarnings.map((warning) => (
                    <div key={warning} className="flex items-start gap-2 rounded-lg border border-orange-200 bg-orange-50 p-3 text-sm text-orange-900 dark:border-orange-900 dark:bg-orange-950 dark:text-orange-100">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{warning}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="flex items-start gap-2 rounded-lg border bg-muted/30 p-3 text-sm text-muted-foreground">
                  <CheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-green-600" />
                  <span>No export blockers detected by Amountly.</span>
                </div>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setExportDialogOpen(false)}>
              Close
            </Button>
            <Button type="button" onClick={handleDownloadTaxPacket} className="gap-2">
              <Download className="h-4 w-4" />
              Download CSV
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
