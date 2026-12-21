-- Telegyou: private inventory, equip RPC, and a server-authoritative test quest.
-- Safe to re-run on projects that already have the profiles/badges tables.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique check (char_length(username) between 3 and 24),
  banner_path text,
  active_badge_id bigint,
  created_at timestamptz not null default now(),
  constraint own_banner check (banner_path is null or starts_with(banner_path, id::text || '/'))
);

alter table public.profiles add column if not exists banner_path text;
alter table public.profiles add column if not exists active_badge_id bigint;

create table if not exists public.badges (
  id bigint generated always as identity primary key,
  name text not null unique,
  icon_url text not null
);

create table if not exists public.user_badges (
  user_id uuid not null references public.profiles(id) on delete cascade,
  badge_id bigint not null references public.badges(id) on delete cascade,
  obtained_at timestamptz not null default now(),
  primary key (user_id, badge_id)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'owns_active_badge') then
    alter table public.profiles
      add constraint owns_active_badge
      foreign key (id, active_badge_id)
      references public.user_badges (user_id, badge_id)
      on delete set null (active_badge_id);
  end if;
end $$;

-- These tables contain the server-side account pairing and quest counter.
-- Client roles receive no grants or RLS policies on them.
create table if not exists public.test_quest_accounts (
  telegram_user_id bigint primary key,
  auth_user_id uuid not null unique references auth.users(id) on delete cascade,
  linked_at timestamptz not null default now()
);

create table if not exists public.test_quest_links (
  auth_user_id uuid primary key references auth.users(id) on delete cascade,
  link_code text not null unique,
  expires_at timestamptz not null
);

create table if not exists public.test_quest_progress (
  auth_user_id uuid primary key references auth.users(id) on delete cascade,
  tap_count smallint not null default 0 check (tap_count between 0 and 3),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.badges enable row level security;
alter table public.user_badges enable row level security;
alter table public.test_quest_accounts enable row level security;
alter table public.test_quest_links enable row level security;
alter table public.test_quest_progress enable row level security;

revoke all on public.profiles, public.badges, public.user_badges,
  public.test_quest_accounts, public.test_quest_links, public.test_quest_progress
  from anon, authenticated;
grant select on public.profiles, public.badges to anon, authenticated;
grant select on public.user_badges to authenticated;
grant insert (id, banner_path) on public.profiles to authenticated;
grant update (username, banner_path, active_badge_id) on public.profiles to authenticated;
grant all on public.profiles, public.badges, public.user_badges,
  public.test_quest_accounts, public.test_quest_links, public.test_quest_progress
  to service_role;

drop policy if exists "profiles are public" on public.profiles;
create policy "profiles are public" on public.profiles
  for select to anon, authenticated using (true);

drop policy if exists "badges are public" on public.badges;
create policy "badges are public" on public.badges
  for select to anon, authenticated using (true);

drop policy if exists "inventory is public" on public.user_badges;
drop policy if exists "read own inventory" on public.user_badges;
create policy "read own inventory" on public.user_badges
  for select to authenticated using (user_id = (select auth.uid()));

drop policy if exists "insert own profile" on public.profiles;
create policy "insert own profile" on public.profiles
  for insert to authenticated with check (id = (select auth.uid()));

drop policy if exists "update own profile" on public.profiles;
create policy "update own profile" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id) values (new.id) on conflict (id) do nothing;
  return new;
end $$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'on_auth_user_created') then
    create trigger on_auth_user_created after insert on auth.users
      for each row execute function public.handle_new_user();
  end if;
end $$;

insert into public.profiles (id) select id from auth.users on conflict do nothing;

-- Only authenticated owners may equip a badge already present in their inventory.
create or replace function public.equip_badge(p_badge_id bigint)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'authentication required' using errcode = '42501';
  end if;
  if p_badge_id is not null and not exists (
    select 1 from public.user_badges ub
    where ub.user_id = (select auth.uid()) and ub.badge_id = p_badge_id
  ) then
    raise exception 'badge is not in caller inventory' using errcode = '42501';
  end if;
  update public.profiles set active_badge_id = p_badge_id
    where id = (select auth.uid());
  if not found then raise exception 'profile not found'; end if;
end $$;
revoke all on function public.equip_badge(bigint) from public, anon;
grant execute on function public.equip_badge(bigint) to authenticated;

-- Edge Function only: increment once per request, capped at three taps.
create or replace function public.record_test_build_tap(p_auth_user_id uuid)
returns smallint language plpgsql security definer set search_path = '' as $$
declare result_count smallint;
begin
  if not exists (
    select 1 from public.test_quest_accounts a where a.auth_user_id = p_auth_user_id
  ) then
    raise exception 'account is not on the test allowlist' using errcode = '42501';
  end if;
  insert into public.test_quest_progress (auth_user_id, tap_count, updated_at)
  values (p_auth_user_id, 1, now())
  on conflict (auth_user_id) do update
    set tap_count = least(public.test_quest_progress.tap_count + 1, 3), updated_at = now()
  returning tap_count into result_count;
  return result_count;
end $$;
revoke all on function public.record_test_build_tap(uuid) from public, anon, authenticated;
grant execute on function public.record_test_build_tap(uuid) to service_role;

-- Test badge: the app avatar artwork is used as its metadata icon.
insert into public.badges (name, icon_url)
values (
  'avatar_artist',
  'https://raw.githubusercontent.com/faermeng-design/Telegyou/feature/plugins-7391/mod/telegyou-avatar.jpg'
)
on conflict (name) do update set icon_url = excluded.icon_url;

-- No client INSERT/UPDATE/DELETE policy exists for user_badges. The test-quest
-- Edge Function writes an award only after checking the private allowlist.
