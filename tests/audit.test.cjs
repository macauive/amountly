const { test } = require('node:test')
const assert = require('node:assert/strict')
const app = require('./load-app.cjs')()
const { draftTotals } = app('src/lib/draft-totals.ts')

test('priced lines cannot disappear and each product rounds before tax', () => {
  const item = {description:'Example',quantity:0.5,rate:2.01}
  assert.match(draftTotals([item,{...item,description:' '}],0).error,/line 2/)
  assert.equal(draftTotals([item,item],10).total,2.22)
  assert.match(draftTotals(Array(101).fill(item),0).error,/100 lines/)
  for (const quantity of [0, -1, NaN, 1.001, Infinity]) assert.ok(draftTotals([{...item,quantity}],0).error)
})

test('overview keeps currencies, partial balances, receipts and reviewed drafts distinct', () => {
  const {overview} = app('src/lib/overview.ts')
  const e = {currency:'EUR',amount:30,status:'DRAFT',expense_date:'2026-12-01',reviewed_at:'yes'}
  const payment = {amount:15,paid_on:'2026-12-22'}
  const i = {currency:'EUR',status:'OVERDUE',total:50,balance_due:35,payments:[payment,{...payment,reversal:{}}]}
  const result = overview('2026-12','EUR',[e,{...e,currency:'USD'},{...e,status:'REJECTED',reviewed_at:null}],[i,{...i,currency:'USD'}],[])
  assert.equal(result.received,15)
  assert.equal(result.outstanding,35)
  assert.equal(result.spending,30)
  assert.equal(result.review,1)
})

test('reminders use only the verified open balance and refuse a fully paid invoice', async()=>{
  const {draftInvoiceReminder}=app('src/lib/invoice-ai.ts')
  const invoice={invoice_number:'DEMO',client:{name:'Studio'},status:'SENT',currency:'EUR',total:300,balance_due:90,due_date:'2026-12-10'}
  const {body}=await draftInvoiceReminder(invoice)
  assert.match(body,/EUR\s90.00/)
  assert.doesNotMatch(body,/300/)
  assert.match(body,/2026-12-10/)
  await assert.rejects(draftInvoiceReminder({...invoice,balance_due:0}))
})

test('paged lists return all 501 records and fail closed on a missing page',async()=>{
  const {readPages}=app('src/services/read-pages.ts')
  const rows=Array.from({length:501},(_,id)=>id)
  const result=await readPages({range:(start,end)=>({data:rows.slice(start,end+1)})})
  assert.equal(result.length,501)
  await assert.rejects(readPages({range:start=>start?{error:true}:{data:rows.slice(0,200)}}))
})

test('failed logout stays locked while the session is live or cannot be checked', async()=>{
  const React=require('react')
  const load=require('./load-app.cjs')
  for (const check of [{data:{session:{user:{}}}}, {error:{message:'unavailable'}}, null]) {
    const values=[]
    let index=0
    const hooks={...React,useState(initial) {
      const slot=index++
      if (!(slot in values)) values[slot]=initial
      return [values[slot],value=>{values[slot]=typeof value==='function'?value(values[slot]):value}]
    },useEffect(){},useRef:current=>({current})}
    const auth={signOut:async()=>{if(!check)throw Error('offline');return {error:true}},getSession:async()=>check}
    const {AuthProvider}=load({react:hooks,'@/lib/platform/browser':{getBrowserClient:()=>({auth})}})('src/contexts/AuthContext.tsx')
    const render=()=>{index=0;return AuthProvider({children:'private'})}
    await render().props.value.logout()
    const view=render()
    assert.equal(view.type,'main')
    assert.equal(view.props.children[2].props.children,'Retry sign-out')
    assert.equal(view.props.children[2].props.disabled,false)
  }
})

test('a bills-only review avoids unrelated invoice and expense requests',async()=>{
  const {loadReviewSnapshot}=app('src/lib/financial-review/service.ts')
  const actor={id:'00000000-0000-4000-8000-000000000001',is_active:true,role:'MEMBER',account_type:'personal',organization_id:null}
  const requests=[]
  const client={rpc:async(name,args)=>{
    requests.push([name,args.p_domain])
    return {data:{actor,snapshot:{invoices:[],payments:[],bills:[],expenses:[]}}}
  }}
  const result=await loadReviewSnapshot(client,actor,{start:'2026-12-01',end:'2026-12-15',currency:'USD'},'bills')
  assert.deepEqual(requests,[['review_snapshot','bills']])
  assert.equal(result.invoices.length,0)
})
