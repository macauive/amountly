// Feed the in-memory preview records into the real read functions. Only the
// disposable preview database has these views. RLS tests use real tables.
const fs = require('node:fs')
module.exports = function previewReads(sql,owner,tables) {
  sql(`create role anon; create schema amountly_private;
    grant usage on schema amountly_private to authenticated;
    alter table public.users add column organization_id uuid,add column account_type text default 'freelancer',add column role text default 'MEMBER';
    create view public.expenses as select * from jsonb_to_recordset(current_setting('preview.rows')::jsonb->'expenses')
      as e(id uuid,user_id uuid,description text,merchant text,amount numeric,currency text,expense_date timestamptz,
      category text,status text,receipt_path text,receipt_url text,archived_at timestamptz,reviewed_at timestamptz);
    create view public.invoices as select * from jsonb_to_recordset(current_setting('preview.rows')::jsonb->'invoices')
      as i(id uuid,user_id uuid,organization_id uuid,invoice_number text,total numeric,currency text,issue_date timestamptz,due_date timestamptz,
      status text,issued_snapshot jsonb,client_id uuid,notes text);
    create view public.clients as select * from jsonb_to_recordset(current_setting('preview.rows')::jsonb->'clients') as c(id uuid,name text);
    create table public.vendors(id uuid,name text);
    create table public.invoice_payments(id uuid,invoice_id uuid,amount numeric,paid_on date);
    create table public.invoice_payment_reversals(id uuid,payment_id uuid);
    create table public.bills(id uuid,user_id uuid,name text,amount numeric,currency text,due_date date,status text,notes text);
    create table public.vendor_bills(id uuid,user_id uuid,organization_id uuid,bill_number text,total numeric,currency text,due_date date,status text,notes text,vendor_id uuid);
    grant select on all tables in schema public to authenticated;`)
  sql(fs.readFileSync('supabase/migrations/20261231120000_financial_reads.sql','utf8'))
  return async function read(pool,command,input) {
    const client=await pool.connect()
    try {
      await client.query('begin read only')
      await client.query('set local role authenticated')
      const {expenses,invoices,clients}=tables
      await client.query("select set_config('request.jwt.claims',$1,true),set_config('preview.rows',$2,true)",
        [JSON.stringify({sub:owner}),JSON.stringify({expenses,invoices,clients})])
      const result=command==='overview_totals'
        ? await client.query('select overview_totals($1,$2) as data',[input.p_domain,input.p_today])
        : await client.query('select search_records($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) as data',
          [input.p_query,input.p_start,input.p_end,input.p_currency,input.p_kind,input.p_status,input.p_receipt,
            input.p_today,input.p_after_rank,input.p_after_date,input.p_after_id,input.p_after_kind])
      return result.rows[0].data
    } finally {
      try { await client.query('rollback') } finally { client.release() }
    }
  }
}
