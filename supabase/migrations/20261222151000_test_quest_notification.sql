-- Hidden test-build quest metadata allows the existing server-verified build quest to use the same notification inbox.
insert into public.quest_definitions
  (id, title, description, event_type, target_count, reward_type, reward_value, reward_label, enabled)
values
  ('test_build_badge', 'Тестовый квест Telegyou', 'Нажмите на номер сборки три раза.', 'app_open', 3, 'badge', 'avatar_artist', 'Художник аватара', false)
on conflict (id) do update set
  title = excluded.title, description = excluded.description, event_type = excluded.event_type,
  target_count = excluded.target_count, reward_type = excluded.reward_type, reward_value = excluded.reward_value,
  reward_label = excluded.reward_label, enabled = false, updated_at = now();