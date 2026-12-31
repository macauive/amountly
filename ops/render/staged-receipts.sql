-- Schema owner diagnostic only. No paths, identities, file contents or deletes.
-- A candidate count is not permission to delete evidence. Legacy uploads are excluded.
select count(*) as staged_objects, coalesce(sum(octet_length(r.contents)),0) as staged_bytes
from amountly_files.receipts r
where r.upload_id is not null and r.created_at < now() - interval '7 days'
  and not exists (select 1 from amountly_files.receipt_attachments a where a.path=r.path)
  and not exists (select 1 from public.expenses e where e.receipt_path=r.path)
  and not exists (select 1 from amountly_files.capture_drafts d where d.receipt_path=r.path);
