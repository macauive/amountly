const assert = require('node:assert/strict')
const load = require('./load-app.cjs')()

module.exports = async function checkFinancialReads({sql,asUser,id,denied,socket}) {
  // Seed only the disposable security-db cluster. Exercise actual invoker views,
  // grants and RLS, then validate the JSON contract against application schemas.
  sql(`insert into expenses(user_id,expense_date,amount,currency,status,merchant,description) values
    ('${id(6)}','2031-01-31T23:59:59Z',25,'EUR','DRAFT','Paper','50%_off'),
    ('${id(6)}','2031-02-01T00:00:00Z',15,'EUR','DRAFT','Paper copy','later'),
    ('${id(6)}','2031-01-12',500,'EUR','REJECTED','Rejected','excluded'),
    ('${id(6)}','2031-01-10',7,'GBP','DRAFT','Foreign currency','other'),
    ('${id(3)}','2031-01-10',8,'EUR','SUBMITTED','Member','team'),
    ('${id(9)}','2031-01-10',9,'EUR','DRAFT','Separate workspace','private');
    insert into bills(user_id,name,payee,amount,currency,category,due_date) values
      ('${id(8)}','Household sample','Synthetic',25,'EUR','other','2031-01-31');
    insert into vendors(id,user_id,organization_id,name) values ('${id(5120)}','${id(1)}','${id(100)}','Sample supplier');
    insert into vendor_bills(user_id,organization_id,vendor_id,bill_number,date,due_date,total,subtotal,currency) values
      ('${id(1)}','${id(100)}','${id(5120)}','SAMPLE-BILL','2031-01-01','2031-01-15',30,30,'EUR');
    insert into invoices(id,user_id,client_id,invoice_number,issue_date,due_date,subtotal,total,currency,status)
    values ('${id(5100)}','${id(6)}','${id(202)}','SAMPLE-31','2031-01-10','2031-01-15',50,50,'EUR','SENT');
    insert into invoice_payments(id,invoice_id,amount,paid_on,method,recorded_by) values
    ('${id(5101)}','${id(5100)}',15,'2031-01-11','cash','${id(6)}'),
    ('${id(5102)}','${id(5100)}',20,'2031-01-12','cash','${id(6)}');
    insert into invoice_payment_reversals(id,payment_id,reason,recorded_by)
    values ('${id(5103)}','${id(5102)}','Sample correction','${id(6)}')`)
  const cash = "report_snapshot('2031-01-01','2031-02-01','EUR','cash',false)"
  const review = "review_snapshot('2031-01-01','2031-01-31','EUR','all')"
  const read = (n,expr) => JSON.parse(asUser(n,'select '+expr))
  for (const fn of [cash,review]) {
    denied(()=>sql('set role anon; select '+fn))
    denied(()=>asUser(7,'select '+fn))
    denied(()=>asUser(6,'select '+fn.replace('EUR','unsupported')),'22023')
  }
  denied(()=>asUser(3,'select '+cash))
  denied(()=>asUser(1,'select '+cash.replace('false','true')))
  assert.equal(sql("select count(*) from pg_proc where proname in ('report_snapshot','review_snapshot') and provolatile='s' and not prosecdef"),'2')
  const report=read(6,cash)
  assert.equal(report.expenses.length,1)
  assert.equal(report.expenses[0].receipt_path,undefined)
  assert.equal(report.income.length,2)
  assert.equal(report.income[1].reversal.id,id(5103))
  assert.equal(read(6,cash.replace('cash','accrual')).income[0].total,50)
  assert.equal(read(6,cash.replace('false','true')).expenses[0].user_id,id(6))
  assert.equal(read(9,review).snapshot.invoices.length,0)
  assert.equal(read(1,review).snapshot.expenses[0].user_id,id(3))
  assert.equal(read(4,review).snapshot.expenses.length,0)
  assert.equal(read(6,review.replace('all','expenses')).snapshot.payments.length,0)
  const query={year:2031,month:1,basis:'cash',currency:'EUR'}
  const scope={ownerId:id(6),period:{start:'2031-01-01',end:'2031-01-31',endExclusive:'2031-02-01'}}
  const evidence=read(6,cash.replace('false','true'))
  const packet=await load('src/lib/workspace-report.ts').loadWorkspaceReport({rpc:async()=>({data:evidence})},query,scope)
  assert.equal(packet.rows.length,2)
  assert.equal(packet.rows[0].amount,15)
  assert.equal(packet.expenses[0].category,'Uncategorized')
  const result=read(6,review)
  const snapshot=await load('src/lib/financial-review/service.ts').loadReviewSnapshot(
    {rpc:async()=>({data:result})}, result.actor,{start:'2031-01-01',end:'2031-01-31',currency:'EUR'})
  assert.equal(snapshot.expenses.length,1)
  assert.equal(snapshot.payments.length,2)
  assert.equal(snapshot.expenses[0].expense_date,'2031-01-31')
  sql(`insert into expenses(user_id,expense_date,amount,currency,status,merchant)
    select '${id(6)}','2031-01-05',1,'CAD','DRAFT','Bulk '||n from generate_series(1,2001) n`)
  assert.equal(read(6,review.replace('EUR','CAD')).limit,true)
  assert.equal(asUser(6,"select jsonb_array_length("+cash.replace('EUR','CAD')+"->'expenses')"),'2001')
  const search=(term='',currency='all',cursor='null,null,null,null')=>
    `search_records('${term}',null,null,'${currency}','all','all','all','2031-01-31',${cursor})`
  const totals=domain=>`overview_totals('${domain}','2031-01-31')`
  for(const fn of [search(),totals('expenses')]) {
    denied(()=>sql('set role anon; select '+fn))
    denied(()=>asUser(7,'select '+fn))
  }
  denied(()=>asUser(6,'select '+search('x'.repeat(101))),'22023')
  denied(()=>asUser(6,'select '+search('','all','1,null,null,null')),'22023')
  denied(()=>asUser(6,'select '+totals('other')),'22023')
  const exact=read(6,search('paper','EUR'))
  assert.equal(exact[0].label,'Paper')
  assert.equal(exact[1].label,'Paper copy')
  assert.equal(read(6,search('%_'))[0].detail,'50%_off')
  assert.equal(read(6,search('ＳＡＭＰＬＥ 50.00'))[0].status,'OVERDUE')
  assert.equal(read(6,search('Separate workspace')).length,0)
  assert.equal(read(9,search('Paper')).length,0)
  assert.equal(read(3,search('TEST-A')).length,0)
  assert.equal(read(8,search('Household sample'))[0].status,'due')
  assert.equal(read(1,search('Sample supplier'))[0].status,'overdue')
  assert.equal(read(4,search('Sample supplier')).length,0)
  assert.equal(read(8,review).snapshot.bills[0].amount,25)
  assert.equal(read(1,review).snapshot.bills[0].amount,30)
  assert.deepEqual(read(1,totals('bills')).find(r=>r.currency==='EUR'),{currency:'EUR',payable:30,overdueBills:1})
  const first=read(6,search('bulk','CAD'))
  assert.equal(first.length,51)
  const {priority,date,id:after,kind}=first[49]
  const next=read(6,search('bulk','CAD',`${priority},'${date}','${after}','${kind}'`))
  assert.equal(next[0].id,first[50].id)
  assert.equal(new Set([...first.slice(0,50),...next].map(row=>row.id)).size,101)
  assert.equal(Object.hasOwn(first[0],'user_id'),false)
  const expenses=read(6,totals('expenses'))
  const bulk=expenses.find(row=>row.currency==='CAD')
  assert.equal(bulk.spending,2001)
  assert.equal(bulk.missingReceipts,2001)
  assert.equal(bulk.recent.length,5)
  assert.equal(expenses.find(row=>row.currency==='EUR').spending,25)
  const inv=read(6,totals('invoices')).find(row=>row.currency==='EUR')
  assert.deepEqual(inv,{currency:'EUR',received:15,outstanding:35,overdueInvoices:1})
  assert.deepEqual(read(3,totals('invoices')),[])
  assert.deepEqual(read(6,totals('bills')),[])
  await concurrentReads(socket,id)
  console.log('PASS: bounded search, exact and literal terms, tied dates, team roles, per-currency totals and recent history')
  console.log('PASS: bounded, single-snapshot reports and review under caller RLS, currency, calendar and reversal rules')
}

async function concurrentReads(socket,id) {
  const {Client} = require('pg')
  const local={host:socket,database:'postgres',user:'amountly_test',statement_timeout:15000}
  const writer=new Client(local), reader=new Client(local)
  await Promise.all([writer.connect(),reader.connect()])
  try {
    await reader.query('set role authenticated')
    await reader.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:id(6),role:'authenticated'})])
    // Pause the first financial read after PostgreSQL took its statement
    // snapshot. Commit a payment and expense together from a different session.
    const query=`select report_snapshot('2031-01-01','2031-02-01','EUR','cash',false) as report,
      review_snapshot('2031-01-01','2031-01-31','EUR','all')->'snapshot' as review`
    await writer.query('begin')
    await writer.query('lock table invoice_payments in access exclusive mode')
    const pending=reader.query(query)
    const deadline=Date.now()+5000
    while (!(await writer.query('select pg_backend_pid()=any(pg_blocking_pids($1)) as blocked',[reader.processID])).rows[0].blocked) {
      assert.ok(Date.now()<deadline,'reader must reach the locked table')
      await new Promise(resolve=>setTimeout(resolve,10))
    }
    await writer.query("insert into invoice_payments(id,invoice_id,amount,paid_on,method,recorded_by) values ($1,$2,1,'2031-01-14','cash',$3)",[id(5104),id(5100),id(6)])
    await writer.query("insert into expenses(user_id,expense_date,amount,currency) values ($1,'2031-01-15',1,'EUR')",[id(6)])
    await writer.query('commit')
    function sizes({rows:[{report,review}]}) {
      return [report.income.length,report.expenses.length,review.payments.length,review.expenses.length]
    }
    assert.deepEqual(sizes(await pending),[2,1,2,1])
    assert.deepEqual(sizes(await reader.query(query)),[3,2,3,2])
    console.log('PASS: two-session commit cannot mix old and new financial rows during report and review')
    let seeded=0
    for(const n of [0,200,201,500,501,5000]) {
      await writer.query(`insert into expenses(user_id,expense_date,amount,currency,status,merchant)
        select $1,'2031-01-05',1,'AUD','DRAFT','Sample scale '||i from generate_series($2::int,$3::int) i`,[id(6),seeded+1,n])
      seeded=n
      const start=performance.now()
      const page=(await reader.query("select search_records('sample scale',null,null,'AUD','all','all','all','2031-01-01',null,null,null,null) as page")).rows[0].page
      const elapsed=performance.now()-start
      assert.equal(page.length,Math.min(n,51))
      const bytes=Buffer.byteLength(JSON.stringify(page))
      const result=(await reader.query("select overview_totals('expenses','2031-01-05') as totals")).rows[0].totals
      const group=result.find(row=>row.currency==='AUD')
      assert.equal(group?.spending??0,n)
      assert.equal(group?.recent.length??0,Math.min(n,5))
      console.log(`Local first search page for ${n} expenses, 1 call, ${bytes} JSON bytes, ${elapsed.toFixed(1)} ms`)
    }
  } finally {
    await writer.end()
    await reader.end()
  }
}
