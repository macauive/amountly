-- Preserve existing reminders and payment evidence, including legacy calendar periods.
create or replace function public.version_tax_filing() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 millisecond');
  return new;
end $$;
revoke all on function public.version_tax_filing() from public, anon, authenticated;
drop trigger if exists version_tax_filing on public.tax_filings;
create trigger version_tax_filing before update on public.tax_filings
  for each row execute function public.version_tax_filing();

-- Preserve filing and payment evidence independently. The ledger has no
-- browser grants and contains neither free text nor copies of profile fields.
create table if not exists amountly_private.filing_history (
  id bigint generated always as identity primary key,
  filing_id uuid not null,
  actor_id uuid,
  occurred_at timestamptz not null default clock_timestamp(),
  action text not null check (action in ('INSERT','UPDATE','DELETE')),
  before_state jsonb,
  after_state jsonb
);
alter table amountly_private.filing_history enable row level security;
revoke all on amountly_private.filing_history from public, anon, authenticated;
create or replace function amountly_private.record_filing_change() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into amountly_private.filing_history(filing_id,actor_id,action,before_state,after_state)
    values(coalesce(new.id,old.id),auth.uid(),tg_op,
      case when tg_op <> 'INSERT' then jsonb_build_object('status',old.status,'filed_date',old.filed_date,
        'due_date',old.due_date,'due',old.amount_due,'paid',old.amount_paid) end,
      case when tg_op <> 'DELETE' then jsonb_build_object('status',new.status,'filed_date',new.filed_date,
        'due_date',new.due_date,'due',new.amount_due,'paid',new.amount_paid) end);
  return null;
end $$;
revoke all on function amountly_private.record_filing_change() from public, anon, authenticated;
drop trigger if exists filing_change on public.tax_filings;
create trigger filing_change after insert or update or delete on public.tax_filings
  for each row execute function amountly_private.record_filing_change();

create or replace function public.seed_quarterly_estimates(p_year integer) returns void
language plpgsql security invoker set search_path = '' as $$
declare q integer; starts date[]; ends date[]; dues date[]; filing_org uuid;
begin
  if p_year not in (2025,2026) or p_year is null then raise exception 'Unsupported tax year' using errcode='22023'; end if;
  if not amountly_private.active_actor() then raise exception 'Not permitted' using errcode='42501'; end if;
  select case when account_type = 'business' then organization_id end into filing_org
    from public.users where id = auth.uid();
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||':quarter-reminders:'||p_year::text,4));
  starts:=array[make_date(p_year,1,1),make_date(p_year,4,1),make_date(p_year,6,1),make_date(p_year,9,1)];
  ends:=array[make_date(p_year,3,31),make_date(p_year,5,31),make_date(p_year,8,31),make_date(p_year,12,31)];
  dues:=array[make_date(p_year,4,15),make_date(p_year,6,case when p_year=2025 then 16 else 15 end),make_date(p_year,9,15),make_date(p_year+1,1,15)];
  for q in 1..4 loop
    if not exists(select 1 from public.tax_filings where user_id=auth.uid() and form_type='1040-ES'
      and (due_date=dues[q] or (tax_period_start=starts[q] and tax_period_end=ends[q]))) then
      insert into public.tax_filings(user_id,organization_id,name,form_type,tax_period_start,tax_period_end,due_date,status)
        values(auth.uid(),filing_org,'Q'||q::text||' '||p_year::text||' Estimated Tax','1040-ES',starts[q],ends[q],dues[q],'not_started');
    end if;
  end loop;
end $$;

-- Keep the existing locking, authorization and invoice audit event in one transaction.
create or replace function amountly_private.issue_with_sender(p_id uuid, p_expected_updated_at timestamptz, p_name text, p_email text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_name is null or length(trim(p_name)) not between 1 and 120 or p_name ~ '[[:cntrl:]]'
    or (p_email is not null and (length(p_email)>254 or p_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$')) then
    raise exception 'Invalid billing identity' using errcode='22023';
  end if;
  perform amountly_private.invoice_action(p_id,'issue',p_expected_updated_at);
  update public.invoices set issued_snapshot=issued_snapshot || jsonb_build_object(
    'sender',jsonb_build_object('name',trim(p_name),'email',p_email))
    where id=p_id and status='SENT';
  if not found then raise exception 'Invoice changed' using errcode='40001'; end if;
end $$;
create or replace function public.issue_with_sender(p_id uuid, p_expected_updated_at timestamptz, p_name text, p_email text)
returns void language sql security invoker set search_path='' as $$
  select amountly_private.issue_with_sender(p_id,p_expected_updated_at,p_name,p_email)
$$;
revoke all on function amountly_private.issue_with_sender(uuid,timestamptz,text,text), public.issue_with_sender(uuid,timestamptz,text,text) from public,anon;
grant execute on function amountly_private.issue_with_sender(uuid,timestamptz,text,text), public.issue_with_sender(uuid,timestamptz,text,text) to authenticated;
