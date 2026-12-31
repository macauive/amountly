import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDataClient } from '../src/lib/platform/data'
import { createRenderBrowserClient } from '../src/lib/platform/browser'
import { getReceiptUrl } from '../src/services/expenses.service'
import type { Expense } from '../src/types/models'

test('filter values remain one value and concurrent ranges do not mutate the base query', async () => {
  const calls: URL[] = []
  const db = createDataClient(async (path, init) => {
    assert.equal(init.method, 'GET')
    assert.equal(init.redirect, 'error')
    calls.push(new URL(path, 'https://example.invalid'))
    return Response.json([])
  })
  const input = 'A&B=one#two'
  const base = db.from('expenses').select('id, merchant').eq('merchant',input).order('expense_date',{ascending:false})
  await Promise.all([base.order('id').range(0,49), base.order('id').range(50,99)])
  assert.deepEqual(calls.map(url => url.searchParams.get('offset')), ['0','50'])
  for (const {searchParams:p} of calls) {
    assert.equal(p.get('merchant'),'eq.' + input)
    assert.equal(p.get('order'),'expense_date.desc,id.asc')
    assert.equal(p.get('limit'),'50')
    assert.equal(p.get('select'),'id,merchant')
    assert.equal(p.has('B'),false)
  }
  assert.throws(() => db.from('../auth'))
  assert.throws(() => db.rpc('x?role=admin'))
  assert.throws(() => base.in('id',['invalid,id']))
})

test('count requests accept zero and reject a missing total', async () => {
  for (const total of ['0','21','*']) {
    const db = createDataClient(async (_, init) => {
      assert.equal(init.method,'HEAD')
      assert.equal(new Headers(init.headers).get('Prefer'),'count=exact')
      return new Response(null,{headers:{'Content-Range':'*/'+total}})
    })
    const result = await db.from('accounts').select('*',{count:'exact',head:true})
    assert.equal(result.count,total === '*' ? null : Number(total))
    assert.equal(!!result.error,total === '*')
  }
})

test('single-row edits enforce cardinality in PostgREST and never expose raw errors', async () => {
  let issued = 0
  const db = createDataClient(async (_,init) => {
    issued++
    const headers = new Headers(init.headers)
    assert.equal(init.method,'PATCH')
    assert.equal(headers.get('accept'),'application/vnd.pgrst.object+json')
    assert.equal(headers.get('prefer'),'return=representation')
    return Response.json({code:'REQUEST_REJECTED',message:'private detail'},{status:400})
  })
  const result = await db.from('tax_filings').update({amount_paid:12}).eq('updated_at','2026-01-01').select().single()
  assert.equal(result.error?.code,'REQUEST_REJECTED')
  assert.equal(JSON.stringify(result).includes('private detail'),false)
  assert.equal(issued,1)
})

test('optional reads distinguish empty results from malformed or ambiguous rows', async () => {
  for (const value of [[],[{}],[{},{}],[null],null,'invalid']) {
    const db = createDataClient(async () => Response.json(value))
    const result = await db.from('users').select().maybeSingle()
    assert.equal(!result.error,Array.isArray(value) && value.length <= 1 && value[0] !== null)
  }
})

test('browser uses only same-origin cookie requests, propagates cancellation and exposes no tokens', async t => {
  const controller = new AbortController()
  const requests: string[] = []
  t.mock.method(globalThis,'fetch',async (path:string,init:RequestInit) => {
    requests.push(path)
    assert.equal(init.credentials,'same-origin')
    assert.equal(new Headers(init.headers).has('authorization'),false)
    if (path === '/api/auth/get-session') return Response.json({user:{id:'qa',name:'Sample',email:'qa@example.invalid',emailVerified:true}})
    assert.equal(init.signal,controller.signal)
    assert.equal(init.method,'POST')
    assert.equal(init.body,JSON.stringify({p_query:'Sample'}))
    return Response.json([])
  })
  const client = createRenderBrowserClient()
  const {data} = await client.auth.getSession()
  assert.deepEqual(Object.keys(data.session ?? {}),['user'])
  assert.equal((await client.rpc('search_records',{p_query:'Sample'},controller.signal)).error,null)
  assert.deepEqual(requests,['/api/auth/get-session','/api/data/rpc/search_records'])
})

test('receipt URLs are generated from private paths only',async () => {
  const path = crypto.randomUUID()+'/'+crypto.randomUUID()+'.pdf'
  const receipt = (receipt_path:string) => getReceiptUrl({receipt_path,receipt_url:'https://example.invalid/file'} as Expense)
  assert.equal(await receipt(path),'/api/receipts/'+path)
  for (const invalid of ['',path+'?x=1','../'+path,'/'+path,path+'.html']) await assert.rejects(receipt(invalid))
})
