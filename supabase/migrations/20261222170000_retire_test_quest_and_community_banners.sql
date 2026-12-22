-- Retire the old test-build quest and separate public banner submissions from profiles.
drop table if exists public.test_quest_progress cascade;
drop table if exists public.test_quest_accounts cascade;
drop table if exists public.test_quest_allowlist cascade;
drop table if exists public.test_quest_links cascade;
drop function if exists public.record_test_build_tap(uuid);
delete from public.quest_definitions where id = 'test_build_badge';

create table if not exists public.community_banners (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  banner_path text not null unique,
  created_at timestamptz not null default now(),
  constraint community_banner_owned_path check (starts_with(banner_path, user_id::text || '/'))
);
alter table public.community_banners enable row level security;
revoke all on public.community_banners from anon, authenticated;
grant select on public.community_banners to anon, authenticated;
grant insert (user_id, banner_path) on public.community_banners to authenticated;
drop policy if exists "community banners are public" on public.community_banners;
create policy "community banners are public" on public.community_banners
  for select to anon, authenticated using (true);
drop policy if exists "submit own community banner" on public.community_banners;
create policy "submit own community banner" on public.community_banners
  for insert to authenticated with check (user_id = (select auth.uid()));

insert into public.community_banners (user_id, banner_path)
select id, banner_path from public.profiles where banner_path is not null
on conflict (banner_path) do nothing;

alter table public.badges add column if not exists description text;
update public.badges set description = case name
  when 'owner' then 'Владелец Telegyou.'
  when 'avatar_artist' then 'Автор аватара Telegyou.'
  when 'developer' then 'Разработчик Telegyou.'
  when 'tester' then 'Тестер Telegyou.'
  when 'official' then 'Официальный канал Telegyou.'
  when 'iconartist' then 'Автор значков Telegyou.'
  when 'iconartist2' then 'Автор значков Telegyou.'
  else coalesce(nullif(description, ''), 'Бейдж Telegyou.')
end
where description is null or description = '';
update public.badges set icon_url = '' where name = 'developer';
