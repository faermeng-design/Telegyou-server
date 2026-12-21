# Файлы сервера Telegyou

В архиве две серверные части:

- миграция Supabase: личный инвентарь, безопасное надевание бейджа и таблицы тестового квеста;
- Edge Function `test-quest`: выдаёт временный код привязки, проверяет allowlist, считает нажатия и после третьего нажатия выдаёт бейдж `avatar_artist`.

Секретный ключ Supabase в файлы не включён. Edge Function получает `SUPABASE_SERVICE_ROLE_KEY` из окружения Supabase и проверяет JWT вызывающего пользователя. Не добавляй service-role key ни в репозиторий, ни в приложение.

## Куда загрузить

Скопируй содержимое архива в корень `faermeng-design/Telegyou-server`, сохранив структуру `supabase/`. Если в репозитории уже есть `supabase/config.toml`, добавь в него блок `[functions.test-quest]`, не затирая остальные настройки.

После push проверь в Supabase Dashboard, что интеграция выполнила миграцию и развернула Edge Function. GitHub-интеграция Supabase применяет новые файлы миграций из `supabase/migrations`, а Edge Functions развёртываются только если они объявлены в конфигурации. Для production-ветки нужно включить Deploy to production в настройках GitHub-интеграции. Документация: [Supabase GitHub integration](https://supabase.com/docs/guides/deployment/branching/github-integration).

Если автоматическое развёртывание не настроено, выполни миграцию из Supabase SQL Editor и разверни функцию через Supabase CLI. В Supabase Auth также включи Anonymous sign-ins: клиент использует анонимную Supabase-сессию, отдельную для каждого аккаунта Telegram на устройстве.

## Как связать три тестовых аккаунта

Telegram ID не записаны в исходный код или APK. Для теста каждый аккаунт должен получить код через действие `link_code` Edge Function и передать его владельцу проекта в личном чате Telegram. Владелец проверяет, от какого Telegram-аккаунта пришёл код, и выполняет SQL в Supabase SQL Editor, подставив ID этого аккаунта и код:

```sql
with linked as (
  select auth_user_id
  from public.test_quest_links
  where link_code = 'ВСТАВЬ_ОДНОРАЗОВЫЙ_КОД'
    and expires_at > now()
)
insert into public.test_quest_accounts (telegram_user_id, auth_user_id)
select 123456789, auth_user_id from linked
on conflict (telegram_user_id) do update
  set auth_user_id = excluded.auth_user_id, linked_at = now();

delete from public.test_quest_links
where link_code = 'ВСТАВЬ_ОДНОРАЗОВЫЙ_КОД';
```

Повтори это для трёх тестовых ID. Таблица привязок закрыта от `anon` и `authenticated`; клиент не может добавить себя в allowlist. Не отправляй коды в публичные чаты. Коды истекают через 20 минут.

## Что делает функция

- `link_code` создаёт одноразовый код для текущей Supabase-сессии;
- `status` возвращает прогресс только если текущая сессия заранее связана с тестовым Telegram ID;
- `tap` атомарно считает нажатия на номер версии и при достижении трёх начисляет `avatar_artist` в `user_badges`;
- `profile_badge` возвращает только надетый бейдж указанного Telegram-профиля, не раскрывая его инвентарь.

Номер Telegram ID не принимается для начисления награды: функция сопоставляет `auth.uid()` из проверенного Supabase JWT с закрытой таблицей тестовых аккаунтов. Повторные вызовы после третьего нажатия не создают дубликаты.

## Появится ли квест в приложении

Один этот серверный архив не добавляет квест в меню. Для видимости нужны клиентские изменения в `Telegyou`: обработчик нажатия номера сборки должен вызывать действие `tap`, а экран квестов — запрашивать `status` и показывать карточку только для связанных аккаунтов. Без этих изменений миграция и функция будут готовы на сервере, но квест не появится в меню и нажатия не будут учитываться.
