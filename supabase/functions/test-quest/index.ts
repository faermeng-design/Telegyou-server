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

    const { data: previous, error: previousError } = await admin.from("test_quest_progress")
      .select("tap_count").eq("auth_user_id", user.id).maybeSingle();
    if (previousError) return json({ error: "quest_progress_failed" }, 500);
    const wasCompleted = Number(previous?.tap_count || 0) >= 3;
    const { data: taps, error: tapError } = await admin
      .rpc("record_test_build_tap", { p_auth_user_id: user.id });
    if (tapError) return json({ error: "quest_progress_failed" }, 500);

    let awarded = false;
    let notification = null;
    if (Number(taps) >= 3) {
      const { data: badge, error: badgeError } = await admin
        .from("badges")
        .select("id,display_name,icon_emoji,icon_url")
        .eq("name", "avatar_artist")
        .single();
      if (badgeError || !badge) return json({ error: "test_badge_missing" }, 500);
      const { error: awardError } = await admin.from("user_badges").upsert({
        user_id: user.id,
        badge_id: badge.id,
      }, { onConflict: "user_id,badge_id", ignoreDuplicates: true });
      if (awardError) return json({ error: "award_failed" }, 500);
      awarded = true;
      if (!wasCompleted) {
        const { data: created, error: notificationError } = await admin.from("quest_notifications").insert({
          auth_user_id: user.id, quest_id: "test_build_badge", title: "Тестовый квест Telegyou",
          reward_type: "badge", reward_value: "avatar_artist",
          reward_label: badge.display_name || "Художник аватара", reward_icon_url: badge.icon_url || null,
        }).select("id,quest_id,title,reward_type,reward_value,reward_label,reward_icon_url,created_at").single();
        if (notificationError) return json({ error: "quest_notification_failed" }, 500);
        notification = { ...created, reward_icon: badge.icon_emoji || "🎨" };
      }
    }
    return json({ eligible: true, taps: Number(taps), completed: Number(taps) >= 3, awarded, notification });
  }


  if (input.action === "quest_sync") {
    const [{ data: definitions, error: definitionsError }, { data: progressRows, error: progressError }, { data: notifications, error: notificationsError }] = await Promise.all([
      admin.from("quest_definitions").select("id,title,description,event_type,target_count,reward_type,reward_value,reward_label,reward_icon_url").eq("enabled", true).order("id"),
      admin.from("quest_progress").select("quest_id,progress,completed_at").eq("auth_user_id", user.id),
      admin.from("quest_notifications").select("id,quest_id,title,reward_type,reward_value,reward_label,reward_icon_url,created_at").eq("auth_user_id", user.id).is("read_at", null).order("created_at", { ascending: true }).limit(50),
    ]);
    if (definitionsError || progressError || notificationsError) return json({ error: "quest_sync_failed" }, 500);
    const badgeNames = [...new Set((definitions || []).filter((row) => row.reward_type === "badge").map((row) => row.reward_value))];
    const { data: badgeRows } = badgeNames.length
      ? await admin.from("badges").select("name,display_name,icon_emoji,icon_url").in("name", badgeNames)
      : { data: [] };
    const badgesByName = new Map((badgeRows || []).map((row) => [row.name, row]));
    const progressByQuest = new Map((progressRows || []).map((row) => [row.quest_id, row]));
    const quests = (definitions || []).map((row) => {
      const progress = progressByQuest.get(row.id);
      const badge = row.reward_type === "badge" ? badgesByName.get(row.reward_value) : null;
      return {
        id: row.id, title: row.title, desc: row.description, event_type: row.event_type,
        target: row.target_count, progress: progress?.progress ?? 0,
        completed: !!progress?.completed_at,
        reward: row.reward_type ? {
          type: row.reward_type, value: row.reward_value,
          label: row.reward_label || badge?.display_name || row.reward_value,
          icon: badge?.icon_emoji || "🏅", icon_url: row.reward_icon_url || badge?.icon_url || "",
        } : null,
      };
    });
    const enrichedNotifications = (notifications || []).map((row) => {
      const badge = row.reward_type === "badge" ? badgesByName.get(row.reward_value) : null;
      return { ...row, reward_label: row.reward_label || badge?.display_name || row.reward_value,
        reward_icon: badge?.icon_emoji || "🏅", reward_icon_url: row.reward_icon_url || badge?.icon_url || "" };
    });
    return json({ quests, notifications: enrichedNotifications });
  }

  if (input.action === "quest_event") {
    const eventType = String(input.event_type || "");
    const eventKey = String(input.event_key || crypto.randomUUID());
    if (!["app_open", "message_sent", "message_received", "message_activity"].includes(eventType)
        || !/^[A-Za-z0-9:_-]{1,128}$/.test(eventKey)) return json({ error: "invalid_quest_event" }, 400);
    const { data: result, error } = await admin.rpc("record_quest_event", {
      p_auth_user_id: user.id, p_event_type: eventType, p_event_key: eventKey,
    });
    if (error) return json({ error: "quest_event_failed" }, 500);
    const completed = Array.isArray(result?.completed) ? result.completed : [];
    for (const item of completed) {
      if (item.reward_type !== "badge" || !item.reward_value) continue;
      const { data: badge } = await admin.from("badges").select("display_name,icon_emoji,icon_url").eq("name", item.reward_value).maybeSingle();
      if (badge) {
        item.reward_label = item.reward_label || badge.display_name || item.reward_value;
        item.reward_icon = badge.icon_emoji || "🏅";
        item.reward_icon_url = item.reward_icon_url || badge.icon_url || "";
      }
    }
    return json(result || { duplicate: false, completed: [] });
  }

  if (input.action === "quest_ack") {
    const ids = Array.isArray(input.notification_ids)
      ? input.notification_ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, 50)
      : [];
    if (ids.length) {
      const { error } = await admin.from("quest_notifications").update({ read_at: new Date().toISOString() })
        .eq("auth_user_id", user.id).in("id", ids).is("read_at", null);
      if (error) return json({ error: "quest_ack_failed" }, 500);
    }
    return json({ acknowledged: ids.length });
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
      || input.action === "admin_link_account" || input.action === "legacy_sync"
      || input.action === "admin_save_quest" || input.action === "admin_sync_badge_assets") {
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
        .select("id,name,display_name,icon_emoji,icon_url").order("display_name");
      if (badgesError) return json({ error: "badges_failed" }, 500);
      const { data: inventory, error: inventoryError } = await admin.from("user_badges").select("user_id");
      if (inventoryError) return json({ error: "inventory_failed" }, 500);
      const telegramByAuth = new Map((links || []).map((row) => [row.auth_user_id, row.telegram_user_id]));
      const inventoryCounts = new Map();
      for (const row of inventory || []) inventoryCounts.set(row.user_id, (inventoryCounts.get(row.user_id) || 0) + 1);
      return json({
        users: (users || []).map((row) => ({
          ...row, telegram_user_id: telegramByAuth.get(row.id) ?? null,
          inventory_count: inventoryCounts.get(row.id) || 0,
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


    if (input.action === "admin_save_quest") {
      const questId = String(input.quest_id || "");
      const title = String(input.title || "").trim();
      const eventType = String(input.event_type || "");
      const targetCount = Number(input.target_count);
      const rewardType = input.reward_type == null || input.reward_type === "" ? null : String(input.reward_type);
      const rewardValue = input.reward_value == null || input.reward_value === "" ? null : String(input.reward_value);
      if (!/^[a-z0-9_-]{1,64}$/.test(questId) || title.length < 1 || title.length > 120
          || !["app_open", "message_sent", "message_received", "message_activity"].includes(eventType)
          || !Number.isSafeInteger(targetCount) || targetCount < 1 || targetCount > 1000000
          || (rewardType != null && !["badge", "color", "bg", "fx"].includes(rewardType))
          || ((rewardType == null) !== (rewardValue == null))) return json({ error: "invalid_quest" }, 400);
      const payload = {
        id: questId, title, description: String(input.description || "").slice(0, 1000),
        event_type: eventType, target_count: targetCount, reward_type: rewardType, reward_value: rewardValue,
        reward_label: input.reward_label == null ? null : String(input.reward_label).slice(0, 120),
        reward_icon_url: input.reward_icon_url == null ? null : String(input.reward_icon_url).slice(0, 1000),
        enabled: input.enabled !== false, updated_at: new Date().toISOString(),
      };
      const { error } = await admin.from("quest_definitions").upsert(payload, { onConflict: "id" });
      if (error) return json({ error: "quest_save_failed" }, 500);
      return json({ saved: true, quest_id: questId });
    }

    if (input.action === "admin_sync_badge_assets") {
      const assets = [
        { source: "badges/owner.png", path: "badges/owner.png", type: "image/png" },
        { source: "badges/owner.svg", path: "badges/owner.svg", type: "image/svg+xml" },
        { source: "badges/tester.png", path: "badges/tester.png", type: "image/png" },
        { source: "badges/iconartist.png", path: "badges/iconartist.png", type: "image/png" },
        { source: "badges/iconartist.svg", path: "badges/iconartist.svg", type: "image/svg+xml" },
        { source: "badges/iconartist2.png", path: "badges/iconartist2.png", type: "image/png" },
        { source: "badges/iconartist_anim.webp", path: "badges/iconartist_anim.webp", type: "image/webp" },
        { source: "badges/mainchannel.png", path: "badges/mainchannel.png", type: "image/png" },
        { source: "badges/mainchannel.svg", path: "badges/mainchannel.svg", type: "image/svg+xml" },
        { source: "badges/developer.png", path: "badges/developer.png", type: "image/png" },
        { source: "badges/telegyou_notify.png", path: "badges/telegyou_notify.png", type: "image/png" },
        { source: "mod/telegyou-avatar.jpg", path: "badges/avatar_artist.jpg", type: "image/jpeg", branch: "feature/plugins-7391" },
      ];
      const uploaded = [];
      for (const asset of assets) {
        const branch = asset.branch || "badges";
        const response = await fetch(`https://raw.githubusercontent.com/faermeng-design/Telegyou/${branch}/${asset.source}`);
        if (!response.ok) return json({ error: "badge_asset_source_failed", path: asset.source }, 502);
        const bytes = new Uint8Array(await response.arrayBuffer());
        const { error } = await admin.storage.from("badge-assets").upload(asset.path, bytes, {
          contentType: asset.type, upsert: true, cacheControl: "3600",
        });
        if (error) return json({ error: "badge_asset_upload_failed", path: asset.path }, 500);
        uploaded.push(asset.path);
      }
      const catalog = [
        { name: "owner", display_name: "Owner", icon_emoji: "👑", path: "badges/owner.png" },
        { name: "tester", display_name: "Tester", icon_emoji: "🖊️", path: "badges/tester.png" },
        { name: "iconartist", display_name: "Icon Artist", icon_emoji: "🎨", path: "badges/iconartist.png" },
        { name: "iconartist2", display_name: "Icon Artist 2", icon_emoji: "🎨", path: "badges/iconartist2.png" },
        { name: "official", display_name: "Official Channel", icon_emoji: "📢", path: "badges/mainchannel.png" },
        { name: "developer", display_name: "Разработчик", icon_emoji: "🛠️", path: "badges/developer.png" },
        { name: "avatar_artist", display_name: "Художник аватара", icon_emoji: "🎨", path: "badges/avatar_artist.jpg" },
      ];
      for (const badge of catalog) {
        const iconUrl = admin.storage.from("badge-assets").getPublicUrl(badge.path).data.publicUrl;
        const { error } = await admin.from("badges").update({
          display_name: badge.display_name, icon_emoji: badge.icon_emoji, icon_url: iconUrl,
        }).eq("name", badge.name);
        if (error) return json({ error: "badge_catalog_update_failed", badge: badge.name }, 500);
      }
      return json({ uploaded: uploaded.length, catalog: catalog.length });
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
