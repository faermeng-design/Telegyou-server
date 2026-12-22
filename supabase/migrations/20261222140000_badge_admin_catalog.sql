-- Private owner grant list. Telegram IDs are added only in the Supabase project, never in this repository or APK.
create table if not exists public.badge_admins (
  telegram_user_id bigint primary key,
  created_at timestamptz not null default now()
);
alter table public.badge_admins enable row level security;
revoke all on public.badge_admins from public, anon, authenticated;
grant all on public.badge_admins to service_role;

-- Public badge catalog. Ownership remains private in user_badges.
insert into public.badges (name, icon_url) values
  ('owner', 'https://raw.githubusercontent.com/faermeng-design/Telegyou/badges/badges/owner.png'),
  ('tester', 'https://raw.githubusercontent.com/faermeng-design/Telegyou/badges/badges/tester.png'),
  ('iconartist', 'https://raw.githubusercontent.com/faermeng-design/Telegyou/badges/badges/iconartist.png'),
  ('official', 'https://raw.githubusercontent.com/faermeng-design/Telegyou/badges/badges/mainchannel.png'),
  ('iconartist2', 'https://raw.githubusercontent.com/faermeng-design/Telegyou/badges/badges/iconartist2.png'),
  ('developer', 'https://raw.githubusercontent.com/faermeng-design/Telegyou/badges/badges/developer.png')
on conflict (name) do update set icon_url = excluded.icon_url;
