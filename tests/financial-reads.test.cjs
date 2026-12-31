const {test} = require('node:test')
const assert = require('node:assert/strict')
const loadApp = require('./load-app.cjs')
const today='2031-01-31'
const row=n=>({
  priority:n===1?0:1,id:`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,kind:'expenses',
  label:'Sample',detail:'',amount:1,currency:'CAD',date:today,status:'DRAFT',receipt:false,
})

function harness(data,error=null) {
  const calls=[]
  const client={rpc(name,args){calls.push({name,...args});return Promise.resolve({data,error})}}
  const load=loadApp({'@/lib/supabase':{getSupabaseClient:()=>client}})
  return {calls,...load('src/services/record-search.service.ts'),...load('src/services/overview.service.ts')}
}

test('search uses the last visible record as its cursor and accepts exact-match rank zero',async()=>{
  const first=harness(Array.from({length:51},(_,i)=>row(i+1)))
  const filters={q:'Sample',currency:'CAD'}
  const page=await first.searchRecords(filters,today)
  assert.equal(first.calls.length,1)
  assert.equal(first.calls[0].p_query,'Sample')
  assert.equal(first.calls[0].p_after_id,null)
  assert.equal(page.records.length,50)
  assert.equal(page.next.id,row(50).id)
  const last=harness([row(51)])
  assert.equal((await last.searchRecords(filters,today,page.next)).next,undefined)
  assert.equal(last.calls[0].p_after_id,row(50).id)
  await last.searchRecords(filters,today,{...page.next,priority:0})
  assert.equal(last.calls[1].p_after_rank,0)
})

test('search rejects unexpected filters, malformed pages and oversized responses',async()=>{
  const h=harness([])
  for (const f of [{user_id:row(2).id},{q:'a'.repeat(101)},{kind:'private'},{end:'2031-02-30'}])
    await assert.rejects(h.searchRecords(f,today))
  assert.equal(h.calls.length,0)
  for (const data of [null,[row(1),row(1)],Array(52).fill(row(1)),[{...row(1),receipt_path:'hidden'}],[{...row(1),priority:5}]])
    await assert.rejects(harness(data).searchRecords({},today))
  await assert.rejects(harness([],{}).searchRecords({},today),/Search unavailable/)
})

test('overview rejects duplicate currencies, invalid amounts and unexpected financial fields',async()=>{
  const invoice={currency:'CAD',outstanding:35,received:15,overdueInvoices:1}
  const h=harness([invoice])
  assert.equal((await h.getOverviewInvoices(today))[0].outstanding,35)
  assert.deepEqual(h.calls,[{name:'overview_totals',p_domain:'invoices',p_today:today}])
  for (const rows of [[invoice,invoice],[{...invoice,received:NaN}],[{...invoice,notes:'hidden'}],null])
    await assert.rejects(harness(rows).getOverviewInvoices(today))
})

test('Render proxy accepts read RPCs only via POST and keeps report and review behind server routes',async t=>{
  const origin='https://app.example.invalid'
  const methods=[]
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    methods.push([new URL(url).pathname,options.method])
    return Response.json([])
  })
  const load=loadApp({'@/lib/platform/server':{
    privateDataOrigin:'http://127.0.0.1:3001',identityToken:async()=>'',requireIdentity:async()=>({id:row(1).id}),
    validateOrigin:(headers,mutating)=>{assert.equal(headers.get('origin'),origin);assert.equal(mutating,true)},
  }},{NEXT_PUBLIC_BACKEND:'render'})
  const route=load('src/app/api/data/[...path]/route.ts')
  function call(name,method) {
    const request=new Request(origin+'/api/data/rpc/'+name,{method,headers:{Origin:origin,'Content-Type':'application/json'},body:method==='POST'?'{}':undefined})
    return route[method](request,{params:Promise.resolve({path:['rpc',name]})})
  }
  for(const name of ['overview_totals','search_records']) {
    assert.equal((await call(name,'GET')).status,405)
    const response=await call(name,'POST')
    assert.equal(response.status,200)
    assert.equal(response.headers.get('cache-control'),'private, no-store')
  }
  for(const name of ['review_snapshot','report_snapshot'])assert.equal((await call(name,'POST')).status,404)
  assert.deepEqual(methods,[['/rpc/overview_totals','POST'],['/rpc/search_records','POST']])
})
