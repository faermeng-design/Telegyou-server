-- Выполнить целиком в Supabase: SQL Editor -> New query -> Run

-- ПРОФИЛИ
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique check (char_length(username) between 3 and 24),
  banner_path text,
  active_badge_id bigint,
  created_at timestamptz not null default now(),
  -- можно указать только файл из своей папки
  constraint own_banner check (banner_path is null or starts_with(banner_path, id::text || '/'))
);

-- БЕЙДЖИ (каталог) и ИНВЕНТАРЬ (кто чем владеет)
create table public.badges (
  id bigint generated always as identity primary key,
  name text not null unique,
  icon_url text not null
);

create table public.user_badges (
  user_id uuid not null references public.profiles(id) on delete cascade,
  badge_id bigint not null references public.badges(id) on delete cascade,
  obtained_at timestamptz not null default now(),
  primary key (user_id, badge_id)
);

-- надеть можно только тот бейдж, который есть в инвентаре
alter table public.profiles
  add constraint owns_active_badge
  foreign key (id, active_badge_id)
  references public.user_badges (user_id, badge_id)
  on delete set null (active_badge_id);

-- ПРАВА ДОСТУПА
alter table public.profiles enable row level security;
alter table public.badges enable row level security;
alter table public.user_badges enable row level security;

revoke all on public.profiles, public.badges, public.user_badges from anon, authenticated;
grant select on public.profiles, public.badges, public.user_badges to anon, authenticated;
grant update (username, banner_path, active_badge_id) on public.profiles to authenticated;
grant all on public.profiles, public.badges, public.user_badges to service_role;

create policy "profiles are public" on public.profiles for select using (true);
create policy "badges are public" on public.badges for select using (true);
create policy "inventory is public" on public.user_badges for select using (true);
create policy "update own profile" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));
-- В инвентарь выдаёт только админ/сервер: политики на insert специально нет.

-- ПРОФИЛЬ СОЗДАЁТСЯ САМ ПРИ РЕГИСТРАЦИИ
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id) values (new.id);
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- профили для уже зарегистрированных
insert into public.profiles (id) select id from auth.users on conflict do nothing;

-- ХРАНИЛИЩЕ БАННЕРОВ: видят все, лимит 3 МБ, только картинки
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('banners', 'banners', true, 3145728,
        array['image/png','image/jpeg','image/webp','image/gif']);

create policy "upload own banner" on storage.objects for insert to authenticated
  with check (bucket_id = 'banners' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "list own banner" on storage.objects for select to authenticated
  using (bucket_id = 'banners' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "delete own banner" on storage.objects for delete to authenticated
  using (bucket_id = 'banners' and (storage.foldername(name))[1] = (select auth.uid())::text);
