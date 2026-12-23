create table if not exists public.badge_entities (
  entity_username text primary key
    check (entity_username ~ '^[A-Za-z0-9_]{5,32}$'),
  badge_id bigint not null references public.badges(id) on delete restrict,
  assigned_at timestamptz not null default now()
);

alter table public.badge_entities enable row level security;
revoke all on table public.badge_entities from anon, authenticated;

insert into public.badge_entities(entity_username, badge_id)
select entity.entity_username, badge.id
from (values ('telegyoumod'), ('telegyouserverconnectionbot')) as entity(entity_username)
cross join public.badges badge
where badge.name = 'official'
on conflict (entity_username) do update
set badge_id = excluded.badge_id, assigned_at = now();
