begin;
set local lock_timeout = '2s';
set local statement_timeout = '8s';
lock table public.freshy_store in share row exclusive mode;

do $change$
declare before_fingerprint text;
begin
  select md5(string_agg(md5(key) || md5(value::text), '' order by key))
  into before_fingerprint from public.freshy_store;

  if exists (
    select 1 from pg_trigger
    where tgrelid = 'public.freshy_store'::regclass and tgname = 'freshy_cap_audit_trigger'
      and tgfoid = 'public.freshy_cap_audit()'::regprocedure and not tgisinternal
  ) then
    alter table public.freshy_store disable trigger freshy_cap_audit_trigger;
  end if;

  revoke execute on function public.freshy_cap_audit(), public.freshy_emit_signal()
    from public, anon, authenticated;

  if before_fingerprint is distinct from (
    select md5(string_agg(md5(key) || md5(value::text), '' order by key)) from public.freshy_store
  ) then
    raise exception 'ACC stored data changed';
  end if;

  if has_function_privilege('anon','public.freshy_emit_signal()','execute')
    or has_function_privilege('authenticated','public.freshy_emit_signal()','execute')
    or has_function_privilege('anon','public.freshy_cap_audit()','execute')
    or has_function_privilege('authenticated','public.freshy_cap_audit()','execute')
  then
    raise exception 'Unexpected execute privilege';
  end if;
end $change$;
commit;
