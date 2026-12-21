# Запуск

1. Создайте проект на supabase.com.
2. SQL Editor -> вставьте весь `schema.sql` -> Run.
3. В приложении: `npm install @supabase/supabase-js`.
4. В `supabaseApi.js` впишите URL проекта и anon (publishable) ключ.
5. Пользователь должен войти в аккаунт через Supabase Auth, например:
   `await supabase.auth.signUp({ email, password })`
   или `await supabase.auth.signInWithPassword({ email, password })`
6. Загрузка: `await uploadBanner(file)`. Показ чужого профиля: `await getProfile(userId)`.

## Бейджи
Добавить в каталог и выдать человеку (в SQL Editor):

    insert into badges (name, icon_url) values ('Тестер', 'https://.../tester.png');
    insert into user_badges (user_id, badge_id) values ('UUID_ПОЛЬЗОВАТЕЛЯ', 1);

## Важно
Ключ `service_role` (secret) никогда не кладите в приложение: он даёт полный доступ к базе.
