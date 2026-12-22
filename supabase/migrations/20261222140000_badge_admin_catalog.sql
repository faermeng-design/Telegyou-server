-- Private Telegram/Supabase mapping and owner badge administration.
create table if not exists public.profile_links (
  telegram_user_id bigint primary key,
  auth_user_id uuid not null unique references auth.users(id) on delete cascade,
  linked_at timestamptz not null default now()
);
create table if not exists public.profile_link_codes (
  auth_user_id uuid primary key references auth.users(id) on delete cascade,
  link_code text not null unique,
  expires_at timestamptz not null
);
create table if not exists public.test_quest_allowlist (
  telegram_user_id bigint primary key,
  created_at timestamptz not null default now()
);
create table if not exists public.badge_admins (
  telegram_user_id bigint primary key,
  created_at timestamptz not null default now()
);

alter table public.profile_links enable row level security;
alter table public.profile_link_codes enable row level security;
alter table public.test_quest_allowlist enable row level security;
alter table public.badge_admins enable row level security;
revoke all on public.profile_links, public.profile_link_codes, public.test_quest_allowlist, public.badge_admins
  from public, anon, authenticated;
grant all on public.profile_links, public.profile_link_codes, public.test_quest_allowlist, public.badge_admins
  to service_role;

-- Preserve any test-account links that predate this general profile-link table.
insert into public.profile_links (telegram_user_id, auth_user_id)
  select telegram_user_id, auth_user_id from public.test_quest_accounts
  on conflict do nothing;
insert into public.test_quest_allowlist (telegram_user_id)
  select telegram_user_id from public.test_quest_accounts
  on conflict do nothing;

-- Public badge catalog. Inventory ownership remains private in user_badges.
insert into public.badges (name, icon_url) values
  ('owner', 'https://raw.githubusercontent.com/faermeng-design/Telegyou/badges/badges/owner.png'),
  ('tester', 'https://raw.githubusercontent.com/faermeng-design/Telegyou/badges/badges/tester.png'),
  ('iconartist', 'https://raw.githubusercontent.com/faermeng-design/Telegyou/badges/badges/iconartist.png'),
  ('official', 'https://raw.githubusercontent.com/faermeng-design/Telegyou/badges/badges/mainchannel.png'),
  ('iconartist2', 'https://raw.githubusercontent.com/faermeng-design/Telegyou/badges/badges/iconartist2.png'),
  ('developer', 'https://raw.githubusercontent.com/faermeng-design/Telegyou/badges/badges/developer.png')
on conflict (name) do update set icon_url = excluded.icon_url;
