begin;
set local lock_timeout='3s';
set local statement_timeout='20s';
select pg_advisory_xact_lock(7248219);
lock table public.freshy_store in share row exclusive mode;

select set_config('freshy.register_install_checksum',
 coalesce(jsonb_object_agg(key,encode(sha256(convert_to(value::text,'UTF8')),'hex')),'{}')::text,true)
from public.freshy_store;

-- New numbers share the existing sequence and transaction lock with normal writes.
create or replace function public.freshy_next_customer_code(customers jsonb) returns text
language plpgsql set search_path=pg_catalog,public as $$
declare serial bigint; highest bigint;
begin
 select coalesce(max(substring(code from '^C([0-9]{1,12})$')::bigint),0) into highest
 from (select code from jsonb_array_elements(customers) x
       cross join lateral (values (x->>'code'),(x#>>'{duplicateArchive,originalCode}')) codes(code)) c;
 select (value->>'next')::bigint into serial from public.freshy_store where key='customer_sequence';
 serial:=greatest(coalesce(serial,0),highest)+1;
 insert into public.freshy_store(key,value) values('customer_sequence',jsonb_build_object('next',serial))
 on conflict(key) do update set value=excluded.value,updated_at=now();
 return 'C'||case when serial<1000 then lpad(serial::text,3,'0') else serial::text end;
end $$;
revoke all on function public.freshy_next_customer_code(jsonb) from public,anon,authenticated;

create or replace function public.freshy_customer_code() returns text
language plpgsql security definer set search_path=pg_catalog,public as $$
declare actor jsonb; customers jsonb; available jsonb; code text;
begin
 perform pg_advisory_xact_lock(7248219);
 actor:=public.freshy_actor();
 if actor->>'role'<>'admin' and not (
   coalesce((actor#>>'{permissions,pages,customersNai}')::boolean,false)
   or coalesce((actor#>>'{permissions,pages,customersOther}')::boolean,false)
   or coalesce((actor#>>'{permissions,pages,debtorsNai}')::boolean,false)
   or coalesce((actor#>>'{permissions,pages,debtorsOther}')::boolean,false)
 ) then raise exception 'PAGE_FORBIDDEN' using errcode='42501'; end if;
 select value into customers from public.freshy_store where key='customers';
 select value into available from public.freshy_store where key='released_customer_codes';
 select candidate into code from jsonb_array_elements_text(coalesce(available,'[]')) as candidate
 where not exists (select 1 from jsonb_array_elements(coalesce(customers,'[]')) x
                   where upper(trim(x->>'code'))=upper(trim(candidate)))
 order by length(candidate),candidate limit 1;
 if code is null then return public.freshy_next_customer_code(coalesce(customers,'[]')); end if;
 update public.freshy_store set value=value-code,updated_at=now() where key='released_customer_codes';
 return code;
end $$;
revoke all on function public.freshy_customer_code() from public,anon;
grant execute on function public.freshy_customer_code() to authenticated;

-- The shared row writer cannot forge or erase archival metadata. Existing financial
-- records can still be collected or corrected, including on an archived account.
create or replace function public.freshy_customer_duplicate_guard() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare archived text[]; before_rows jsonb:='[]';
begin
 if tg_op='UPDATE' then before_rows:=old.value; end if;
 if new.key='customers' then
  if current_setting('freshy.customer_duplicate_write',true)='on' then return new; end if;
  if exists (
   select 1 from jsonb_array_elements(before_rows) a
   full join jsonb_array_elements(new.value) b on a->>'id'=b->>'id'
   where a->'duplicateArchive' is distinct from b->'duplicateArchive'
      or a->'legacyCashIds' is distinct from b->'legacyCashIds'
      or ((a ? 'duplicateArchive') and a->'code' is distinct from b->'code')
  ) then raise exception 'CUSTOMER_ARCHIVE_ADMIN_ONLY' using errcode='42501'; end if;
 elsif new.key in ('debtors','cashsales') then
  select array_agg(x->>'id') into archived from public.freshy_store s
  cross join lateral jsonb_array_elements(s.value) x
  where s.key='customers' and x ? 'duplicateArchive';
  if archived is not null and exists (
   select 1 from jsonb_array_elements(new.value) b
   where b->>'customerId'=any(archived)
     and not exists (select 1 from jsonb_array_elements(before_rows) a
                     where a->>'id'=b->>'id' and a->>'customerId'=b->>'customerId')
  ) then raise exception 'CUSTOMER_ARCHIVED' using errcode='PT409'; end if;
 end if;
 return new;
end $$;
revoke all on function public.freshy_customer_duplicate_guard() from public,anon,authenticated;
create or replace trigger freshy_customer_duplicate_guard before insert or update of value on public.freshy_store
for each row when (new.key in ('customers','debtors','cashsales')) execute function public.freshy_customer_duplicate_guard();

create or replace function public.freshy_customer_duplicates(
 action text, customer_id text default null, other_id text default null,
 expected_customer jsonb default null, expected_other jsonb default null, expected_revision text default null
) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
 actor jsonb:=public.freshy_actor(); customers jsonb; customer jsonb; other_customer jsonb;
 reviews jsonb; available jsonb; legacy_ids jsonb; code text; assigned_code text; updated_customer jsonb;
 revision text; pair_key text; event_name text; entry jsonb; released_code text;
begin
 if actor->>'role' is distinct from 'admin' then raise exception 'CUSTOMER_ARCHIVE_ADMIN_ONLY' using errcode='42501'; end if;
 if action='list' then
  return jsonb_build_object('reviews',coalesce((select value from public.freshy_store where key='customer_duplicate_reviews'),'{}'));
 end if;
 if action is null or action not in ('different','archive','restore') then raise exception 'INVALID_CUSTOMER_ACTION'; end if;
 if nullif(trim(customer_id),'') is null or length(customer_id)>160 then raise exception 'INVALID_CUSTOMER_ID'; end if;
 if action<>'restore' and (nullif(trim(other_id),'') is null or length(other_id)>160 or customer_id=other_id)
 then raise exception 'CUSTOMER_PAIR_REQUIRED'; end if;
 perform pg_advisory_xact_lock(7248219);
 actor:=public.freshy_actor();
 if actor->>'role' is distinct from 'admin' then raise exception 'CUSTOMER_ARCHIVE_ADMIN_ONLY' using errcode='42501'; end if;
 select coalesce(value->>'_resetRevision','') into revision from public.freshy_store where key='settings';
 if coalesce(revision,'') is distinct from coalesce(expected_revision,'') then raise exception 'RESET_STALE' using errcode='PT409'; end if;
 select value into customers from public.freshy_store where key='customers' for update;
 select x into customer from jsonb_array_elements(customers) x where x->>'id'=customer_id;
 if customer is null or customer is distinct from expected_customer then raise exception 'CUSTOMER_REGISTER_CHANGED' using errcode='PT409'; end if;
 select value into reviews from public.freshy_store where key='customer_duplicate_reviews';
 reviews:=coalesce(reviews,'{}');
 if action<>'restore' then
  select x into other_customer from jsonb_array_elements(customers) x where x->>'id'=other_id;
  if other_customer is null or other_customer is distinct from expected_other
    or (customer ? 'duplicateArchive') or (other_customer ? 'duplicateArchive')
  then raise exception 'CUSTOMER_REGISTER_CHANGED' using errcode='PT409'; end if;
  pair_key:=jsonb_build_array(least(customer_id,other_id),greatest(customer_id,other_id))::text;
 end if;

 if action='different' then
  reviews:=jsonb_set(reviews,array[pair_key],jsonb_build_object(
    'leftId',customer_id,'leftName',customer->>'name','rightId',other_id,'rightName',other_customer->>'name'),true);
  event_name:='ยืนยันลูกค้าคนละคน';
 else
  select value into available from public.freshy_store where key='released_customer_codes';
  available:=coalesce(available,'[]');
  if action='archive' then
   code:=coalesce(customer->>'code','');
   legacy_ids:=coalesce(customer->'legacyCashIds','[]');
   if trim(code)<>'' and not exists (
    select 1 from jsonb_array_elements(customers) x
    where x->>'id'<>customer_id and upper(trim(x->>'code'))=upper(trim(code))
   ) then
    select legacy_ids||coalesce(jsonb_agg(x->>'id'),'[]') into legacy_ids from public.freshy_store s
    cross join lateral jsonb_array_elements(s.value) x
    where s.key='cashsales' and x->>'id' is not null and coalesce(x->>'customerId','')=''
      and upper(trim(x->>'customerCode'))=upper(trim(code)) and trim(x->>'customerName')=trim(customer->>'name')
      and not exists (select 1 from jsonb_array_elements(customers) c where (c->'legacyCashIds') ? (x->>'id'));
    if not (available ? code) then available:=available||jsonb_build_array(code); end if;
    released_code:=code;
   end if;
   updated_customer:=customer||jsonb_build_object('code','','legacyCashIds',legacy_ids,'duplicateArchive',
     jsonb_build_object('originalCode',code,'keptId',other_id,'at',now(),'by',actor->>'id'));
   reviews:=reviews-pair_key;
   event_name:='เก็บชื่อซ้ำออกจากทะเบียน';
  else
   if not (customer ? 'duplicateArchive') then raise exception 'CUSTOMER_REGISTER_CHANGED' using errcode='PT409'; end if;
   code:=coalesce(customer#>>'{duplicateArchive,originalCode}','');
   if trim(code)<>'' and (available ? code) and not exists (
    select 1 from jsonb_array_elements(customers) x where upper(trim(x->>'code'))=upper(trim(code))
   ) then
    assigned_code:=code;
    available:=available-code;
   else
    assigned_code:=public.freshy_next_customer_code(customers);
   end if;
   updated_customer:=(customer-'duplicateArchive')||jsonb_build_object('code',assigned_code);
   event_name:='กู้คืนชื่อเข้าทะเบียน';
  end if;

  perform set_config('freshy.customer_duplicate_write','on',true);
  update public.freshy_store set value=(select jsonb_agg(case when x->>'id'=customer_id then updated_customer else x end order by ord)
    from jsonb_array_elements(customers) with ordinality as a(x,ord)),updated_at=now() where key='customers';
  perform set_config('freshy.customer_duplicate_write','off',true);

  insert into public.freshy_store(key,value) values('released_customer_codes',available)
  on conflict(key) do update set value=excluded.value,updated_at=now();
 end if;

 insert into public.freshy_store(key,value) values('customer_duplicate_reviews',reviews)
 on conflict(key) do update set value=excluded.value,updated_at=now();
 entry:=jsonb_build_object('id',gen_random_uuid()::text,'ts',now(),'userId',actor->>'id','userName',actor->>'name',
   'action',event_name,'detail',concat_ws(' · ',customer->>'name',nullif(code,''),other_customer->>'name',assigned_code));
 insert into public.freshy_store(key,value) values('audit',jsonb_build_array(entry))
 on conflict(key) do update set value=freshy_store.value||excluded.value,updated_at=now();
 return jsonb_build_object('payload',public.freshy_read(),'reviews',reviews,'code',assigned_code,'releasedCode',released_code);
end $$;
revoke all on function public.freshy_customer_duplicates(text,text,text,jsonb,jsonb,text) from public,anon;
grant execute on function public.freshy_customer_duplicates(text,text,text,jsonb,jsonb,text) to authenticated;

do $$
begin
 if (select coalesce(jsonb_object_agg(key,encode(sha256(convert_to(value::text,'UTF8')),'hex')),'{}')
     from public.freshy_store) is distinct from current_setting('freshy.register_install_checksum')::jsonb then
  raise exception 'CUSTOMER_REGISTER_INSTALL_CHANGED_DATA';
 end if;
 if has_function_privilege('anon','public.freshy_customer_duplicates(text,text,text,jsonb,jsonb,text)','execute')
  or not has_function_privilege('authenticated','public.freshy_customer_duplicates(text,text,text,jsonb,jsonb,text)','execute')
 then raise exception 'CUSTOMER_REGISTER_INSTALL_INVALID_GRANTS'; end if;
end $$;
notify pgrst, 'reload schema';
commit;
