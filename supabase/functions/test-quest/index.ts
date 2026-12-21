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
    const { error } = await admin.from("test_quest_links").upsert({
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

  if (input.action === "profile_badge") {
    const telegramUserId = Number(input.telegram_user_id);
    if (!Number.isSafeInteger(telegramUserId) || telegramUserId <= 0) {
      return json({ error: "invalid_profile_id" }, 400);
    }
    const { data: linked, error: linkError } = await admin
      .from("test_quest_accounts")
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
