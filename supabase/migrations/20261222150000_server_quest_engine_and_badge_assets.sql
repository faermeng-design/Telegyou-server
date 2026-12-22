-- Server authority for Telegyou quests, reward inventory, and private quest notifications.
alter table public.badges add column if not exists display_name text;
alter table public.badges add column if not exists icon_emoji text;

update public.badges set display_name = coalesce(display_name, case name
  when 'avatar_artist' then 'Художник аватара'
  when 'developer' then 'Разработчик'
  when 'iconartist' then 'Icon Artist'
  when 'iconartist2' then 'Icon Artist 2'
  when 'official' then 'Official Channel'
  when 'owner' then 'Owner'
  when 'tester' then 'Tester'
  else name end);
update public.badges set icon_emoji = coalesce(icon_emoji, case name
  when 'avatar_artist' then '🎨'
  when 'developer' then '🛠️'
  when 'iconartist' then '🎨'
  when 'iconartist2' then '🎨'
  when 'official' then '📢'
  when 'owner' then '👑'
  when 'tester' then '🧪'
  else '🏅' end);

create table if not exists public.quest_definitions (
  id text primary key check (id ~ '^[a-z0-9_-]{1,64}$'),
  title text not null,
  description text not null default '',
  event_type text not null check (event_type in ('app_open','message_sent','message_received','message_activity')),
  target_count integer not null check (target_count between 1 and 1000000),
  reward_type text,
  reward_value text,
  reward_label text,
  reward_icon_url text,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((reward_type is null and reward_value is null) or
         (reward_type in ('badge','color','bg','fx') and reward_value is not null))
);
create table if not exists public.quest_progress (
  auth_user_id uuid not null references auth.users(id) on delete cascade,
  quest_id text not null references public.quest_definitions(id) on delete cascade,
  progress integer not null default 0 check (progress >= 0),
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (auth_user_id, quest_id)
);
create table if not exists public.quest_event_receipts (
  auth_user_id uuid not null references auth.users(id) on delete cascade,
  event_key text not null check (char_length(event_key) between 1 and 128),
  event_type text not null,
  created_at timestamptz not null default now(),
  primary key (auth_user_id, event_key)
);
create table if not exists public.user_quest_rewards (
  auth_user_id uuid not null references auth.users(id) on delete cascade,
  quest_id text not null references public.quest_definitions(id) on delete cascade,
  reward_type text not null,
  reward_value text not null,
  reward_label text,
  reward_icon_url text,
  granted_at timestamptz not null default now(),
  primary key (auth_user_id, quest_id)
);
create table if not exists public.quest_notifications (
  id bigint generated always as identity primary key,
  auth_user_id uuid not null references auth.users(id) on delete cascade,
  quest_id text not null references public.quest_definitions(id) on delete cascade,
  title text not null,
  reward_type text,
  reward_value text,
  reward_label text,
  reward_icon_url text,
  created_at timestamptz not null default now(),
  read_at timestamptz
);

alter table public.quest_definitions enable row level security;
alter table public.quest_progress enable row level security;
alter table public.quest_event_receipts enable row level security;
alter table public.user_quest_rewards enable row level security;
alter table public.quest_notifications enable row level security;
revoke all on public.quest_definitions, public.quest_progress, public.quest_event_receipts,
  public.user_quest_rewards, public.quest_notifications from anon, authenticated;
grant all on public.quest_definitions, public.quest_progress, public.quest_event_receipts,
  public.user_quest_rewards, public.quest_notifications to service_role;

create index if not exists quest_notifications_unread_idx
  on public.quest_notifications (auth_user_id, created_at desc) where read_at is null;
create index if not exists quest_progress_completed_idx
  on public.quest_progress (auth_user_id, completed_at);

insert into public.quest_definitions
  (id, title, description, event_type, target_count, reward_type, reward_value, reward_label, reward_icon_url, enabled)
values ('welcome', 'Добро пожаловать в Telegyou', 'Откройте Telegyou.', 'app_open', 1, null, null, null, null, true)
on conflict (id) do update set
  title = excluded.title, description = excluded.description, event_type = excluded.event_type,
  target_count = excluded.target_count, reward_type = excluded.reward_type,
  reward_value = excluded.reward_value, reward_label = excluded.reward_label,
  reward_icon_url = excluded.reward_icon_url, enabled = excluded.enabled, updated_at = now();

create or replace function public.record_quest_event(
  p_auth_user_id uuid,
  p_event_type text,
  p_event_key text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  q record;
  v_progress integer;
  v_completed_at timestamptz;
  v_notification_id bigint;
  v_completed jsonb := '[]'::jsonb;
begin
  if p_auth_user_id is null
     or p_event_type not in ('app_open','message_sent','message_received','message_activity')
     or p_event_key is null or char_length(p_event_key) < 1 or char_length(p_event_key) > 128 then
    raise exception 'invalid quest event' using errcode = '22023';
  end if;

  insert into public.quest_event_receipts (auth_user_id, event_key, event_type)
  values (p_auth_user_id, p_event_key, p_event_type)
  on conflict (auth_user_id, event_key) do nothing;
  if not found then
    return jsonb_build_object('duplicate', true, 'completed', v_completed);
  end if;

  for q in
    select id, title, target_count, reward_type, reward_value, reward_label, reward_icon_url
    from public.quest_definitions
    where enabled and event_type = p_event_type
    order by id
  loop
    insert into public.quest_progress (auth_user_id, quest_id, progress, completed_at, updated_at)
    values (p_auth_user_id, q.id, least(1, q.target_count),
      case when q.target_count = 1 then now() else null end, now())
    on conflict (auth_user_id, quest_id) do update set
      progress = least(public.quest_progress.progress + 1, q.target_count),
      completed_at = case when public.quest_progress.progress + 1 >= q.target_count
                          then now() else null end,
      updated_at = now()
    where public.quest_progress.completed_at is null
    returning progress, completed_at into v_progress, v_completed_at;

    if not found or v_progress < q.target_count or v_completed_at is null then
      continue;
    end if;

    if q.reward_type is not null and q.reward_value is not null then
      insert into public.user_quest_rewards
        (auth_user_id, quest_id, reward_type, reward_value, reward_label, reward_icon_url)
      values
        (p_auth_user_id, q.id, q.reward_type, q.reward_value, q.reward_label, q.reward_icon_url)
      on conflict (auth_user_id, quest_id) do nothing;

      if q.reward_type = 'badge' then
        insert into public.user_badges (user_id, badge_id)
        select p_auth_user_id, b.id from public.badges b where b.name = q.reward_value
        on conflict (user_id, badge_id) do nothing;
      end if;
    end if;

    insert into public.quest_notifications
      (auth_user_id, quest_id, title, reward_type, reward_value, reward_label, reward_icon_url)
    values
      (p_auth_user_id, q.id, q.title, q.reward_type, q.reward_value, q.reward_label, q.reward_icon_url)
    returning id into v_notification_id;

    v_completed := v_completed || jsonb_build_array(jsonb_build_object(
      'notification_id', v_notification_id,
      'quest_id', q.id,
      'title', q.title,
      'reward_type', q.reward_type,
      'reward_value', q.reward_value,
      'reward_label', q.reward_label,
      'reward_icon_url', q.reward_icon_url
    ));
  end loop;

  return jsonb_build_object('duplicate', false, 'completed', v_completed);
end;
$$;
revoke all on function public.record_quest_event(uuid,text,text) from public, anon, authenticated;
grant execute on function public.record_quest_event(uuid,text,text) to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('badge-assets', 'badge-assets', true, 8388608,
        array['image/png','image/jpeg','image/webp','image/svg+xml'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
