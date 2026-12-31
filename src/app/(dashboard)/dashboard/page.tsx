'use client'

import { useEffect, useState } from 'react'
import { format } from 'date-fns'
import Link from 'next/link'
import { ArrowUpRight, Plus, Receipt, Sparkles } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { useAppState } from '@/contexts/AppStateContext'
import { CaptureDraftInbox } from '@/components/CaptureDraftInbox'
import { Button } from '@/components/ui/button'
import { getOverviewExpenses,getOverviewBills } from '@/services/overview.service'
import { getOverviewInvoices } from '@/services/invoices.service'
import type { BillSummary,ExpenseSummary } from '@/lib/overview'
import { getDashboardAiInsights } from '@/lib/dashboard-ai'
import { billMode, overview } from '@/lib/overview'
import { expenseHref, expenseNeedsReview, receiptUploadHref } from '@/lib/expense-navigation'
import { formatDateOnly } from '@/lib/date-format'
import { Capability } from '@/types/enums'
import type { Invoice, User } from '@/types/models'

type Result<T> = { rows: T[], status: 'loading' | 'ready' | 'error' }

function useSource<T>(enabled: boolean, fetchRows: () => Promise<T[]>) {
  const [result, setResult] = useState<Result<T>>({ rows: [], status: enabled ? 'loading' : 'ready' })
  const [attempt, retry] = useState(0)
  // The parent is keyed by the authenticated workspace and permissions.
  useEffect(() => {
    if (!enabled) return
    let current = true
    fetchRows().then(rows => {
      if (current) setResult({ rows, status: 'ready' })
    }).catch(() => {
      if (current) setResult({ rows: [], status: 'error' })
    })
    return () => { current = false }
  }, [enabled, attempt])
  return { ...result, retry: () => { setResult({rows: [], status:'loading'}); retry(n => n + 1) } }
}

export default function Dashboard() {
  const { user } = useAuth()
  if (!user) return null
  return <Overview key={[user.id,user.account_type,user.organization_id,user.role].join('/')} user={user} />
}

function Overview({user}: {user: User}) {
  const { hasCapability: can } = useAppState()
  const mode = billMode(user.account_type, can)
  const work = user.account_type !== 'personal'
  const solo = user.account_type === 'freelancer'
  const showInvoices = work && can(Capability.viewInvoices)
  const showExpenses = can(Capability.viewOwnExpenses)
  const expenses = useSource<ExpenseSummary>(showExpenses, getOverviewExpenses)
  const invoices = useSource<Invoice>(showInvoices, () => getOverviewInvoices({organizationId:user.organization_id, userId:user.id}))
  const bills = useSource<BillSummary>(!!mode, () => getOverviewBills(mode))
  const [choice, choose] = useState('')
  const currencies = [...new Set([...invoices.rows, ...expenses.rows, ...bills.rows].map(r => r.currency))].sort()
  const saved = String(user.preferences?.default_currency ?? 'USD')
  const currency = choice || (currencies.includes(saved) ? saved : currencies[0] ?? 'USD')
  const now = new Date()
  const period = format(now,'yyyy-MM')
  const totals = overview(period,currency,expenses.rows,invoices.rows,bills.rows,now)
  const money = (n:number, status:Result<unknown>['status']) => status === 'loading' ? 'Loading…' : status === 'error'
    ? 'Unavailable' : new Intl.NumberFormat('en-US',{style:'currency', currency, currencyDisplay:'code'}).format(n)
  const metrics = [
    ...(showInvoices ? [
      {label:'Payments received', amount: totals.received, source:invoices, href:`/invoices?currency=${currency}`, date:format(now,'MMMM yyyy')},
      {label:'Outstanding', amount: totals.outstanding, source:invoices, href:`/invoices?action=payment&currency=${currency}`, date:'All open invoices'},
    ] : []),
    ...(showExpenses ? [{label:'Expenses', amount: totals.spending, source:expenses, href:'/expenses', date:format(now,'MMMM yyyy')}] : []),
    ...(mode ? [{label:'Bills to pay', amount: totals.payable, source:bills, href:`/bills?currency=${currency}`, date:'All open bills'}] : []),
  ]
  const reviewCount = solo ? expenses.rows.filter(e=>e.user_id===user.id && expenseNeedsReview(e)).length : expenses.rows.filter(e=>e.status==='DRAFT').length
  const actions = [
    ...(reviewCount && work ? [{href:solo ? '/expenses?review=needs-review' : '/expenses?status=DRAFT',
      title:`${reviewCount} expense${reviewCount===1?'':'s'} to review`, hint:'All currencies'}] : []),
    ...(totals.overdueInvoices ? [{href:`/invoices?status=OVERDUE&currency=${currency}`,title:`${totals.overdueInvoices} overdue invoice${totals.overdueInvoices===1?"":"s"}`,hint:currency}] : []),
    ...(totals.overdueBills ? [{href:`/bills?status=overdue&currency=${currency}`,title:`${totals.overdueBills} overdue bill${totals.overdueBills===1?"":"s"}`,hint:currency}] : []),
  ]
  const ready = metrics.every(m => m.source.status === 'ready')
  const recent = expenses.rows.filter(e=>e.currency===currency).sort((a,b)=>b.expense_date.localeCompare(a.expense_date)).slice(0,5)
  return <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6 lg:p-8">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="text-sm text-muted-foreground">{format(now,'EEEE, MMMM d')}</p>
        <h1 className="text-3xl font-semibold tracking-tight">Overview</h1></div>
      <div className="flex flex-wrap items-center gap-2">
        {currencies.length > 1 && <select aria-label="Display currency" value={currency} className="h-9 rounded-md border bg-card px-2 text-sm" onChange={e=>choose(e.target.value)}>
          {currencies.map(c=><option key={c}>{c}</option>)}</select>}
        {showExpenses && can(Capability.submitExpenses) && <Button asChild variant={work?'outline':'default'}><Link href={work?receiptUploadHref:'/expenses?action=new'}><Receipt/>{work?'Upload a receipt':'Add expense'}</Link></Button>}
        {showInvoices && can(Capability.createInvoices) && <Button asChild><Link href="/invoices?action=new"><Plus/>New invoice</Link></Button>}
      </div>
    </header>
    {([['Expenses',expenses],['Invoices',invoices],['Bills',bills]] as const).map(([name,source])=>source.status==='error' &&
      <div role="alert" className="flex items-center justify-between rounded-lg border border-destructive p-3" key={name}>
        {name} unavailable. <Button variant="outline" onClick={source.retry}>Retry {name.toLowerCase()}</Button></div>)}
    <section aria-label="Balances" className="grid overflow-hidden rounded-xl border bg-card sm:grid-flow-col sm:auto-cols-fr">
      {metrics.map(m=><Link key={m.label} href={m.href} className="flex items-center justify-between gap-1 border-b px-4 py-3 last:border-0 hover:bg-muted sm:block sm:border-r sm:border-b-0 sm:p-5">
        <div className="text-sm text-muted-foreground">{m.label}<span className="block text-xs sm:hidden">{m.date}</span></div>
        <strong className="block break-words text-right font-semibold tracking-tight tabular-nums sm:my-2 sm:text-left sm:text-xl lg:text-2xl">{money(m.amount,m.source.status)}</strong>
        <span className="hidden text-xs text-muted-foreground sm:block">{m.date}</span>
      </Link>)}
    </section>
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
      <section className="rounded-xl border bg-card p-5 lg:col-start-2 lg:row-start-1">
        <h2 className="mb-2 text-lg font-semibold">Needs attention</h2>
        {actions.map(a=><Link key={a.href} href={a.href} className="flex items-center justify-between gap-4 border-t py-4 text-sm hover:underline">
          <span>{a.title}<small className="block text-muted-foreground">{a.hint}</small></span><ArrowUpRight size={16}/></Link>)}
        {work && showExpenses && <CaptureDraftInbox compact/>}
        {!ready && <p role="status" className="text-sm text-muted-foreground">Some records are unavailable or still loading.</p>}
        {ready && !actions.length && <p className="text-sm text-muted-foreground">No overdue items or pending reviews in this view.</p>}
      </section>
      {showExpenses && <section className="rounded-xl border bg-card p-5 lg:col-start-1 lg:row-span-2 lg:row-start-1">
        <div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-semibold">Recent expenses</h2><Link className="text-sm underline" href="/expenses">View all</Link></div>
        {recent.map(e=><Link key={e.id} href={expenseHref(e.id)} className="flex items-center justify-between gap-4 border-t py-3 text-sm hover:underline">
          <span className="min-w-0 truncate">{e.merchant || e.description || 'Expense'}
            <span className="block text-xs text-muted-foreground">{formatDateOnly(e.expense_date)} · {solo && e.reviewed_at ? 'Reviewed' : e.status.toLowerCase()}</span></span>
          <span className="shrink-0 font-medium tabular-nums">{money(e.amount,'ready')}</span>
        </Link>)}
        {!recent.length && <p className="py-4 text-sm text-muted-foreground">{expenses.status==='ready'?'No expenses recorded in this currency.':expenses.status==='error'?'Expenses unavailable.':'Loading expenses…'}</p>}
      </section>}
      {ready && showExpenses && currencies.length>0 && <Explanation key={currency+period} {...{currency,period,totals,showInvoices}} showBills={!!mode}/>}
    </div>
  </div>
}

function Explanation({currency,period,totals,showInvoices,showBills}: {
  currency:string; period:string; totals:ReturnType<typeof overview>; showInvoices:boolean; showBills:boolean
}) {
  const [response,setResponse] = useState('')
  const [pending,setPending] = useState(false)
  async function explain() {
    setPending(true)
    try {
      const {monthlySummary} = await getDashboardAiInsights(period,currency,totals,showInvoices,showBills)
      setResponse(monthlySummary.body)
    } catch { setResponse('Summary unavailable. Your records are unchanged.') }
    finally { setPending(false) }
  }
  return <section className="rounded-xl border p-5 text-sm">
    <p className="mb-3 text-muted-foreground">Share {period} totals, current balances and overdue and missing receipt counts in {currency} with OpenAI. Names, notes and documents stay private.</p>
    <Button variant="outline" disabled={pending} onClick={explain}><Sparkles/>{pending?'Preparing…':'Explain this month'}</Button>
    <p role="status" className="mt-2">{response}</p>
  </section>
}
