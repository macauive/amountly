'use client'
import { useSearchText } from '@/components/SearchScope'
import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useAuth } from '@/contexts/AuthContext'
import { format } from 'date-fns'
import { searchRecords, searchPageSize, type SearchCursor } from '@/services/record-search.service'
import { emptyRecordFilters, recordStatuses, recordStatusLabel, parseRecordFilters, recordsHref, sourceRecordHref, type RecordFilters } from '@/lib/record-search'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'

export default function RecordsPage() {
  const {user}=useAuth()
  if (!user) return null
  return <RecordResults key={`${user.id}:${user.organization_id}:${user.account_type}:${user.role}`} />
}
function RecordResults() {
  const router=useRouter(), params=useSearchParams()
  const [term,remember] = useSearchText()
  const queryString=params?.toString()??''
  const filters=useMemo(()=>{
    const active=new URLSearchParams(queryString)
    if(!active.has('q')) active.set('q',term)
    return parseRecordFilters(active)
  },[queryString,term])
  const form=filters??emptyRecordFilters
  const [error,setError]=useState('')
  const search=(next:RecordFilters)=>{if(next.start&&next.end&&next.start>next.end){setError('Choose a From date before the Through date.');return}setError('');remember(next.q);router.replace(recordsHref({...next,q:''}),{scroll:false})}
  return <section className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
    <div><h1 className="text-2xl font-bold">Find financial records</h1><p className="mt-1 text-sm text-muted-foreground">Search invoices, bills and expenses you can access. Open a result to inspect its source. No AI processing.</p></div>
    <form className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-3" key={queryString+term} onSubmit={e=>{e.preventDefault();const next=parseRecordFilters(new URLSearchParams([...new FormData(e.currentTarget)].map(([key,value])=>[key,String(value)])));if(next)search(next);else setError('Choose valid filters and a From date before the Through date.')}}>
      <label className="grid gap-1 text-sm sm:col-span-3">Search<input className="rounded-md border bg-background p-2" name="q" defaultValue={form.q} maxLength={100} placeholder="Merchant, invoice number, description or amount" /></label>
      <label className="grid gap-1 text-sm">From<input className="rounded-md border bg-background p-2" type="date" name="start" defaultValue={form.start}/></label>
      <label className="grid gap-1 text-sm">Through<input className="rounded-md border bg-background p-2" type="date" name="end" defaultValue={form.end}/></label>
      <label className="grid gap-1 text-sm">Record type<select className="rounded-md border bg-background p-2" name="kind" defaultValue={form.kind}>{[['all','All records'],['expenses','Expenses'],['invoices','Invoices'],['bills','Personal bills'],['vendor_bills','Supplier bills']].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
      <label className="grid gap-1 text-sm">Status<select className="rounded-md border bg-background p-2" name="status" defaultValue={form.status}><option value="all">All statuses</option>{recordStatuses.map(s=><option key={s} value={s}>{recordStatusLabel(s)}</option>)}</select></label>
      <label className="grid gap-1 text-sm">Receipt (expenses)<select className="rounded-md border bg-background p-2" name="receipt" defaultValue={form.receipt}>{[['all','Any'],['attached','Attached'],['missing','Missing receipt']].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
      <label className="grid gap-1 text-sm">Currency<select className="rounded-md border bg-background p-2" name="currency" defaultValue={form.currency}>
        <option value="all">All currencies</option>{[...new Set(['USD','EUR','GBP','CAD','AUD',form.currency])].filter(c=>c!=='all').map(c=><option key={c}>{c}</option>)}
      </select></label>
      <div className="flex items-end gap-2 sm:col-span-2"><Button type="submit">Search records</Button><Button type="button" variant="outline" onClick={()=>search(emptyRecordFilters)}>Clear filters</Button></div>
    </form>
    {filters && <div className="flex flex-wrap gap-2" aria-label="Active filters">{Object.entries(filters).filter(([k,v])=>v!==emptyRecordFilters[k as keyof RecordFilters]).map(([key,value])=><Button size="sm" variant="outline" key={key} onClick={()=>search({...filters,[key]:emptyRecordFilters[key as keyof RecordFilters]})} aria-label={`Remove ${key==='q'?'search':key} filter`}>{{currency:'Currency',q:'Search',start:'From',end:'Through',kind:'Type',status:'Status',receipt:'Receipt'}[key]}: {value} ×</Button>)}</div>}
    {!filters&&<p role="alert">This search link has invalid filters. Clear filters to choose a valid search.</p>}
    {error&&<p role="alert">{error}</p>}
    {filters && <SearchPage key={JSON.stringify(filters)} filters={filters} search={search}/>}
  </section>
}

function SearchPage({filters,search}:{filters:RecordFilters;search:(filters:RecordFilters)=>void}) {
  const [history,setHistory] = useState<SearchCursor[]>([])
  const [attempt,retry] = useState(0)
  const [page,setPage] = useState<Awaited<ReturnType<typeof searchRecords>> | null>(null)
  const [failed,setFailed] = useState(false)
  const [today] = useState(()=>format(new Date(),'yyyy-MM-dd'))
  const top = useRef<HTMLParagraphElement>(null)
  const moved = useRef(false)
  const cursor = history.at(-1)
  useEffect(()=>{
    if (page && moved.current) {
      moved.current=false
      top.current?.focus()
    }
  },[page])
  const scope=recordsHref({...filters,q:''})
  useEffect(()=>{
    const controller=new AbortController()
    searchRecords(filters,today,cursor,controller.signal).then(value=>{
      if (!controller.signal.aborted) setPage(value)
    }).catch(()=>{if(!controller.signal.aborted)setFailed(true)})
    return ()=>controller.abort()
  },[cursor,today,attempt,filters])
  if (failed) return <div role="alert">Could not load records. <Button variant="outline" onClick={()=>{setFailed(false);retry(n=>n+1)}}>Try again</Button></div>
  if (!page) return <p role="status">Loading accessible records…</p>
  const {records:results,next}=page
  const start=history.length*searchPageSize
  function move(cursors:SearchCursor[]) {
    moved.current=true
    setPage(null)
    setHistory(cursors)
  }
  const pagination = (start>0 || next) && <div className="flex gap-2">
    <Button variant="outline" disabled={!start} onClick={()=>move(history.slice(0,-1))}>Previous</Button>
    <Button variant="outline" disabled={!next} onClick={()=>next&&move([...history,next])}>Next</Button>
  </div>
  const range = results.length ? `Showing ${start+1}–${start+results.length}` : 'No more records'
  return <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" tabIndex={-1} ref={top} className="scroll-mt-24 text-sm text-muted-foreground">
          {start || next ? range : `${results.length} matching record${results.length===1?'':'s'}`}
          {' · '}Invoices use issue dates and bills use due dates.
        </p>
        {pagination && <nav aria-label="Search pages">{pagination}</nav>}
      </div>
      <ul className="space-y-3">{results.map(record=><li key={`${record.kind}:${record.id}`}><Card><CardContent className="flex flex-wrap items-center justify-between gap-3 p-4"><div className="min-w-0"><Link className="wrap-break-word font-semibold underline" href={sourceRecordHref(record,scope)}>{record.label}</Link><p className="wrap-break-word text-sm text-muted-foreground">{record.detail}</p><p className="mt-1 text-sm">{record.amount.toFixed(2)} {record.currency} · {record.date.slice(0,10)} · {recordStatusLabel(record.status)}</p></div><div className="flex flex-wrap gap-2"><Badge variant="secondary">{record.kind.replace('_',' ')}</Badge>{record.kind==='expenses'&&<Badge variant="outline">{record.receipt?'Receipt attached':'Missing receipt'}</Badge>}</div></CardContent></Card></li>)}</ul>
      {results.length>5 && pagination && <nav aria-label="More search pages" className="flex justify-end">{pagination}</nav>}
      {!results.length&&<div className="space-y-3 rounded-xl border p-5"><p>No records match this search and its filters.</p><Button variant="outline" onClick={()=>search({...emptyRecordFilters,q:filters.q})}>Search all records</Button></div>}
  </>
}
