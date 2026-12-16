-- Additive migration: review exact/near names, archive duplicate customer rows,
-- preserve all historical records and recycle only unused standard codes.
-- Do not run against production until verified with the actual schema and backup.
begin;
create or replace function public.freshy_customer_has_history(cid text, customer_code text)
returns boolean language sql stable set search_path=pg_catalog,public as $$
 select exists(
  select 1 from public.freshy_store s
  where s.key not in ('customers','employees','products','villages','settings','customer_sequence','customer_duplicate_code_pool','audit')
    and (
      (nullif(cid,'') is not null and strpos(s.value::text,cid)>0)
      or (nullif(customer_code,'') is not null and strpos(lower(s.value::text),lower(customer_code))>0)
      -- Existing encrypted debt archives cannot be searched by ID; fail closed.
      or (s.key='sentEmails' and exists(select 1 from jsonb_array_elements(case when jsonb_typeof(s.value)='array' then s.value else '[]'::jsonb end) x where x->>'type'='deleted-debt' and x->'encrypted' is not null))
    )
 );
$$;
revoke all on function public.freshy_customer_has_history(text,text) from public,anon,authenticated;
grant execute on function public.freshy_customer_has_history(text,text) to service_role;

create or replace function public.freshy_review_customer_duplicate(
 actor_id text, review_action text, source_id text, keep_id text,
 expected_source jsonb, expected_keep jsonb, expected_revision text
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare a jsonb; v jsonb; src jsonb; keep jsonb; changed jsonb; pool jsonb; original_code text;
        has_history boolean; recycled boolean:=false; rev text; event_time timestamptz:=now();
        restored_code text; seq bigint; max_customer bigint; archive_snapshot jsonb;
begin
 if review_action is null or review_action not in ('different','archive','restore') or nullif(source_id,'') is null or (review_action<>'restore' and (nullif(keep_id,'') is null or source_id=keep_id)) then raise exception 'INVALID_DUPLICATE_REVIEW'; end if;
 perform pg_advisory_xact_lock(7248219);
 select x into a from public.freshy_store s,jsonb_array_elements(s.value) x where s.key='employees' and x->>'id'=actor_id limit 1;
 if a is null or a->>'role' is distinct from 'admin' or coalesce(a->>'status','active') in ('inactive','disabled','pending') then raise exception 'ADMIN_ONLY' using errcode='42501'; end if;
 select coalesce(value->>'_resetRevision','') into rev from public.freshy_store where key='settings';
 if coalesce(rev,'') is distinct from coalesce(expected_revision,'') then raise exception 'RESET_STALE' using errcode='PT409'; end if;
 select value into v from public.freshy_store where key='customers' for update;
 select x into src from jsonb_array_elements(v) x where x->>'id'=source_id;
 select x into keep from jsonb_array_elements(v) x where x->>'id'=keep_id;
 if src is null or src is distinct from expected_source then raise exception 'CONFLICT:CUSTOMER_REVIEW' using errcode='PT409'; end if;
 if review_action='restore' then
  if not src ? 'duplicateArchive' then raise exception 'CUSTOMER_NOT_ARCHIVED' using errcode='PT409'; end if;
  archive_snapshot:=src->'duplicateArchive';
  original_code:=coalesce(archive_snapshot->>'originalCode','');
  restored_code:=coalesce(src->>'code','');
  if coalesce((archive_snapshot->>'codeReleased')::boolean,false) then
   select value into pool from public.freshy_store where key='customer_duplicate_code_pool' for update;
   pool:=coalesce(pool,'[]'::jsonb);
   if pool ? original_code and original_code ~ '^C[0-9]{3,12}$'
    and not exists(select 1 from jsonb_array_elements(v) x where x->>'id'<>source_id and lower(trim(x->>'code'))=lower(trim(original_code)))
    and not public.freshy_customer_has_history(source_id,original_code) then
    restored_code:=original_code;
    update public.freshy_store set value=pool-original_code,updated_at=now() where key='customer_duplicate_code_pool';
   else
    -- Reserved/reissued codes must never be taken away from the new owner.
    select coalesce((value->>'next')::bigint,0) into seq from public.freshy_store where key='customer_sequence' for update;
    select coalesce(max(substring(x->>'code' from '^C([0-9]{1,12})$')::bigint),0) into max_customer from jsonb_array_elements(v) x;
    seq:=greatest(coalesce(seq,0),coalesce(max_customer,0),coalesce(substring(original_code from '^C([0-9]{1,12})$')::bigint,0))+1;
    if seq>999999999999 then raise exception 'CUSTOMER_SEQUENCE_EXHAUSTED'; end if;
    restored_code:='C'||case when seq<1000 then lpad(seq::text,3,'0') else seq::text end;
    insert into public.freshy_store(key,value) values('customer_sequence',jsonb_build_object('next',seq))
    on conflict(key) do update set value=excluded.value,updated_at=now();
   end if;
  else
   -- Legacy sales can reference a held code, so it cannot be changed.
   if restored_code is distinct from original_code or exists(select 1 from jsonb_array_elements(v) x where x->>'id'<>source_id and nullif(restored_code,'') is not null and lower(trim(x->>'code'))=lower(trim(restored_code))) then
    raise exception 'HISTORICAL_CUSTOMER_CODE_CONFLICT' using errcode='PT409';
   end if;
  end if;
  changed:=(src-'duplicateArchive')||jsonb_build_object('code',restored_code,'duplicateReviewHistory',
   coalesce(src->'duplicateReviewHistory','[]'::jsonb)||jsonb_build_array(archive_snapshot||jsonb_build_object('restoredAt',event_time,'restoredBy',actor_id,'restoredCode',restored_code)));
 else
  if keep is null or src ? 'duplicateArchive' or keep ? 'duplicateArchive' then raise exception 'CUSTOMER_NOT_ACTIVE' using errcode='PT409'; end if;
  if keep is distinct from expected_keep then raise exception 'CONFLICT:CUSTOMER_REVIEW' using errcode='PT409'; end if;
 if review_action='different' then
  changed:=src||jsonb_build_object('duplicateDistinct',coalesce(src->'duplicateDistinct','[]'::jsonb)||jsonb_build_array(keep_id));
  if coalesce(src->'duplicateDistinct','[]'::jsonb) ? keep_id or coalesce(keep->'duplicateDistinct','[]'::jsonb) ? source_id then
   return jsonb_build_object('action','different','recycled',false);
  end if;
 else
  original_code:=coalesce(src->>'code','');
  has_history:=public.freshy_customer_has_history(source_id,original_code);
  -- Only standard sequence numbers may return to the pool, and only with zero references.
  recycled:=not has_history and original_code ~ '^C[0-9]{3,12}$'
    and not exists(select 1 from jsonb_array_elements(v) x where x->>'id'<>source_id and lower(trim(x->>'code'))=lower(trim(original_code)));
  changed:=src||jsonb_build_object('duplicateArchive',jsonb_build_object(
   'keptId',keep_id,'keptName',keep->>'name','originalCode',original_code,
   'archivedAt',event_time,'archivedBy',actor_id,'historyRetained',has_history,'codeReleased',recycled));
  if recycled then
   select coalesce((value->>'next')::bigint,0) into seq from public.freshy_store where key='customer_sequence' for update;
   seq:=greatest(coalesce(seq,0),substring(original_code from 2)::bigint);
   insert into public.freshy_store(key,value) values('customer_sequence',jsonb_build_object('next',seq))
   on conflict(key) do update set value=excluded.value,updated_at=now();
   changed:=jsonb_set(changed,'{code}','""'::jsonb,true);
   select value into pool from public.freshy_store where key='customer_duplicate_code_pool' for update;
   pool:=coalesce(pool,'[]'::jsonb);
   if not pool ? original_code then pool:=pool||jsonb_build_array(original_code); end if;
   insert into public.freshy_store(key,value) values('customer_duplicate_code_pool',pool)
   on conflict(key) do update set value=excluded.value,updated_at=now();
  end if;
 end if;
 end if;
 perform set_config('freshy.duplicate_review','allowed',true);
 select jsonb_agg(case when x->>'id'=source_id then changed else x end order by ord)
 into v from jsonb_array_elements(v) with ordinality t(x,ord);
 update public.freshy_store set value=v,updated_at=now() where key='customers';
 perform set_config('freshy.duplicate_review','',true);
 insert into public.freshy_store(key,value) values('audit','[]') on conflict do nothing;
 update public.freshy_store set value=value||jsonb_build_array(jsonb_build_object(
 'id',gen_random_uuid()::text,'ts',event_time,'userId',actor_id,'userName',a->>'name',
 'action',case review_action when 'archive' then 'เก็บทะเบียนลูกค้าชื่อซ้ำ' when 'restore' then 'กู้คืนทะเบียนลูกค้า' else 'ยืนยันลูกค้าคนละคน' end,
 'detail',case when review_action='restore' then source_id else source_id||' → '||keep_id end,
 'codeReleased',recycled,'originalCode',original_code,'restoredCode',restored_code)),updated_at=now() where key='audit';
 return jsonb_build_object('action',review_action,'recycled',recycled,'originalCode',original_code,'restoredCode',restored_code);
end $$;
revoke all on function public.freshy_review_customer_duplicate(text,text,text,text,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.freshy_review_customer_duplicate(text,text,text,text,jsonb,jsonb,text) to service_role;

-- Recycle in the same serialized sequence as the legacy allocator. Burn a
-- reservation on interruption rather than issue it twice.
create or replace function public.freshy_customer_code_v2() returns text
language plpgsql security definer set search_path=pg_catalog,public as $$
declare actor jsonb; pool jsonb; candidate text; customers jsonb; sequence_number bigint;
begin
 perform pg_advisory_xact_lock(7248219);
 actor:=public.freshy_actor();
 if actor->>'role' is distinct from 'admin' and not (
 coalesce((actor#>>'{permissions,pages,customersNai}')::boolean,false) or
 coalesce((actor#>>'{permissions,pages,customersOther}')::boolean,false) or
 coalesce((actor#>>'{permissions,pages,debtorsNai}')::boolean,false) or
 coalesce((actor#>>'{permissions,pages,debtorsOther}')::boolean,false)
 ) then raise exception 'PAGE_FORBIDDEN' using errcode='42501'; end if;
 select value into pool from public.freshy_store where key='customer_duplicate_code_pool' for update;
 select value into customers from public.freshy_store where key='customers';
 for candidate in select x from jsonb_array_elements_text(coalesce(pool,'[]'::jsonb)) x order by substring(x from 2)::bigint loop
  pool:=pool-candidate;
  update public.freshy_store set value=pool,updated_at=now() where key='customer_duplicate_code_pool';
  if not exists(select 1 from jsonb_array_elements(coalesce(customers,'[]'::jsonb)) x where lower(trim(x->>'code'))=lower(candidate))
   and not public.freshy_customer_has_history('',candidate) then
   select coalesce((value->>'next')::bigint,0) into sequence_number from public.freshy_store where key='customer_sequence';
   sequence_number:=greatest(coalesce(sequence_number,0),substring(candidate from 2)::bigint);
   insert into public.freshy_store(key,value) values('customer_sequence',jsonb_build_object('next',sequence_number))
   on conflict(key) do update set value=excluded.value,updated_at=now();
   return candidate;
  end if;
 end loop;
 return public.freshy_customer_code();
end $$;
revoke all on function public.freshy_customer_code_v2() from public,anon;
grant execute on function public.freshy_customer_code_v2() to authenticated;

-- Protect the archive even against old clients sending freshy_apply updates.
create or replace function public.freshy_customer_duplicate_guard() returns trigger
language plpgsql set search_path=pg_catalog,public as $$
declare old_rows jsonb; new_rows jsonb; old_map jsonb; new_map jsonb; customer_map jsonb; row_data jsonb; existing jsonb; target jsonb;
begin
 if tg_op='DELETE' then
  if old.key='customers' and jsonb_array_length(old.value)>0 then raise exception 'CUSTOMER_DELETE_FORBIDDEN' using errcode='42501'; end if;
  return old;
 end if;
 if tg_op='UPDATE' and old.key in ('customers','debtors','cashsales') and old.key is distinct from new.key then raise exception 'COLLECTION_KEY_IMMUTABLE' using errcode='42501'; end if;
 if new.key not in ('customers','debtors','cashsales') then return new; end if;
 new_rows:=new.value;
 old_rows:=case when tg_op='UPDATE' then old.value else '[]'::jsonb end;
 select coalesce(jsonb_object_agg(x->>'id',x),'{}'::jsonb) into old_map from jsonb_array_elements(old_rows) x;
 if new.key='customers' then
  select coalesce(jsonb_object_agg(x->>'id',x),'{}'::jsonb) into new_map from jsonb_array_elements(new_rows) x;
  if (select count(*) from jsonb_object_keys(new_map))<>jsonb_array_length(new_rows) then raise exception 'DUPLICATE_CUSTOMER_ID'; end if;
  if exists(select 1 from jsonb_object_keys(old_map) as k(old_id) where not (new_map ? old_id)) then
   raise exception 'CUSTOMER_DELETE_FORBIDDEN' using errcode='42501';
  end if;
  if coalesce(current_setting('freshy.duplicate_review',true),'')<>'allowed' and exists(
   select 1 from jsonb_array_elements(new_rows) n
   cross join lateral (select old_map->(n->>'id') as o) prior
   where (n->'duplicateArchive' is distinct from o->'duplicateArchive')
      or (n->'duplicateDistinct' is distinct from o->'duplicateDistinct')
      or (n->'duplicateReviewHistory' is distinct from o->'duplicateReviewHistory')
      or (o ? 'duplicateArchive' and n is distinct from o)
  ) then raise exception 'CUSTOMER_ARCHIVE_IMMUTABLE' using errcode='42501'; end if;
  return new;
 end if;
 select coalesce(jsonb_object_agg(x->>'id',x),'{}'::jsonb) into customer_map from public.freshy_store s,jsonb_array_elements(s.value) x where s.key='customers';
 for row_data,existing in
  select n,o from jsonb_array_elements(new_rows) n
  cross join lateral (select old_map->(n->>'id') as o) prior
  where o is null or n->>'customerId' is distinct from o->>'customerId' or n->>'customerCode' is distinct from o->>'customerCode'
 loop
  if nullif(row_data->>'customerId','') is null then raise exception 'ACTIVE_CUSTOMER_REQUIRED' using errcode='42501'; end if;
  target:=customer_map->(row_data->>'customerId');
  if target is null or target ? 'duplicateArchive' then raise exception 'ACTIVE_CUSTOMER_REQUIRED' using errcode='42501'; end if;
  if new.key='cashsales' and row_data->>'customerCode' is distinct from target->>'code' then raise exception 'CUSTOMER_CODE_CONFLICT' using errcode='PT409'; end if;
 end loop;
 return new;
end $$;
revoke all on function public.freshy_customer_duplicate_guard() from public,anon,authenticated;
drop trigger if exists freshy_customer_duplicate_guard_trigger on public.freshy_store;
create trigger freshy_customer_duplicate_guard_trigger before insert or update or delete on public.freshy_store
for each row execute function public.freshy_customer_duplicate_guard();
commit;
