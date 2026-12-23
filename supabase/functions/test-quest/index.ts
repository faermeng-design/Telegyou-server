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

async function syncBadgeAssets(admin: any) {
  const uploaded = 0;
  const required = [
    "badges/owner.png", "badges/tester.png", "badges/iconartist.png",
    "badges/iconartist2.png", "badges/mainchannel.png", "badges/developer.svg",
  ];
  const { data: existing, error } = await admin.storage.from("badge-assets").list("badges", { limit: 100 });
  if (error) return { error: "badge_asset_list_failed" };
  const present = new Set((existing || []).map((item: any) => item.name));
  const missing = required.filter((path) => !present.has(path.slice("badges/".length)));
  if (missing.length) return { error: "badge_asset_missing", paths: missing };
  const catalog = [
    { name: "owner", display_name: "Owner", description: "Этот пользователь владелец мода", icon_emoji: "👑", path: "badges/owner.png" },
    { name: "tester", display_name: "Tester", description: "Этот человек тестирует мод", icon_emoji: "🧪", path: "badges/tester.png" },
    { name: "iconartist", display_name: "Icon Artist", description: "Этот человек нарисовал основную иконку приложения", icon_emoji: "🎨", path: "badges/iconartist.png" },
    { name: "iconartist2", display_name: "Icon Artist 2", description: "Этот человек нарисовал иконки приложения Telegyou", icon_emoji: "🎨", path: "badges/iconartist2.png" },
    { name: "official", display_name: "Official Channel", description: "Этот канал является официальным источником Telegyou", icon_emoji: "📢", path: "badges/mainchannel.png" },
    { name: "developer", display_name: "Разработчик", description: "Этот пользователь разработчик мода", icon_emoji: "🛠️", path: "badges/developer.svg" },
    { name: "avatar_artist", display_name: "Художник аватара", description: "Автор аватара Telegyou.", icon_emoji: "🎨", path: "badges/iconartist.png" },
  ];
  for (const badge of catalog) {
    const { error } = await admin.from("badges").update({
      display_name: badge.display_name, description: badge.description, icon_emoji: badge.icon_emoji,
      icon_url: admin.storage.from("badge-assets").getPublicUrl(badge.path).data.publicUrl,
    }).eq("name", badge.name);
    if (error) return { error: "badge_catalog_update_failed", badge: badge.name };
  }
  return { uploaded, catalog: catalog.length };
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

  let input: { action?: string; telegram_user_id?: number; offset?: number; search?: string; user_id?: string; badge_name?: string; username?: string; };
  try {
    input = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  if (input.action === "server_stats") {
    const [{ count, error: countError }, { data: linked, error: linkError }] = await Promise.all([
      admin.from("profile_links").select("telegram_user_id", { count: "exact", head: true }),
      admin.from("profile_links").select("auth_user_id").eq("auth_user_id", user.id).maybeSingle(),
    ]);
    if (countError || linkError) return json({ error: "server_stats_failed" }, 500);
    return json({ connected: !!linked, connected_users: count ?? 0 });
  }

  // Return only the Telegram ID linked to this authenticated anonymous profile.
  // The client uses this to safely migrate the legacy shared session to its owning account.
  if (input.action === "account_identity") {
    const { data: linked, error } = await admin.from("profile_links")
      .select("telegram_user_id").eq("auth_user_id", user.id).maybeSingle();
    if (error) return json({ error: "account_identity_failed" }, 500);
    return json({ linked: !!linked, telegram_user_id: linked?.telegram_user_id ?? null });
  }

  if (input.action === "entity_badge") {
    const username = String(input.username || "").replace(/^@+/, "").toLowerCase();
    if (!/^[a-z0-9_]{5,32}$/.test(username)) return json({ error: "invalid_username" }, 400);
    const { data, error } = await admin.from("badge_entities")
      .select("badges(id,name,display_name,description,icon_emoji,icon_url)")
      .eq("entity_username", username).maybeSingle();
    if (error) return json({ error: "entity_badge_failed" }, 500);
    return json({ badge: data?.badges ?? null });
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

  if (["quest_sync", "quest_event", "quest_ack", "profile_badge"].includes(String(input.action || ""))) {
    const { data: linked, error: linkError } = await admin.from("profile_links")
      .select("telegram_user_id").eq("auth_user_id", user.id).maybeSingle();
    if (linkError) return json({ error: "telegram_link_check_failed" }, 500);
    if (!linked) return json({ error: "telegram_link_required" }, 403);
  }

  if (input.action === "status" || input.action === "tap") {
    return json({ error: "test_quest_disabled" }, 410);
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

  if (input.action === "admin_users" || input.action === "admin_grant" || input.action === "admin_revoke"
      || input.action === "admin_link_account" || input.action === "legacy_sync"
      || input.action === "admin_save_quest" || input.action === "admin_sync_badge_assets" || input.action === "admin_entity_grant" || input.action === "legacy_sync") {
    const { data: linked, error: linkError } = await admin.from("profile_links")
      .select("telegram_user_id").eq("auth_user_id", user.id).maybeSingle();
    if (linkError) return json({ error: "admin_check_failed" }, 500);
    if (!linked) return json({ error: "admin_required" }, 403);
    const { data: allowed, error: adminError } = await admin.from("badge_admins")
      .select("telegram_user_id").eq("telegram_user_id", linked.telegram_user_id).maybeSingle();
    if (adminError) return json({ error: "admin_check_failed" }, 500);
    if (!allowed) return json({ error: "admin_required" }, 403);

    if (input.action === "admin_entity_grant") {
      const username = String(input.username || "").replace(/^@+/, "").toLowerCase();
      const badgeName = String(input.badge_name || "");
      if (!/^[a-z0-9_]{5,32}$/.test(username)) return json({ error: "invalid_username" }, 400);
      if (!badgeName) {
        const { error } = await admin.from("badge_entities").delete().eq("entity_username", username);
        if (error) return json({ error: "entity_badge_remove_failed" }, 500);
        return json({ granted: false, entity_username: username });
      }
      if (!/^[a-z0-9_]{1,48}$/.test(badgeName)) return json({ error: "invalid_badge" }, 400);
      const { data: badge, error: badgeError } = await admin.from("badges")
        .select("id,name").eq("name", badgeName).maybeSingle();
      if (badgeError) return json({ error: "badge_lookup_failed" }, 500);
      if (!badge) return json({ error: "unknown_badge" }, 404);
      const { error } = await admin.from("badge_entities").upsert({
        entity_username: username, badge_id: badge.id, assigned_at: new Date().toISOString(),
      }, { onConflict: "entity_username" });
      if (error) return json({ error: "entity_badge_grant_failed" }, 500);
      return json({ granted: true, entity_username: username, badge_name: badge.name });
    }

    if (input.action === "legacy_sync") {
      const { data: awards, error: awardError } = await admin.from("legacy_telegram_badges")
        .select("telegram_user_id,badge_name");
      if (awardError) return json({ error: "legacy_awards_read_failed" }, 500);
      const { data: links, error: linksError } = await admin.from("profile_links")
        .select("telegram_user_id,auth_user_id");
      if (linksError) return json({ error: "legacy_links_failed" }, 500);
      const authByTelegram = new Map((links || []).map((row: any) => [String(row.telegram_user_id), row.auth_user_id]));
      let migrated = 0;
      for (const award of awards || []) {
        const authUserId = authByTelegram.get(String(award.telegram_user_id));
        if (!authUserId) continue;
        const { data: badge, error: badgeError } = await admin.from("badges")
          .select("id").eq("name", award.badge_name).maybeSingle();
        if (badgeError) return json({ error: "legacy_badge_lookup_failed" }, 500);
        if (!badge) continue;
        const { error } = await admin.from("user_badges").upsert({
          user_id: authUserId, badge_id: badge.id,
        }, { onConflict: "user_id,badge_id", ignoreDuplicates: true });
        if (error) return json({ error: "legacy_award_copy_failed" }, 500);
        migrated++;
      }
      return json({ migrated, source: "legacy_telegram_badges" });
    }

    if (input.action === "admin_users") {
      const offset = Math.max(0, Math.min(1000000, Number(input.offset) || 0));
      const search = String(input.search || "").trim().replace(/^@+/, "").slice(0, 64);
      let users = [];
      let nextOffset = null;
      if (search) {
        if (/^\d{1,19}$/.test(search)) {
          const telegramId = Number(search);
          if (!Number.isSafeInteger(telegramId) || telegramId <= 0) return json({ error: "invalid_telegram_id" }, 400);
          const { data: linked, error: telegramLinkError } = await admin.from("profile_links")
            .select("auth_user_id").eq("telegram_user_id", telegramId).maybeSingle();
          if (telegramLinkError) return json({ error: "telegram_user_lookup_failed" }, 500);
          if (linked) {
            const { data: profile, error: profileLookupError } = await admin.from("profiles")
              .select("id,username,created_at,active_badge_id").eq("id", linked.auth_user_id).maybeSingle();
            if (profileLookupError) return json({ error: "telegram_profile_lookup_failed" }, 500);
            users = profile ? [{ ...profile, telegram_user_id: telegramId }] : [];
          } else {
            users = [{
              id: `tg:${telegramId}`, username: "", telegram_user_id: telegramId,
              created_at: null, active_badge_id: null, legacy_target: true,
            }];
          }
        } else {
          const ids = new Set<string>();
          if (/^[0-9a-f-]{36}$/i.test(search)) ids.add(search);
          const clean = search.replace(/[%_,()]/g, "").slice(0, 64);
          if (clean) {
            const { data: matches, error: nameSearchError } = await admin.from("profiles")
              .select("id").ilike("username", `%${clean}%`).limit(200);
            if (nameSearchError) return json({ error: "user_search_failed" }, 500);
            for (const row of matches || []) ids.add(row.id);
          }
          if (ids.size) {
            const { data, error } = await admin.from("profiles")
              .select("id,username,created_at,active_badge_id").in("id", Array.from(ids))
              .order("created_at", { ascending: false }).limit(200);
            if (error) return json({ error: "users_failed" }, 500);
            users = data || [];
          }
        }
      } else {
        const { data, error } = await admin.from("profiles")
          .select("id,username,created_at,active_badge_id")
          .order("created_at", { ascending: false }).range(offset, offset + 199);
        if (error) return json({ error: "users_failed" }, 500);
        users = data || [];
        nextOffset = users.length === 200 ? offset + 200 : null;
      }
      const { data: links, error: linksError } = await admin.from("profile_links")
        .select("telegram_user_id,auth_user_id");
      if (linksError) return json({ error: "links_failed" }, 500);
      const { data: badges, error: badgesError } = await admin.from("badges")
        .select("id,name,display_name,description,icon_emoji,icon_url").order("display_name");
      if (badgesError) return json({ error: "badges_failed" }, 500);
      const { data: inventory, error: inventoryError } = await admin.from("user_badges").select("user_id");
      if (inventoryError) return json({ error: "inventory_failed" }, 500);
      const telegramByAuth = new Map((links || []).map((row) => [row.auth_user_id, row.telegram_user_id]));
      const inventoryCounts = new Map();
      for (const row of inventory || []) inventoryCounts.set(row.user_id, (inventoryCounts.get(row.user_id) || 0) + 1);
      return json({
        users: users.map((row) => ({
          ...row, telegram_user_id: row.telegram_user_id ?? telegramByAuth.get(row.id) ?? null,
          inventory_count: inventoryCounts.get(row.id) || 0,
        })),
        badges: badges || [],
        next_offset: nextOffset,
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
      await admin.from("profile_link_codes").delete().eq("auth_user_id", pending.auth_user_id);
      return json({ linked: true });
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
      const result = await syncBadgeAssets(admin);
      if ("error" in result) return json(result, 500);
      return json(result);
    }

    if (input.action === "admin_revoke") {
      const targetId = String(input.user_id || "");
      const badgeName = String(input.badge_name || "");
      const isTelegramTarget = /^tg:\\d{1,19}$/.test(targetId);
      if ((!/^[0-9a-f-]{36}$/i.test(targetId) && !isTelegramTarget) || !/^[a-z0-9_]{1,48}$/.test(badgeName))
        return json({ error: "invalid_revoke" }, 400);
      const { data: badge, error: badgeError } = await admin.from("badges")
        .select("id,name").eq("name", badgeName).maybeSingle();
      if (badgeError) return json({ error: "badge_lookup_failed" }, 500);
      if (!badge) return json({ error: "unknown_badge" }, 404);
      let authUserId = targetId;
      if (isTelegramTarget) {
        const telegramId = Number(targetId.slice(3));
        if (!Number.isSafeInteger(telegramId) || telegramId <= 0) return json({ error: "invalid_revoke" }, 400);
        const { data: linkedTarget, error: linkedError } = await admin.from("profile_links")
          .select("auth_user_id").eq("telegram_user_id", telegramId).maybeSingle();
        if (linkedError) return json({ error: "target_lookup_failed" }, 500);
        authUserId = linkedTarget?.auth_user_id || "";
        const { error: legacyError } = await admin.from("legacy_telegram_badges")
          .delete().eq("telegram_user_id", telegramId).eq("badge_name", badge.name);
        if (legacyError) return json({ error: "legacy_award_remove_failed" }, 500);
      }
      let removed = false;
      if (authUserId) {
        const { error: removeError } = await admin.from("user_badges")
          .delete().eq("user_id", authUserId).eq("badge_id", badge.id);
        if (removeError) return json({ error: "badge_remove_failed" }, 500);
        const { error: profileError } = await admin.from("profiles")
          .update({ active_badge_id: null }).eq("id", authUserId).eq("active_badge_id", badge.id);
        if (profileError) return json({ error: "active_badge_clear_failed" }, 500);
        removed = true;
      }
      return json({ removed, badge_name: badge.name });
    }

    if (input.action === "admin_grant") {
      const targetId = String(input.user_id || "");
      const badgeName = String(input.badge_name || "");
      const isTelegramTarget = /^tg:\d{1,19}$/.test(targetId);
      if ((!/^[0-9a-f-]{36}$/i.test(targetId) && !isTelegramTarget) || !/^[a-z0-9_]{1,48}$/.test(badgeName))
        return json({ error: "invalid_grant" }, 400);
      const { data: badge, error: badgeError } = await admin.from("badges")
        .select("id,name").eq("name", badgeName).maybeSingle();
      if (badgeError) return json({ error: "badge_lookup_failed" }, 500);
      if (!badge) return json({ error: "unknown_badge" }, 404);
      if (isTelegramTarget) {
        const telegramId = Number(targetId.slice(3));
        if (!Number.isSafeInteger(telegramId) || telegramId <= 0) return json({ error: "invalid_grant" }, 400);
        const { error } = await admin.from("legacy_telegram_badges").upsert({
          telegram_user_id: telegramId, badge_name: badge.name, assigned_at: new Date().toISOString(),
        }, { onConflict: "telegram_user_id" });
        if (error) return json({ error: "grant_failed" }, 500);
        return json({ granted: true, telegram_user_id: telegramId, badge_name: badge.name });
      }
      const { error: grantError } = await admin.from("user_badges").upsert({
        user_id: targetId, badge_id: badge.id,
      }, { onConflict: "user_id,badge_id", ignoreDuplicates: true });
      if (grantError) return json({ error: "grant_failed" }, 500);
      return json({ granted: true });
    }

  }

  if (input.action === "profile_badge") {
    const telegramUserId = Number(input.telegram_user_id);
    if (!Number.isSafeInteger(telegramUserId) || telegramUserId <= 0) {
      return json({ error: "invalid_profile_id" }, 400);
    }
    const assetSync = await syncBadgeAssets(admin);
    if ("error" in assetSync) return json({ error: "badge_asset_sync_failed", details: assetSync }, 500);

    // A linked account's explicitly equipped inventory badge takes priority.
    const { data: linked, error: linkError } = await admin
      .from("profile_links")
      .select("auth_user_id")
      .eq("telegram_user_id", telegramUserId)
      .maybeSingle();
    if (linkError) return json({ error: "profile_badge_failed" }, 500);
    if (linked) {
      const { data: profile, error: profileError } = await admin
        .from("profiles")
        .select("active_badge_id")
        .eq("id", linked.auth_user_id)
        .maybeSingle();
      if (profileError) return json({ error: "profile_badge_failed" }, 500);
      if (profile?.active_badge_id) {
        const { data: badge, error: badgeError } = await admin
          .from("badges")
          .select("id,name,display_name,description,icon_emoji,icon_url")
          .eq("id", profile.active_badge_id)
          .maybeSingle();
        if (badgeError) return json({ error: "profile_badge_failed" }, 500);
        return json({ badge: badge ?? null });
      }
    }

    return json({ badge: null });
  }

  return json({ error: "unknown_action" }, 400);
});
