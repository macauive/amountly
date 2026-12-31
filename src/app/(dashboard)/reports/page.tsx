'use client'

import { useState, useEffect } from 'react'
import { useAuth } from '@/contexts/AuthContext'
import { useAppState } from '@/contexts/AppStateContext'
import { WorkspacePeriodReport } from '@/components/WorkspacePeriodReport'
import { Button } from '@/components/ui/button'
import { supportedReceiptCurrencies as currencies } from '@/lib/ai/receipt-contract'
import type { IncomeBasis } from '@/lib/reporting'
import { getExpenses } from '@/services/expenses.service'
import { getInvoices } from '@/services/invoices.service'
import { Capability } from '@/types/enums'
import type { Invoice, Expense, User } from '@/types/models'

export default function Reports() {
  const { user } = useAuth()
  const { hasCapability } = useAppState()
  if (!user || !hasCapability(Capability.exportTaxDocuments)) return <p className="p-6">Reports unavailable for this role.</p>
  return <Report key={[user.id,user.organization_id,user.role,user.account_type].join('/')} user={user}
    includeInvoices={hasCapability(Capability.viewInvoices)}/>
}

function Report({user, includeInvoices}:{user:User;includeInvoices:boolean}) {
  const [currency,setCurrency] = useState<string>(currencies.find(c=>c===user.preferences?.default_currency) ?? 'USD')
  const [basis,setBasis] = useState<IncomeBasis>(user.preferences?.accounting_basis==='accrual'?'accrual':'cash')
  const [attempt,retry] = useState(0)
  const [data,setData] = useState<{invoices:Invoice[];expenses:Expense[]}|null>(null)
  const [failed,setFailed] = useState(false)
  useEffect(()=>{
    let active=true
    setFailed(false)
    Promise.all([
      includeInvoices ? getInvoices({organizationId:user.organization_id,userId:user.id}) : [],
      getExpenses(),
    ]).then(([invoices,expenses])=>{if(active)setData({invoices,expenses})})
      .catch(()=>{if(active)setFailed(true)})
    return ()=>{active=false}
  },[user.id,user.organization_id,includeInvoices,attempt])
  return <div className="mx-auto max-w-5xl space-y-5 p-6">
    <h1 className="text-2xl font-semibold">Reports &amp; exports</h1>
    <div className="flex flex-wrap gap-4">
      <label className="grid gap-1 text-sm">Currency
        <select className="rounded-md border bg-card p-2" value={currency} onChange={event=>setCurrency(event.target.value)}>
          {currencies.map(c=><option key={c}>{c}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm">Income basis
        <select className="rounded-md border bg-card p-2" value={basis} onChange={event=>setBasis(event.target.value==='cash'?'cash':'accrual')}>
          <option value="cash">Payments received</option><option value="accrual">Invoices issued</option>
        </select>
      </label>
    </div>
    {failed ? <p role="alert">Records unavailable. <Button onClick={()=>retry(n=>n+1)}>Retry</Button></p>
      : data ? <WorkspacePeriodReport {...data} currency={currency} basis={basis} canExport/>
      : <p role="status">Loading records…</p>}
  </div>
}
