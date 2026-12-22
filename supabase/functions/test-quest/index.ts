import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

function randomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const authHeader = request.headers.get("Authorization") || "";
  if (!url || !anonKey || !serviceKey || !authHeader.startsWith("Bearer ")) {
    return json({ error: "not_configured_or_unauthorized" }, 401);
  }

  const callerClient = createClient(url, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await callerClient.auth.getUser();
  const user = authData.user;
  if (authError || !user) return json({ error: "invalid_session" }, 401);

  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let input: { action?: string; telegram_user_id?: number };
  try {
    input = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  if (input.action === "link_code") {
    const code = randomCode();
    const expiresAt = new Date(Date.now() + 20 * 60 * 1000).toISOString();
    const { error } = await admin.from("profile_link_codes").upsert({
      auth_user_id: user.id,
      link_code: code,
      expires_at: expiresAt,
    }, { onConflict: "auth_user_id" });
    if (error) return json({ error: "link_code_failed" }, 500);
    return json({ code, expires_at: expiresAt });
  }

  if (input.action === "status") {
    const { data: linked, error: linkError } = await admin
      .from("test_quest_accounts")
      .select("auth_user_id")
      .eq("auth_user_id", user.id)
      .maybeSingle();
    if (linkError) return json({ error: "status_failed" }, 500);
    if (!linked) return json({ eligible: false, taps: 0, completed: false });

    const { data: progress, error: progressError } = await admin
      .from("test_quest_progress")
      .select("tap_count")
      .eq("auth_user_id", user.id)
      .maybeSingle();
    if (progressError) return json({ error: "status_failed" }, 500);
    const taps = progress?.tap_count ?? 0;
    return json({ eligible: true, taps, completed: taps >= 3 });
  }

  if (input.action === "tap") {
    const { data: linked, error: linkError } = await admin
      .from("test_quest_accounts")
      .select("auth_user_id")
      .eq("auth_user_id", user.id)
      .maybeSingle();
    if (linkError) return json({ error: "quest_check_failed" }, 500);
    if (!linked) return json({ error: "not_eligible" }, 403);

    const { data: taps, error: tapError } = await admin
      .rpc("record_test_build_tap", { p_auth_user_id: user.id });
    if (tapError) return json({ error: "quest_progress_failed" }, 500);

    let awarded = false;
    if (Number(taps) >= 3) {
      const { data: badge, error: badgeError } = await admin
        .from("badges")
        .select("id")
        .eq("name", "avatar_artist")
        .single();
      if (badgeError || !badge) return json({ error: "test_badge_missing" }, 500);
      const { error: awardError } = await admin.from("user_badges").upsert({
        user_id: user.id,
        badge_id: badge.id,
      }, { onConflict: "user_id,badge_id", ignoreDuplicates: true });
      if (awardError) return json({ error: "award_failed" }, 500);
      awarded = true;
    }
    return json({ eligible: true, taps: Number(taps), completed: Number(taps) >= 3, awarded });
  }

  if (input.action === "admin_status") {
    const { data: linked, error: linkError } = await admin.from("profile_links")
      .select("telegram_user_id").eq("auth_user_id", user.id).maybeSingle();
    if (linkError) return json({ error: "admin_check_failed" }, 500);
    if (!linked) return json({ is_admin: false });
    const { data: allowed, error } = await admin.from("badge_admins")
      .select("telegram_user_id").eq("telegram_user_id", linked.telegram_user_id).maybeSingle();
    if (error) return json({ error: "admin_check_failed" }, 500);
    return json({ is_admin: !!allowed });
  }

  if (input.action === "admin_users" || input.action === "admin_grant"
      || input.action === "admin_link_account" || input.action === "legacy_sync") {
    const { data: linked, error: linkError } = await admin.from("profile_links")
      .select("telegram_user_id").eq("auth_user_id", user.id).maybeSingle();
    if (linkError) return json({ error: "admin_check_failed" }, 500);
    if (!linked) return json({ error: "admin_required" }, 403);
    const { data: allowed, error: adminError } = await admin.from("badge_admins")
      .select("telegram_user_id").eq("telegram_user_id", linked.telegram_user_id).maybeSingle();
    if (adminError) return json({ error: "admin_check_failed" }, 500);
    if (!allowed) return json({ error: "admin_required" }, 403);

    if (input.action === "admin_users") {
      const offset = Math.max(0, Math.min(1000000, Number(input.offset) || 0));
      const { data: users, error: usersError } = await admin.from("profiles")
        .select("id,username,created_at,active_badge_id")
        .order("created_at", { ascending: false }).range(offset, offset + 199);
      if (usersError) return json({ error: "users_failed" }, 500);
      const { data: links, error: linksError } = await admin.from("profile_links")
        .select("telegram_user_id,auth_user_id");
      if (linksError) return json({ error: "links_failed" }, 500);
      const { data: badges, error: badgesError } = await admin.from("badges")
        .select("id,name,icon_url").order("name");
      if (badgesError) return json({ error: "badges_failed" }, 500);
      const telegramByAuth = new Map((links || []).map((row) => [row.auth_user_id, row.telegram_user_id]));
      return json({
        users: (users || []).map((row) => ({
          ...row, telegram_user_id: telegramByAuth.get(row.id) ?? null,
        })),
        badges: badges || [],
        next_offset: (users || []).length === 200 ? offset + 200 : null,
      });
    }

    if (input.action === "admin_link_account") {
      const code = String(input.code || "");
      const telegramId = Number(input.telegram_user_id);
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(code)
          || !Number.isSafeInteger(telegramId) || telegramId <= 0)
        return json({ error: "invalid_link" }, 400);
      const { data: pending, error: pendingError } = await admin.from("profile_link_codes")
        .select("auth_user_id").eq("link_code", code).gt("expires_at", new Date().toISOString()).maybeSingle();
      if (pendingError) return json({ error: "link_lookup_failed" }, 500);
      if (!pending) return json({ error: "link_code_invalid_or_expired" }, 404);
      const { error: saveError } = await admin.from("profile_links").upsert({
        telegram_user_id: telegramId, auth_user_id: pending.auth_user_id, linked_at: new Date().toISOString(),
      }, { onConflict: "telegram_user_id" });
      if (saveError) return json({ error: "link_save_failed" }, 500);
      const { data: testAccount } = await admin.from("test_quest_allowlist")
        .select("telegram_user_id").eq("telegram_user_id", telegramId).maybeSingle();
      if (testAccount) {
        const { error: testError } = await admin.from("test_quest_accounts").upsert({
          telegram_user_id: telegramId, auth_user_id: pending.auth_user_id,
        }, { onConflict: "telegram_user_id" });
        if (testError) return json({ error: "test_link_save_failed" }, 500);
      }
      await admin.from("profile_link_codes").delete().eq("auth_user_id", pending.auth_user_id);
      return json({ linked: true, test_account: !!testAccount });
    }

    if (input.action === "admin_grant") {
      const targetId = String(input.user_id || "");
      const badgeName = String(input.badge_name || "");
      if (!/^[0-9a-f-]{36}$/i.test(targetId) || !/^[a-z0-9_]{1,48}$/.test(badgeName))
        return json({ error: "invalid_grant" }, 400);
      const { data: badge, error: badgeError } = await admin.from("badges")
        .select("id").eq("name", badgeName).maybeSingle();
      if (badgeError) return json({ error: "badge_lookup_failed" }, 500);
      if (!badge) return json({ error: "unknown_badge" }, 404);
      const { error: grantError } = await admin.from("user_badges").upsert({
        user_id: targetId, badge_id: badge.id,
      }, { onConflict: "user_id,badge_id", ignoreDuplicates: true });
      if (grantError) return json({ error: "grant_failed" }, 500);
      return json({ granted: true });
    }

    const response = await fetch("https://raw.githubusercontent.com/faermeng-design/Telegyou/badges/badges.json");
    if (!response.ok) return json({ error: "legacy_badges_unavailable" }, 502);
    const legacy = await response.json();
    const assignments = legacy?.users || {};
    const { data: links, error: linksError } = await admin.from("profile_links")
      .select("telegram_user_id,auth_user_id");
    if (linksError) return json({ error: "legacy_links_failed" }, 500);
    const authByTelegram = new Map((links || []).map((row) => [String(row.telegram_user_id), row.auth_user_id]));
    let migrated = 0;
    for (const [telegramId, badgeName] of Object.entries(assignments)) {
      const authUserId = authByTelegram.get(String(telegramId));
      if (!authUserId) continue;
      const { data: badge } = await admin.from("badges").select("id")
        .eq("name", String(badgeName)).maybeSingle();
      if (!badge) continue;
      const { error: awardError } = await admin.from("user_badges").upsert({
        user_id: authUserId, badge_id: badge.id,
      }, { onConflict: "user_id,badge_id", ignoreDuplicates: true });
      if (awardError) return json({ error: "legacy_migration_failed" }, 500);
      migrated++;
    }
    return json({ migrated });
  }

  if (input.action === "profile_badge") {
    const telegramUserId = Number(input.telegram_user_id);
    if (!Number.isSafeInteger(telegramUserId) || telegramUserId <= 0) {
      return json({ error: "invalid_profile_id" }, 400);
    }
    const { data: linked, error: linkError } = await admin
      .from("profile_links")
      .select("auth_user_id")
      .eq("telegram_user_id", telegramUserId)
      .maybeSingle();
    if (linkError) return json({ error: "profile_badge_failed" }, 500);
    if (!linked) return json({ badge: null });

    const { data: profile, error: profileError } = await admin
      .from("profiles")
      .select("active_badge_id")
      .eq("id", linked.auth_user_id)
      .maybeSingle();
    if (profileError) return json({ error: "profile_badge_failed" }, 500);
    if (!profile?.active_badge_id) return json({ badge: null });

    const { data: badge, error: badgeError } = await admin
      .from("badges")
      .select("id,name,icon_url")
      .eq("id", profile.active_badge_id)
      .maybeSingle();
    if (badgeError) return json({ error: "profile_badge_failed" }, 500);
    return json({ badge: badge ?? null });
  }

  return json({ error: "unknown_action" }, 400);
});
