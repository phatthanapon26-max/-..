-- PROPOSAL ONLY. DO NOT RUN ON PRODUCTION without approved preview, verified backup,
-- permission review and rollback plan. This intentionally disables ALL category
-- and full reset RPC calls, including for admins, until fresh step-up authorization
-- is implemented. The normal debt/payment/record routes are not edited.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '8s';

do $guard$
begin
 if to_regprocedure('public.freshy_reset(jsonb,text,text,boolean)') is null then
    raise exception 'ACC reset signature not verified; abort';
 end if;
end $guard$;

create or replace function public.freshy_reset(
 categories jsonb, confirmation_code text, expected_revision text, full_reset boolean default false
) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
 raise exception 'ACC_DATA_RESET_DISABLED' using errcode='42501';
end $$;

revoke execute on function public.freshy_reset(jsonb,text,text,boolean) from public, anon, authenticated;

do $verify$
begin
 if has_function_privilege('anon','public.freshy_reset(jsonb,text,text,boolean)','EXECUTE')
    or has_function_privilege('authenticated','public.freshy_reset(jsonb,text,text,boolean)','EXECUTE') then
    raise exception 'ACC reset permission remains; abort';
 end if;
end $verify$;
commit;
