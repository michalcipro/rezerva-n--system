-- Bezpečnostní audit 28. 11. 2026.

-- 1) Nové funkce ve schématu public nesmí být spustitelné pro kohokoli s veřejným klíčem (anon) nebo
--    přihlášeného uživatele (authenticated), dokud to migrace výslovně nepovolí. Dosud je zavírají jen ručně
--    udržované seznamy REVOKE v předchozích migracích – zapomenutá nová funkce (nebo nové přetížení se změněnými
--    parametry) by jinak byla volatelná přes /rest/v1/rpc. Funkce aplikace volá jen server (service_role).
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated;

-- 2) Záznamy o provedených příkazech (ochrana proti dvojímu provedení) se drží 400 dní místo 30. Po smazání
--    záznamu by šlo stejný příkaz (a tedy stejná ID nových záznamů) poslat znovu. Stejná signatura funkce
--    → zůstávají i dosavadní oprávnění (jen service_role).
create or replace function public.app_maintenance()
returns void
language sql
security definer
set search_path = app, public
as $$
  delete from app.applied_commands where at < now() - interval '400 days';
  delete from app.command_log where at < now() - interval '13 months';
$$;

-- 3) Přihlašování heslem: heslo zadané dřív, než byl e-mail ověřený, mohl zadat kdokoli – stačí zaregistrovat
--    cizí e-mail s vlastním heslem (Supabase Auth: POST /auth/v1/signup) a počkat, až se jeho majitel poprvé
--    přihlásí kódem nebo odkazem. Tím se e-mail ověří a útočníkovo heslo by dál platilo (převzetí účtu předem,
--    včetně účtu vlastníka platformy nebo majitele provozovny). Při prvním ověření e-mailu se proto heslo zahodí;
--    skutečný majitel schránky si ho nastaví až přihlášený (aplikace sama nabídne). Účty založené serverem
--    (pozvánka majitele) vznikají už ověřené a bez hesla.
create or replace function app.clear_unverified_password()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.encrypted_password := null;
  return new;
end $$;

drop trigger if exists app_clear_unverified_password on auth.users;
create trigger app_clear_unverified_password
  before update on auth.users
  for each row
  when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
  execute function app.clear_unverified_password();
