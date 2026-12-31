'use client'
import { useState } from 'react'
import { useSearchText } from '@/components/SearchScope'
import { useRouter, useSearchParams } from 'next/navigation'
import { parseRecordFilters, recordFilterParams, emptyRecordFilters, recordStatusLabel, type SearchRecord, filterRecords } from '@/lib/record-search'
import { Button } from '@/components/ui/button'

export function useRecordListFilters<T>(rows: readonly T[], map: (row:T)=>SearchRecord) {
  const params=useSearchParams()
  const [term]=useSearchText()
  const active=new URLSearchParams(params?.toString()??'')
  if(!active.has('q') && !active.has('currency') && !active.has('action')) active.set('q',term)
  const filters=parseRecordFilters(active)
  let entries: {row:T;record:SearchRecord}[]
  try{entries=rows.map(row=>({row,record:map(row)}))}catch{return{rows:[] as T[],invalid:true}}
  const matches=new Set(filterRecords(entries.map(entry=>entry.record),filters).map(record=>record.id))
  return{rows:entries.filter(entry=>matches.has(entry.record.id)).map(entry=>entry.row),invalid:false}
}
export function RecordListFilters({statuses,invalid=false}:{statuses:readonly string[];invalid?:boolean}) {
  const params=useSearchParams(),router=useRouter()
  const [term,remember]=useSearchText()
  const [rangeError,setRangeError]=useState(false)
  const active=new URLSearchParams(params?.toString()??'')
  if(!active.has('q') && !active.has('currency') && !active.has('action')) active.set('q',term)
  const current=parseRecordFilters(active)
  return <details className="rounded-xl border bg-card p-4" open={!!current && Object.values(current).some(v=>v && v!=='all') || invalid || !current || undefined}>
    <summary className="cursor-pointer text-sm font-medium">Search and filter records</summary>
    <form className="mt-3 space-y-3" onSubmit={e=>{
    e.preventDefault();const data=new FormData(e.currentTarget)
    const next=parseRecordFilters(new URLSearchParams({q:String(data.get('q')??''),start:String(data.get('start')??''),end:String(data.get('end')??''),status:String(data.get('status')??'all')}))
    setRangeError(!next)
    if (!next) return
    remember(next.q)
    const query=recordFilterParams({...next,q:''})
    if(params?.get('returnTo'))query.set('returnTo',params.get('returnTo')!)
    router.replace(`${window.location.pathname}${query.size?'?'+query:''}`,{scroll:false})
  }}>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" key={params?.toString()+term}>
      <label className="grid gap-1 text-sm">Search<input name="q" className="rounded border bg-background p-2" maxLength={100} defaultValue={current?.q??''} placeholder="Name, number or amount"/></label>
      <label className="grid gap-1 text-sm">From<input name="start" type="date" className="rounded border bg-background p-2" defaultValue={current?.start??''}/></label>
      <label className="grid gap-1 text-sm">Through<input name="end" type="date" className="rounded border bg-background p-2" defaultValue={current?.end??''}/></label>
      <label className="grid gap-1 text-sm">Status<select name="status" className="rounded border bg-background p-2" defaultValue={current?.status??'all'}><option value="all">All statuses</option>{statuses.map(s=><option key={s} value={s}>{recordStatusLabel(s)}</option>)}</select></label>
    </div>
    <div className="flex flex-wrap gap-2"><Button size="sm" type="submit">Filter records</Button><Button size="sm" type="button" variant="ghost" onClick={()=>{remember('');setRangeError(false);router.replace(window.location.pathname,{scroll:false})}}>Clear filters</Button></div>
    {rangeError && <p role="alert" className="text-destructive">Choose a start date on or before the end date. Previous results are still shown.</p>}
    {invalid&&<p role="alert">Some records could not be validated. This list is unavailable; reload and try again.</p>}
    {!current&&<p role="alert">These filters are invalid. Clear filters to search again.</p>}
    {current&&<p className="text-sm text-muted-foreground">{Object.entries(current).filter(([key,value])=>value!==emptyRecordFilters[key as keyof typeof current]).map(([key,value])=>`${key}: ${value}`).join(' · ')||'All records'} · Summary totals include all records.</p>}
  </form></details>
}
