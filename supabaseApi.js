import { createClient } from '@supabase/supabase-js'

// Project Settings -> API. Только anon / publishable ключ!
export const supabase = createClient('https://ВАШ-ПРОЕКТ.supabase.co', 'ВАШ_ANON_КЛЮЧ')

const check = ({ data, error }) => { if (error) throw error; return data }

async function myId() {
  const { user } = check(await supabase.auth.getUser())
  return user.id
}

export async function uploadBanner(file) {
  const id = await myId()
  const bucket = supabase.storage.from('banners')
  const ext = file.type.split('/')[1]
  const path = `${id}/${Date.now()}.${ext}` // новое имя, чтобы не мешал кэш

  const old = check(await bucket.list(id))
  check(await bucket.upload(path, file, { contentType: file.type }))
  check(await supabase.from('profiles').update({ banner_path: path }).eq('id', id).select().single())
  if (old.length) check(await bucket.remove(old.map(f => `${id}/${f.name}`)))
  return bannerUrl(path)
}

export function bannerUrl(path) {
  return path ? supabase.storage.from('banners').getPublicUrl(path).data.publicUrl : null
}

// Профиль любого человека: баннер + выбранный бейдж
export async function getProfile(userId) {
  const p = check(await supabase.from('profiles')
    .select('id, username, banner_path, active_badge_id')
    .eq('id', userId).single())
  const badge = p.active_badge_id
    ? check(await supabase.from('badges').select('*').eq('id', p.active_badge_id).single())
    : null
  return { ...p, bannerUrl: bannerUrl(p.banner_path), badge }
}

export async function getMyInventory() {
  const rows = check(await supabase.from('user_badges')
    .select('badges(id, name, icon_url)').eq('user_id', await myId()))
  return rows.map(r => r.badges)
}

// badgeId = null снимает бейдж
export async function setBadge(badgeId) {
  check(await supabase.from('profiles')
    .update({ active_badge_id: badgeId }).eq('id', await myId()).select().single())
}
