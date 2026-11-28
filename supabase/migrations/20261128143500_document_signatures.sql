begin;

create table if not exists public.freshy_signature_documents (
  document_id text primary key check (document_id ~ '^[0-9a-f]{64}$'),
  snapshot jsonb not null,
  document_hash text not null,
  preparer_id text not null,
  delivery_id text not null,
  updated_at timestamptz not null default clock_timestamp(),
  check (preparer_id <> delivery_id)
);

create table if not exists public.freshy_signature_events (
  id bigint generated always as identity primary key,
  document_id text not null references public.freshy_signature_documents(document_id),
  event_type text not null check (event_type in ('assigned', 'signed')),
  slot text check (slot in ('preparer', 'delivery')),
  actor_id text not null,
  actor_name text not null,
  occurred_at timestamptz not null default clock_timestamp(),
  details jsonb not null,
  check ((event_type = 'signed') = (slot is not null))
);

create unique index if not exists freshy_signature_one_per_slot
  on public.freshy_signature_events(document_id, slot) where event_type = 'signed';
create index if not exists freshy_signature_history on public.freshy_signature_events(document_id, id);
create index if not exists freshy_signature_inbox on public.freshy_signature_documents(updated_at desc, document_id desc);
create index if not exists freshy_signature_preparer on public.freshy_signature_documents(preparer_id);
create index if not exists freshy_signature_delivery on public.freshy_signature_documents(delivery_id);

alter table public.freshy_signature_documents enable row level security;
alter table public.freshy_signature_events enable row level security;
revoke all on public.freshy_signature_documents, public.freshy_signature_events from public, anon, authenticated;
revoke all on sequence public.freshy_signature_events_id_seq from public, anon, authenticated;

create or replace function public.freshy_signatures(
  operation text, target_id text default null, input jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  actor jsonb := public.freshy_actor();
  actor_id text := actor->>'id';
  admin boolean := actor->>'role' = 'admin';
  item public.freshy_signature_documents%rowtype;
  source jsonb;
  members jsonb;
  preparer jsonb;
  delivery jsonb;
  request_reason text;
  last_event_id bigint;
  expected_assignment text;
  signing_slot text;
  stroke jsonb;
  point jsonb;
  point_count integer := 0;
  first_point jsonb;
  has_movement boolean := false;
  log_entries jsonb;
  result jsonb;
  page_number integer;
  search_term text;
  confirmation constant text := 'ข้าพเจ้าได้อ่านเอกสารฉบับนี้และยืนยันลงลายมือชื่อในบทบาทที่ได้รับมอบหมาย';
begin
  if operation = 'list' then
    if coalesce(input->>'page','0') !~ '^[0-9]{1,5}$' then
      raise exception 'รูปแบบหน้าประวัติไม่ถูกต้อง' using errcode='PT400';
    end if;
    page_number := coalesce((input->>'page')::integer,0);
    search_term := left(trim(coalesce(input->>'q','')),150);
    select coalesce(jsonb_agg(to_jsonb(page) order by page."updatedAt" desc, page.id desc),'[]'::jsonb)
      into result from (
      select d.document_id as id, d.snapshot->>'docNo' as "docNo", d.snapshot->>'title' as title,
        d.updated_at as "updatedAt", (select count(*) from public.freshy_signature_events e
          where e.document_id=d.document_id and e.event_type='signed') as signed
      from public.freshy_signature_documents d
      where (admin or actor_id in (d.preparer_id,d.delivery_id))
        and (search_term='' or strpos(lower(concat_ws(' ',d.snapshot->>'docNo',d.snapshot->>'title')),lower(search_term))>0)
      order by d.updated_at desc,d.document_id desc limit 26 offset page_number*25
    ) page;
    return jsonb_build_object('records',result - 25,'hasMore',jsonb_array_length(result)>25);
  end if;

  if coalesce(target_id,'') !~ '^[0-9a-f]{64}$' then
    raise exception 'ไม่พบเอกสาร' using errcode='PT404';
  end if;

  if operation in ('assign','sign') then
    perform pg_advisory_xact_lock(hashtextextended('freshy_signature:'||target_id,0));
  end if;
  select * into item from public.freshy_signature_documents where document_id=target_id;

  if operation = 'assign' then
    if not admin then raise exception 'เฉพาะผู้ดูแลระบบเท่านั้นที่มอบหมายได้' using errcode='PT403'; end if;
    request_reason := trim(coalesce(input->>'reason',''));
    if length(request_reason) not between 1 and 500 then
      raise exception 'กรอกเหตุผลการมอบหมาย 1–500 ตัวอักษร' using errcode='PT400';
    end if;
    if exists(select 1 from public.freshy_signature_events e where e.document_id=target_id and e.event_type='signed'
      and ((e.slot='preparer' and item.preparer_id is distinct from input->>'preparerId')
        or (e.slot='delivery' and item.delivery_id is distinct from input->>'deliveryId'))) then
      raise exception 'ผู้ที่ลงนามแล้วเปลี่ยนตัวไม่ได้' using errcode='PT409';
    end if;
    select value into members from public.freshy_store where key='employees';
    select e into preparer from jsonb_array_elements(members) e where e->>'id'=input->>'preparerId'
      and e->>'role'='admin' and coalesce(e->>'status','active')='active'
      and exists(select 1 from auth.users u where lower(u.email)=lower(e->>'email') and u.email_confirmed_at is not null);
    select e into delivery from jsonb_array_elements(members) e where e->>'id'=input->>'deliveryId'
      and e->>'role'='staff' and coalesce(e->>'status','active')='active'
      and exists(select 1 from auth.users u where lower(u.email)=lower(e->>'email') and u.email_confirmed_at is not null);
    if preparer is null and item.preparer_id=input->>'preparerId' then
      select jsonb_build_object('id',e.actor_id,'name',e.actor_name) into preparer
        from public.freshy_signature_events e where e.document_id=target_id and e.slot='preparer' and e.event_type='signed';
    end if;
    if delivery is null and item.delivery_id=input->>'deliveryId' then
      select jsonb_build_object('id',e.actor_id,'name',e.actor_name) into delivery
        from public.freshy_signature_events e where e.document_id=target_id and e.slot='delivery' and e.event_type='signed';
    end if;
    if preparer is null or delivery is null or (preparer->>'id')=(delivery->>'id') then
      raise exception 'เลือกบัญชีผู้ดูแลและพนักงานที่เปิดใช้งานคนละบัญชี' using errcode='PT400';
    end if;
    if item.document_id is null then
      select value into source from public.freshy_store where key='document:'||target_id;
      if source is null then
        select e->'document' into source from public.freshy_store s, jsonb_array_elements(s.value) e
          where s.key='sentEmails' and e->>'type'='document' and e->>'id'='document:'||target_id;
      end if;
      if source is null or coalesce(source->>'schema','')<>'1' then
        raise exception 'ไม่พบสำเนาเอกสารที่บันทึกไว้' using errcode='PT404';
      end if;
      insert into public.freshy_signature_documents(document_id,snapshot,document_hash,preparer_id,delivery_id)
      values (target_id,source,encode(sha256(convert_to(source::text,'UTF8')),'hex'),preparer->>'id',delivery->>'id')
      returning * into item;
    else
      if item.preparer_id=preparer->>'id' and item.delivery_id=delivery->>'id' then
        return jsonb_build_object('id',target_id);
      end if;
      select max(e.id) into last_event_id from public.freshy_signature_events e
        where e.document_id=target_id and e.event_type='assigned';
      if last_event_id::text is distinct from input->>'assignmentId' then
        raise exception 'การมอบหมายเปลี่ยนแล้ว กรุณาเปิดเอกสารใหม่' using errcode='PT409';
      end if;
      update public.freshy_signature_documents set preparer_id=preparer->>'id',delivery_id=delivery->>'id',
        updated_at=clock_timestamp() where document_id=target_id returning * into item;
    end if;
    insert into public.freshy_signature_events(document_id,event_type,actor_id,actor_name,details)
    values (target_id,'assigned',actor_id,actor->>'name',jsonb_build_object(
      'preparerId',item.preparer_id,'preparerName',preparer->>'name','deliveryId',item.delivery_id,
      'deliveryName',delivery->>'name','reason',request_reason));
    return jsonb_build_object('id',target_id);
  end if;

  if item.document_id is null or (not admin and actor_id not in (item.preparer_id,item.delivery_id)) then
    raise exception 'ไม่พบเอกสารหรือไม่มีสิทธิ์เข้าถึง' using errcode='PT404';
  end if;
  select max(e.id)::text into expected_assignment from public.freshy_signature_events e
    where e.document_id=target_id and e.event_type='assigned';

  if operation = 'sign' then
    signing_slot := case when actor_id=item.preparer_id and admin then 'preparer'
      when actor_id=item.delivery_id and actor->>'role'='staff' then 'delivery' end;
    if signing_slot is null then
      raise exception 'เฉพาะบัญชีที่ได้รับมอบหมายเท่านั้นที่ลงนามได้' using errcode='PT403';
    end if;
    if (input->'confirmed') is distinct from 'true'::jsonb or input->>'hash' is distinct from item.document_hash
      or input->>'assignmentId' is distinct from expected_assignment then
      raise exception 'กรุณาเปิดเอกสารฉบับล่าสุดและยืนยันก่อนลงนาม' using errcode='PT409';
    end if;
    if exists(select 1 from public.freshy_signature_events e
      where e.document_id=target_id and e.slot=signing_slot and e.event_type='signed') then
      return jsonb_build_object('id',target_id,'alreadySigned',true);
    end if;
    if signing_slot='delivery' and not exists(select 1 from public.freshy_signature_events e
      where e.document_id=target_id and e.slot='preparer' and e.event_type='signed') then
      raise exception 'รอผู้จัดทำข้อมูลลงนามก่อน' using errcode='PT409';
    end if;
    if octet_length(coalesce((input->'strokes')::text,''))>50000
      or jsonb_typeof(input->'strokes') is distinct from 'array' then
      raise exception 'ลายมือชื่อมีรูปแบบไม่ถูกต้อง' using errcode='PT400';
    end if;
    if jsonb_array_length(input->'strokes') not between 1 and 48 then
      raise exception 'กรุณาเขียนลายมือชื่อใหม่' using errcode='PT400';
    end if;
    for stroke in select value from jsonb_array_elements(input->'strokes') loop
      if jsonb_typeof(stroke) is distinct from 'array' then
        raise exception 'เส้นลายมือชื่อไม่ถูกต้อง' using errcode='PT400';
      end if;
      if jsonb_array_length(stroke)=0 then
        raise exception 'เส้นลายมือชื่อว่าง' using errcode='PT400';
      end if;
      first_point := stroke->0;
      for point in select value from jsonb_array_elements(stroke) loop
        if jsonb_typeof(point) is distinct from 'array' then
          raise exception 'จุดลายมือชื่อไม่ถูกต้อง' using errcode='PT400';
        end if;
        if jsonb_array_length(point)<>2 or jsonb_typeof(point->0) is distinct from 'number'
          or jsonb_typeof(point->1) is distinct from 'number'
          or coalesce(point->>0,'') !~ '^(1000|[0-9]{1,3})$'
          or coalesce(point->>1,'') !~ '^(400|[0-3]?[0-9]{1,2})$' then
          raise exception 'พิกัดลายมือชื่อไม่ถูกต้อง' using errcode='PT400';
        end if;
        point_count := point_count+1;
        has_movement := has_movement or
          abs((point->>0)::integer-(first_point->>0)::integer)
          + abs((point->>1)::integer-(first_point->>1)::integer)>=8;
      end loop;
    end loop;
    if point_count not between 2 and 2500 or not has_movement then
      raise exception 'กรุณาเขียนลายมือชื่อบนหน้าจอ' using errcode='PT400';
    end if;
    insert into public.freshy_signature_events(document_id,event_type,slot,actor_id,actor_name,details)
    values (target_id,'signed',signing_slot,actor_id,actor->>'name',jsonb_build_object(
      'assignmentId',expected_assignment,'documentHash',item.document_hash,'confirmation',confirmation,
      'strokes',input->'strokes'));
    update public.freshy_signature_documents set updated_at=clock_timestamp() where document_id=target_id;
    return jsonb_build_object('id',target_id);
  end if;

  if operation not in ('detail','document') then
    raise exception 'คำขอไม่ถูกต้อง' using errcode='PT400';
  end if;
  if operation='document' then
    select coalesce(jsonb_agg(jsonb_build_object('slot',e.slot,'name',e.actor_name,'at',e.occurred_at,
      'strokes',e.details->'strokes') order by e.id),'[]'::jsonb) into result
      from public.freshy_signature_events e where e.document_id=target_id and e.event_type='signed';
    select e.details into source from public.freshy_signature_events e where e.id=expected_assignment::bigint;
    return jsonb_build_object('document',item.snapshot,'signing',jsonb_build_object(
      'hash',item.document_hash,'preparerName',source->>'preparerName','deliveryName',source->>'deliveryName',
      'signatures',result));
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id',e.id::text,'type',e.event_type,'slot',e.slot,
    'name',e.actor_name,'at',e.occurred_at,'details',e.details-'strokes') order by e.id),'[]'::jsonb)
    into log_entries from public.freshy_signature_events e where e.document_id=target_id;
  return jsonb_build_object('id',target_id,'docNo',item.snapshot->>'docNo','title',item.snapshot->>'title',
    'hash',item.document_hash,'assignmentId',expected_assignment,'preparerId',item.preparer_id,
    'deliveryId',item.delivery_id,'events',log_entries,'confirmation',confirmation,
    'slot',case when actor_id=item.preparer_id and admin then 'preparer'
      when actor_id=item.delivery_id and actor->>'role'='staff' then 'delivery' end);
end $$;

revoke all on function public.freshy_signatures(text,text,jsonb) from public, anon;
grant execute on function public.freshy_signatures(text,text,jsonb) to authenticated;

commit;
