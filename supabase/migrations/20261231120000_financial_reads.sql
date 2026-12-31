-- PostgreSQL 15+. The views apply product capabilities on top of the caller's
-- RLS policies. STABLE functions use the calling statement's snapshot throughout.
create or replace view amountly_private.read_actor with (security_invoker=true) as
select id, organization_id, account_type, role, is_active,
  account_type='business' and role in ('OWNER','ADMIN') as team,
  account_type='freelancer' or (account_type='business' and role in ('OWNER','ADMIN','CONTRACTOR')) as invoice_access
from public.users
where id=auth.uid() and is_active and
  ((account_type in ('personal','freelancer') and organization_id is null)
    or (account_type='business' and organization_id is not null and role in ('OWNER','ADMIN','MEMBER','CONTRACTOR')));

create or replace view amountly_private.read_expenses with (security_invoker=true) as
select e.id,e.user_id,u.organization_id,e.description,e.merchant,e.amount,e.currency,e.expense_date,
  e.category,e.status,e.receipt_path,e.receipt_url,e.archived_at,e.reviewed_at
from public.expenses e join public.users u on u.id=e.user_id
join amountly_private.read_actor a on a.id=e.user_id or (a.team and u.organization_id=a.organization_id)
where e.archived_at is null;

create or replace view amountly_private.read_invoices with (security_invoker=true) as
select i.id,i.user_id,i.organization_id,i.invoice_number,i.total,i.currency,i.issue_date,i.due_date,
  i.status,i.issued_snapshot,i.client_id,i.notes
from public.invoices i join amountly_private.read_actor a on a.invoice_access and
  ((a.organization_id=i.organization_id and i.user_id is null)
    or (a.organization_id is null and i.user_id=a.id and i.organization_id is null));

create or replace view amountly_private.read_bills with (security_invoker=true) as
select b.id,b.user_id,null::uuid organization_id,b.name,b.amount,b.currency,b.due_date,b.status,
  'bills'::text kind,b.notes,null::uuid vendor_id
from public.bills b join amountly_private.read_actor a on a.account_type='personal' and b.user_id=a.id
union all
select b.id,b.user_id,b.organization_id,b.bill_number,b.total,b.currency,b.due_date,b.status,
  'vendor_bills',b.notes,b.vendor_id
from public.vendor_bills b join amountly_private.read_actor a on a.team and b.organization_id=a.organization_id;

grant select on amountly_private.read_actor,amountly_private.read_expenses,
  amountly_private.read_invoices,amountly_private.read_bills to authenticated;

create or replace function public.report_snapshot(p_start date,p_end_exclusive date,p_currency text,p_basis text,p_evidence boolean)
returns jsonb language plpgsql stable security invoker set search_path='' set timezone='UTC' as $$
declare income jsonb; expenses jsonb; actor amountly_private.read_actor;
begin
  select * into actor from amountly_private.read_actor;
  if not found or (actor.account_type='business' and not actor.team)
    or (p_evidence and actor.account_type<>'freelancer') then
    raise insufficient_privilege;
  end if;
  if (p_start >= date '2000-01-01' and p_end_exclusive <= date '2101-12-01'
      and p_end_exclusive-p_start between 1 and 366 and p_currency in ('USD','EUR','GBP','AUD','CAD')
      and p_basis in ('cash','accrual') and p_evidence is not null) is not true then
    raise invalid_parameter_value;
  end if;
  if p_basis='cash' then
    select coalesce(jsonb_agg(t),'[]') into income from (
      select p.id,p.amount,p.paid_on,
        jsonb_build_object('invoice_number',i.invoice_number,'currency',i.currency,'status',i.status,'user_id',i.user_id) invoice,
        case when r.id is not null then jsonb_build_object('id',r.id) end reversal
      from amountly_private.read_invoices i join public.invoice_payments p on p.invoice_id=i.id
      left join public.invoice_payment_reversals r on r.payment_id=p.id
      where i.currency=p_currency and i.status in ('SENT','PAID','OVERDUE')
        and p.paid_on>=p_start and p.paid_on<p_end_exclusive order by p.id limit 10001
    ) t;
  else
    select coalesce(jsonb_agg(t),'[]') into income from (
      select id,user_id,invoice_number,currency,status,issue_date,total
      from amountly_private.read_invoices where currency=p_currency and status in ('SENT','PAID','OVERDUE')
        and issue_date>=p_start and issue_date<p_end_exclusive order by id limit 10001
    ) t;
  end if;
  -- Bound the response before serializing potentially large evidence fields.
  with candidates as materialized (
    select id,expense_date,amount,currency,description,merchant,status,
      case when p_evidence then jsonb_build_object('user_id',user_id,'category',category,
        'receipt_path',receipt_path,'receipt_url',receipt_url,'reviewed_at',reviewed_at) else '{}'::jsonb end evidence
    from amountly_private.read_expenses where currency=p_currency and status<>'REJECTED'
      and expense_date>=p_start and expense_date<p_end_exclusive order by id limit 10001
  )
  select case when count(*)>10000 or sum(256+2*octet_length(coalesce(nullif(description,''),merchant,'Expense')))>2000000
    then null else (select coalesce(jsonb_agg((to_jsonb(c)-'evidence')||c.evidence order by c.id),'[]') from candidates c)
    end into expenses from candidates;
  if expenses is null or jsonb_array_length(income)>10000 then return '{"limit":true}'::jsonb; end if;
  return jsonb_build_object('income',income,'expenses',expenses);
end $$;

create or replace function public.review_snapshot(p_start date,p_end date,p_currency text,p_domain text)
returns jsonb language plpgsql stable security invoker set search_path='' set timezone='UTC' as $$
declare actor amountly_private.read_actor; invoices jsonb:='[]'; payments jsonb:='[]'; bills jsonb:='[]'; expenses jsonb:='[]';
begin
  select * into actor from amountly_private.read_actor;
  if not found then raise insufficient_privilege; end if;
  if (p_start>=date '2000-01-01' and p_end<date '2100-01-01' and p_end-p_start between 0 and 30
      and p_currency in ('USD','EUR','GBP','AUD','CAD') and p_domain in ('all','invoices','expenses','bills')) is not true
    then raise invalid_parameter_value; end if;
  if p_domain in ('all','invoices') and actor.invoice_access then
    with open_invoices as materialized (
      select id,user_id,organization_id,invoice_number,total,currency,issue_date,due_date,status
      from amountly_private.read_invoices where currency=p_currency and status in ('SENT','OVERDUE')
      order by id limit 2001
    ), related as (
      select p.id,p.invoice_id,p.amount,case when r.id is not null then jsonb_build_object('id',r.id) end reversal
      from open_invoices i join public.invoice_payments p on p.invoice_id=i.id
      left join public.invoice_payment_reversals r on r.payment_id=p.id order by p.id limit 2001
    )
    select coalesce((select jsonb_agg(i order by i.id) from open_invoices i),'[]'),
      coalesce((select jsonb_agg(p order by p.id) from related p),'[]') into invoices,payments;
  end if;
  if p_domain in ('all','bills') then
    select coalesce(jsonb_agg(t),'[]') into bills from (
      select id,user_id,organization_id,name,amount,currency,due_date,status,kind
      from amountly_private.read_bills where currency=p_currency and status in ('upcoming','due','overdue')
      order by id limit 2001
    ) t;
  end if;
  if p_domain in ('all','expenses') then
    select coalesce(jsonb_agg(t),'[]') into expenses from (
      select id,user_id,organization_id,description,amount,currency,expense_date,category,status,receipt_path,receipt_url,archived_at
      from amountly_private.read_expenses where currency=p_currency and status<>'REJECTED'
        and expense_date>=p_start-(case when p_domain='expenses' then 0 else 90 end)
        and expense_date<p_end+1 order by id limit 2001
    ) t;
  end if;
  if greatest(jsonb_array_length(invoices),jsonb_array_length(payments),jsonb_array_length(bills),jsonb_array_length(expenses))>2000
    then return '{"limit":true}'::jsonb; end if;
  return jsonb_build_object('actor',to_jsonb(actor)-'team'-'invoice_access','snapshot',
    jsonb_build_object('invoices',invoices,'payments',payments,'expenses',expenses,'bills',bills));
end $$;

revoke all on function public.report_snapshot(date,date,text,text,boolean),public.review_snapshot(date,date,text,text) from public,anon;
grant execute on function public.report_snapshot(date,date,text,text,boolean),public.review_snapshot(date,date,text,text) to authenticated;

-- The search term is a POST argument. strpos treats wildcard characters as
-- literal text. The cursor carries the last sort key, never an ownership scope.
create or replace function public.search_records(
  p_query text,p_start date,p_end date,p_currency text,p_kind text,p_status text,p_receipt text,
  p_today date,p_after_rank integer,p_after_date date,p_after_id uuid,p_after_kind text)
returns jsonb language plpgsql stable security invoker set search_path='' set timezone='UTC' as $$
declare term text; terms text[]; result jsonb;
begin
  if not exists(select from amountly_private.read_actor) then raise insufficient_privilege; end if;
  if (length(p_query)<=100 and (p_start is null or isfinite(p_start)) and (p_end is null or isfinite(p_end))
      and (p_start is null or p_end is null or p_start<=p_end) and isfinite(p_today)
      and (p_currency='all' or p_currency ~ '^[A-Z]{3}$')
      and p_kind in ('all','expenses','invoices','bills','vendor_bills')
      and p_status in ('all','DRAFT','SUBMITTED','APPROVED','REIMBURSED','REJECTED','SENT','OVERDUE','PAID','CANCELLED',
        'upcoming','due','overdue','paid','cancelled')
      and p_receipt in ('all','attached','missing')
      and (num_nonnulls(p_after_rank,p_after_date,p_after_id,p_after_kind)=0
        or (p_after_rank in (0,1) and isfinite(p_after_date) and p_after_id is not null
          and p_after_kind in ('expenses','invoices','bills','vendor_bills')))) is not true then
    raise invalid_parameter_value;
  end if;
  term:=lower(btrim(normalize(p_query,NFKC)));
  terms:=regexp_split_to_array(term,'[[:space:]]+');
  with records as (
    select e.id,'expenses'::text kind,coalesce(nullif(e.merchant,''),nullif(e.description,''),'Expense') label,
      coalesce(e.description,'') detail,e.amount,e.currency,e.expense_date::date as day,e.status::text status,
      coalesce(e.receipt_path,'')<>'' or coalesce(e.receipt_url,'')<>'' receipt
    from amountly_private.read_expenses e where p_kind in ('all','expenses')
    union all
    select i.id,'invoices',i.invoice_number,coalesce(nullif(i.issued_snapshot#>>'{client,name}',''),nullif(c.name,''),i.notes,''),
      i.total,i.currency,i.issue_date::date,
      case when i.status in ('SENT','OVERDUE') and i.total>coalesce((
        select sum(p.amount) from public.invoice_payments p where p.invoice_id=i.id
        and not exists(select from public.invoice_payment_reversals r where r.payment_id=p.id)),0)
      then case when i.due_date::date<p_today then 'OVERDUE' else 'SENT' end else i.status::text end,false
    from amountly_private.read_invoices i left join public.clients c on c.id=i.client_id
    where p_kind in ('all','invoices') and p_receipt='all'
    union all
    select b.id,b.kind,b.name,coalesce(nullif(v.name,''),b.notes,''),b.amount,b.currency,b.due_date,
      case when b.status in ('paid','cancelled') then b.status when b.due_date<p_today then 'overdue'
        when b.due_date=p_today then 'due' else 'upcoming' end,false
    from amountly_private.read_bills b left join public.vendors v on v.id=b.vendor_id
    where (p_kind='all' or p_kind=b.kind) and p_receipt='all'
  ), ranked as (
    select *,case when term<>'' and lower(normalize(label,NFKC))=term then 0 else 1 end priority
    from records where (p_currency='all' or currency=p_currency) and (p_status='all' or status=p_status)
      and (p_start is null or day>=p_start) and (p_end is null or day<=p_end)
      and (p_receipt='all' or receipt=(p_receipt='attached'))
      and (term='' or not exists (
        select from unnest(terms) t where strpos(lower(normalize(concat_ws(' ',label,detail,round(amount,2),
          case when status='SENT' then 'issued' when kind in ('bills','vendor_bills') then 'bill: '||status else status end,
          replace(kind,'_',' '),day),NFKC)),t)=0))
  ), page as (
    select priority,day as date,id,kind,left(label,1000) label,left(detail,4000) detail,amount,currency,status,receipt
    from ranked where p_after_id is null or priority>p_after_rank or
      (priority=p_after_rank and (day<p_after_date or (day=p_after_date and (id,kind)>(p_after_id,p_after_kind))))
    order by priority,day desc,id,kind limit 51
  )
  select coalesce(jsonb_agg(p order by priority,date desc,id,kind),'[]') into result from page p;
  return result;
end $$;

-- One small result per currency. Independent domains allow the UI to retry
-- one failed metric without replacing an unavailable balance with a zero.
create or replace function public.overview_totals(p_domain text,p_today date)
returns jsonb language plpgsql stable security invoker set search_path='' set timezone='UTC' as $$
declare month_start date; month_end date; result jsonb;
begin
  if not exists(select from amountly_private.read_actor) then raise insufficient_privilege; end if;
  if (p_domain in ('expenses','invoices','bills') and p_today between date '1900-01-01' and date '2200-12-31') is not true
    then raise invalid_parameter_value; end if;
  month_start:=date_trunc('month',p_today::timestamp)::date;
  month_end:=month_start+interval '1 month';
  if p_domain='expenses' then
    with ranked as (
      select id,amount,currency,expense_date,status,reviewed_at,
        left(merchant,500) merchant,left(description,500) description,
        status<>'REJECTED' and expense_date>=month_start and expense_date<month_end recorded,
        coalesce(receipt_path,'')='' and coalesce(receipt_url,'')='' missing,
        row_number() over(partition by currency order by expense_date desc,id) as position
      from amountly_private.read_expenses
    )
    select jsonb_agg(t) into result from (
      select currency,coalesce(sum(amount) filter(where recorded),0) spending,
        count(*) filter(where recorded and missing) "missingReceipts",
        count(*) filter(where status in ('DRAFT','REJECTED') and reviewed_at is null) review,
        count(*) filter(where status='DRAFT') drafts,
        jsonb_agg(jsonb_build_object('id',id,'amount',amount,'expense_date',expense_date,'status',status,
          'merchant',merchant,'description',description,'reviewed_at',reviewed_at) order by position)
          filter(where position<=5) recent
      from ranked group by currency
    ) t;
  elsif p_domain='invoices' then
    with balances as (
      select i.id,i.currency,i.due_date,
        case when i.status in ('SENT','OVERDUE') then greatest(i.total-coalesce(sum(p.amount) filter(where r.id is null),0),0)
          else 0 end balance,
        coalesce(sum(p.amount) filter(where r.id is null and p.paid_on>=month_start and p.paid_on<month_end),0) received
      from amountly_private.read_invoices i left join public.invoice_payments p on p.invoice_id=i.id
      left join public.invoice_payment_reversals r on r.payment_id=p.id
      group by i.id,i.currency,i.due_date,i.status,i.total
    )
    select jsonb_agg(t) into result from (
      select currency,sum(balance) outstanding,sum(received) received,
        count(*) filter(where balance>0 and due_date::date<p_today) "overdueInvoices"
      from balances group by currency
    ) t;
  else
    select jsonb_agg(t) into result from (
      select currency,sum(amount) payable,count(*) filter(where due_date<p_today) "overdueBills"
      from amountly_private.read_bills where status in ('upcoming','due','overdue') group by currency
    ) t;
  end if;
  return coalesce(result,'[]');
end $$;

revoke all on function public.search_records(text,date,date,text,text,text,text,date,integer,date,uuid,text),
  public.overview_totals(text,date) from public,anon;
grant execute on function public.search_records(text,date,date,text,text,text,text,date,integer,date,uuid,text),
  public.overview_totals(text,date) to authenticated;
notify pgrst, 'reload schema';
