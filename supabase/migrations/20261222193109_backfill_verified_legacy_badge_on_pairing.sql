create or replace function public.complete_telegram_pairing(p_link_code text,p_telegram_user_id bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_target uuid; v_source uuid; v_existing uuid;
begin
  if p_telegram_user_id is null or p_telegram_user_id <= 0 or p_link_code is null or p_link_code !~ '^[A-Za-z0-9_-]{16,64}$' then raise exception 'invalid_pairing'; end if;
  select c.auth_user_id into v_target from public.profile_link_codes c where c.link_code=p_link_code and c.expires_at>now() for update;
  if v_target is null then raise exception 'pairing_code_invalid_or_expired'; end if;
  select l.auth_user_id into v_existing from public.profile_links l where l.telegram_user_id=p_telegram_user_id for update;
  if exists(select 1 from public.profile_links where auth_user_id=v_target and telegram_user_id<>p_telegram_user_id) then raise exception 'account_already_linked_to_another_telegram'; end if;
  v_source:=v_existing;
  if v_source is not null and v_source<>v_target then
    insert into public.quest_progress(auth_user_id,quest_id,progress,completed_at,updated_at)
      select v_target,s.quest_id,s.progress,s.completed_at,s.updated_at from public.quest_progress s where s.auth_user_id=v_source
      on conflict(auth_user_id,quest_id) do update set progress=greatest(public.quest_progress.progress,excluded.progress),completed_at=coalesce(public.quest_progress.completed_at,excluded.completed_at),updated_at=greatest(public.quest_progress.updated_at,excluded.updated_at);
    insert into public.quest_event_receipts(auth_user_id,event_key,event_type,created_at)
      select v_target,s.event_key,s.event_type,s.created_at from public.quest_event_receipts s where s.auth_user_id=v_source on conflict(auth_user_id,event_key) do nothing;
    insert into public.user_quest_rewards(auth_user_id,quest_id,reward_type,reward_value,reward_label,reward_icon_url,granted_at)
      select v_target,s.quest_id,s.reward_type,s.reward_value,s.reward_label,s.reward_icon_url,s.granted_at from public.user_quest_rewards s where s.auth_user_id=v_source on conflict(auth_user_id,quest_id) do nothing;
    insert into public.quest_notifications(auth_user_id,quest_id,title,reward_type,reward_value,reward_label,reward_icon_url,created_at,read_at)
      select v_target,s.quest_id,s.title,s.reward_type,s.reward_value,s.reward_label,s.reward_icon_url,s.created_at,s.read_at from public.quest_notifications s where s.auth_user_id=v_source;
    insert into public.user_badges(user_id,badge_id,obtained_at)
      select v_target,s.badge_id,s.obtained_at from public.user_badges s where s.user_id=v_source on conflict(user_id,badge_id) do nothing;
    update public.profiles target set active_badge_id=source.active_badge_id from public.profiles source
      where target.id=v_target and source.id=v_source and source.active_badge_id is not null
      and exists(select 1 from public.user_badges b where b.user_id=v_target and b.badge_id=source.active_badge_id)
      and target.active_badge_id is null;
  end if;
  select l.auth_user_id into v_existing from public.profile_links l where l.auth_user_id=v_target and l.telegram_user_id<>p_telegram_user_id;
  if v_existing is not null then raise exception 'account_already_linked_to_another_telegram'; end if;
  insert into public.profile_links(telegram_user_id,auth_user_id,linked_at) values(p_telegram_user_id,v_target,now())
    on conflict(telegram_user_id) do update set auth_user_id=excluded.auth_user_id,linked_at=excluded.linked_at;
  insert into public.user_badges(user_id,badge_id,obtained_at)
    select v_target,b.id,l.assigned_at from public.legacy_telegram_badges l join public.badges b on b.name=l.badge_name
    where l.telegram_user_id=p_telegram_user_id on conflict(user_id,badge_id) do nothing;
  delete from public.profile_link_codes where auth_user_id=v_target;
  return jsonb_build_object('linked',true,'restored_from_previous_install',v_source is not null and v_source<>v_target);
end; $$;
revoke all on function public.complete_telegram_pairing(text,bigint) from public,anon,authenticated;
grant execute on function public.complete_telegram_pairing(text,bigint) to service_role;