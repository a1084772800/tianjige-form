import cloud from '@lafjs/cloud'

// 每日情报流（daily-feed-insights-*）点赞 / 收藏 / 不喜欢 / 备注云端同步接口（2026-12-07；不喜欢 2026-12-19）
// 安全模型：
//   - 私有情报流的 render_id（daily-feed-insights-<随机后缀>）本身即 80-bit 链接密钥（capability URL），
//     公网源码零硬编码 secret；
//   - 严格校验 feed_id 格式 + 在 renders 集合中真实存在 + 进程内猜空限流（20 次/小时/IP → 429）；
//   - 仅读写独立集合 feed_reactions，不触碰任何其他业务集合，也不返回 renders 内容；
//   - CORS 由 Laf gateway 自动注入，函数内不手动 setHeader，避免重复 header 被浏览器拒绝。
const mdb = cloud.mongo.db
const COL = 'feed_reactions'
const FEED_ID_RE = /^daily-feed-insights-[A-Za-z0-9_-]{12,64}$/
const ITEM_KEY_RE = /^[A-Za-z0-9_-]{6,64}$/
const MISS_PER_HOUR_IP = 20
const WRITES_PER_MIN_IP = 60
const MAX_ITEMS_PER_FEED = 5000
const VALID_FEED_TTL_MS = 5 * 60 * 1000
// 2026-12-19 加「不喜欢」（disliked / disliked_at）。一条记录留不留，从「赞或藏」放宽成「赞、藏、不喜欢任一」：
// 只点了不喜欢的也要留得住、查得出。赞和不喜欢互斥（后点的算数），收藏独立。
// 计数里的 total 仍只数赞或藏的（页头「赞和收藏 N」和查看页的口径不变），不喜欢单列一格。
const FAV = [{ liked: true }, { saved: true }]
const KEEP = [...FAV, { disliked: true }]

const _missTracker: Map<string, number[]> = (cloud as any)._dfMissTracker || new Map()
;(cloud as any)._dfMissTracker = _missTracker

const _writeTracker: Map<string, number[]> = (cloud as any)._dfWriteTracker || new Map()
;(cloud as any)._dfWriteTracker = _writeTracker

const _validFeeds: Map<string, number> = (cloud as any)._dfValidFeeds || new Map()
;(cloud as any)._dfValidFeeds = _validFeeds

function setStatus(ctx: FunctionContext, code: number): void {
  try {
    ;(ctx as any).response.status(code)
  } catch (_) {
    /* noop */
  }
}

function extractIp(ctx: FunctionContext): string {
  const h: any = ctx.headers || {}
  return String(h['cf-connecting-ip'] || h['x-real-ip'] || (h['x-forwarded-for'] || '').split(',')[0] || '').trim().slice(0, 64) || '?'
}

function trackHit(map: Map<string, number[]>, key: string, windowMs: number): number {
  const cutoff = Date.now() - windowMs
  const list = (map.get(key) || []).filter(t => t > cutoff)
  map.set(key, list)
  return list.length
}

function noteHit(map: Map<string, number[]>, key: string, windowMs: number): void {
  const cutoff = Date.now() - windowMs
  const list = (map.get(key) || []).filter(t => t > cutoff)
  list.push(Date.now())
  map.set(key, list)
  if (map.size > 1000) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
}

async function ensureIndexes(): Promise<void> {
  if ((cloud as any)._dfIdxDone) return
  try {
    const col = mdb.collection(COL)
    await col.createIndex({ feed_id: 1, item_key: 1 }, { unique: true, background: true })
    await col.createIndex({ feed_id: 1, updated_at: -1 }, { background: true })
    ;(cloud as any)._dfIdxDone = true
  } catch (e: any) {
    console.error('[feed_reactions] createIndex warn:', e && e.message)
  }
}

async function verifyFeedExists(feedId: string, ip: string): Promise<'ok' | 'rate_limited' | 'not_found'> {
  const now = Date.now()
  const cachedExp = _validFeeds.get(feedId)
  if (cachedExp && cachedExp > now) return 'ok'
  if (trackHit(_missTracker, ip, 3600 * 1000) >= MISS_PER_HOUR_IP) return 'rate_limited'
  const doc = await mdb.collection('renders').findOne({ render_id: feedId }, { projection: { _id: 1 } })
  if (!doc) {
    noteHit(_missTracker, ip, 3600 * 1000)
    return 'not_found'
  }
  _validFeeds.set(feedId, now + VALID_FEED_TTL_MS)
  if (_validFeeds.size > 200) {
    const oldest = _validFeeds.keys().next().value
    if (oldest !== undefined) _validFeeds.delete(oldest)
  }
  return 'ok'
}

function cleanStr(v: any, max: number): string {
  if (typeof v !== 'string') return ''
  return v.replace(/\r/g, '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max)
}

function cleanUrl(v: any): string {
  const s = cleanStr(v, 500)
  return /^https?:\/\/[^\s]+$/i.test(s) ? s : ''
}

function cleanSnapshot(raw: any): Record<string, any> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: Record<string, any> = {}
  const feedDate = cleanStr(raw.feed_date, 20)
  if (/^\d{4}-\d{2}-\d{2}$/.test(feedDate)) out.feed_date = feedDate
  const src = cleanStr(raw.src, 24)
  if (src) out.src = src
  const srcLabel = cleanStr(raw.src_label, 24)
  if (srcLabel) out.src_label = srcLabel
  const author = cleanStr(raw.author, 100)
  if (author) out.author = author
  const time = cleanStr(raw.time, 40)
  if (time) out.time = time
  if (raw.score !== undefined && raw.score !== null && raw.score !== '') {
    const n = Number(raw.score)
    if (Number.isFinite(n) && n >= -1 && n <= 1000) out.score = Math.round(n)
  }
  if (typeof raw.must_read === 'boolean') out.must_read = raw.must_read
  const category = cleanStr(raw.category, 40)
  if (category) out.category = category
  if (Array.isArray(raw.badges)) {
    const badges = raw.badges.map((x: any) => cleanStr(String(x || ''), 48)).filter(Boolean).slice(0, 8)
    if (badges.length) out.badges = badges
  }
  const title = cleanStr(raw.title, 120)
  if (title) out.title = title
  const gist = cleanStr(raw.gist, 300)
  if (gist) out.gist = gist
  const text = cleanStr(raw.text, 2500)
  if (text) out.text = text
  const why = cleanStr(raw.why, 300)
  if (why) out.why = why
  const reason = cleanStr(raw.reason, 1200)
  if (reason) out.reason = reason
  const breakthrough = cleanStr(raw.breakthrough, 800)
  if (breakthrough) out.breakthrough = breakthrough
  const gap = cleanStr(raw.gap, 800)
  if (gap) out.gap = gap
  const action = cleanStr(raw.action, 600)
  if (action) out.action = action
  const url = cleanUrl(raw.url)
  if (url) out.url = url
  if (Array.isArray(raw.extra_links)) {
    const links = raw.extra_links.map((u: any) => cleanUrl(u)).filter(Boolean).slice(0, 3)
    if (links.length) out.extra_links = links
  }
  const renderTitle = cleanStr(raw.render_title, 120)
  if (renderTitle) out.render_title = renderTitle
  return Object.keys(out).length ? out : null
}

function tally(rows: any[]): { total: number; saved: number; liked: number; disliked: number } {
  let total = 0
  let saved = 0
  let liked = 0
  let disliked = 0
  for (const r of rows) {
    if (r.saved || r.liked) total++
    if (r.saved) saved++
    if (r.liked) liked++
    if (r.disliked) disliked++
  }
  return { total, saved, liked, disliked }
}

async function computeCounts(feedId: string): Promise<{ total: number; saved: number; liked: number; disliked: number }> {
  const rows = await mdb.collection(COL)
    .find({ feed_id: feedId, $or: KEEP }, { projection: { liked: 1, saved: 1, disliked: 1 } })
    .limit(MAX_ITEMS_PER_FEED)
    .toArray()
  return tally(rows)
}

function shapeItem(doc: any) {
  return {
    item_key: doc.item_key,
    liked: !!doc.liked,
    saved: !!doc.saved,
    disliked: !!doc.disliked,
    liked_at: Number(doc.liked_at) || 0,
    saved_at: Number(doc.saved_at) || 0,
    disliked_at: Number(doc.disliked_at) || 0,
    note: typeof doc.note === 'string' ? doc.note : '',
    snapshot: doc.snapshot || {},
    created_at: Number(doc.created_at) || 0,
    updated_at: Number(doc.updated_at) || 0,
  }
}

export default async function (ctx: FunctionContext) {
  if (ctx.method === 'OPTIONS') return ''

  const q: any = ctx.query || {}
  const b: any = (ctx.body && typeof ctx.body === 'object') ? ctx.body : {}
  const h: any = ctx.headers || {}
  const feedId = String(b.feed_id || q.feed_id || h['x-feed-id'] || '').trim()

  if (!FEED_ID_RE.test(feedId)) {
    setStatus(ctx, 400)
    return { success: false, error: 'bad_feed_id' }
  }

  const ip = extractIp(ctx)
  try {
    const check = await verifyFeedExists(feedId, ip)
    if (check === 'rate_limited') {
      setStatus(ctx, 429)
      return { success: false, error: 'too_many_requests' }
    }
    if (check === 'not_found') {
      setStatus(ctx, 404)
      return { success: false, error: 'feed_not_found' }
    }

    await ensureIndexes()
    const col = mdb.collection(COL)
    const now = Date.now()
    const method = String(ctx.method || 'GET').toUpperCase()
    const action = String(b.action || q.action || (method === 'GET' ? 'list' : '')).trim()

    if (method === 'GET' || action === 'list') {
      const mode = String(q.mode || b.mode || 'full').trim()
      const filter = String(q.filter || b.filter || 'all').trim()
      const limit = Math.min(Math.max(parseInt(String(q.limit || b.limit || '500'), 10) || 500, 1), 1000)

      if (mode === 'map') {
        const docs = await col
          .find(
            { feed_id: feedId, $or: KEEP },
            { projection: { item_key: 1, liked: 1, saved: 1, disliked: 1, liked_at: 1, saved_at: 1, disliked_at: 1, note: 1, updated_at: 1 } }
          )
          .limit(MAX_ITEMS_PER_FEED)
          .toArray()
        const map: Record<string, any> = {}
        for (const d of docs) {
          map[d.item_key] = {
            liked: !!d.liked,
            saved: !!d.saved,
            disliked: !!d.disliked,
            liked_at: Number(d.liked_at) || 0,
            saved_at: Number(d.saved_at) || 0,
            disliked_at: Number(d.disliked_at) || 0,
            note: typeof d.note === 'string' ? d.note : '',
            updated_at: Number(d.updated_at) || 0,
          }
        }
        return {
          success: true,
          counts: tally(docs),
          map,
          server_time: now,
        }
      }

      // 默认（all / saved / liked）照旧只出赞或藏的：查看页「赞和收藏」不该冒出只点了不喜欢的。
      // 要不喜欢的另说：filter=disliked 只出不喜欢的，filter=any 三样都出（排序那边回看他的全部动作用）。
      const cond = filter === 'disliked' ? [{ disliked: true }] : (filter === 'any' ? KEEP : FAV)
      const allDocs = await col
        .find({ feed_id: feedId, $or: cond })
        .sort({ updated_at: -1 })
        .limit(limit)
        .toArray()
      const counts = await computeCounts(feedId)
      const filtered = allDocs.filter((d: any) => {
        if (filter === 'saved') return !!d.saved
        if (filter === 'liked') return !!d.liked
        return true
      })
      return {
        success: true,
        counts,
        items: filtered.map(shapeItem),
        server_time: now,
      }
    }

    // 写操作：同 IP 每分钟限速防刷
    if (trackHit(_writeTracker, ip, 60 * 1000) >= WRITES_PER_MIN_IP) {
      setStatus(ctx, 429)
      return { success: false, error: 'rate_limited' }
    }
    noteHit(_writeTracker, ip, 60 * 1000)

    const itemKey = String(b.item_key || '').trim()
    if (!ITEM_KEY_RE.test(itemKey)) {
      setStatus(ctx, 400)
      return { success: false, error: 'bad_item_key' }
    }

    if (action === 'delete') {
      await col.deleteOne({ feed_id: feedId, item_key: itemKey })
      const counts = await computeCounts(feedId)
      return { success: true, removed: true, item_key: itemKey, counts, server_time: now }
    }

    const existing = await col.findOne({ feed_id: feedId, item_key: itemKey })
    if (!existing) {
      const curTotal = await col.countDocuments({ feed_id: feedId })
      if (curTotal >= MAX_ITEMS_PER_FEED) {
        setStatus(ctx, 400)
        return { success: false, error: 'quota_exceeded' }
      }
    }

    let nextLiked = !!(existing && existing.liked)
    let nextSaved = !!(existing && existing.saved)
    let nextDisliked = !!(existing && existing.disliked)
    let nextNote = existing && typeof existing.note === 'string' ? existing.note : ''

    if (action === 'toggle') {
      const field = String(b.field || '').trim()
      if (field !== 'liked' && field !== 'saved' && field !== 'disliked') {
        setStatus(ctx, 400)
        return { success: false, error: 'bad_field' }
      }
      const val = Boolean(b.value)
      if (field === 'liked') {
        nextLiked = val
        if (val) nextDisliked = false
      } else if (field === 'disliked') {
        nextDisliked = val
        if (val) nextLiked = false
      } else nextSaved = val
    } else if (action === 'note') {
      nextNote = cleanStr(b.note, 500)
      if (!nextLiked && !nextSaved && nextNote) {
        nextSaved = true
      }
    } else if (action === 'set') {
      if (typeof b.liked === 'boolean') {
        nextLiked = b.liked
        if (b.liked) nextDisliked = false
      }
      if (typeof b.saved === 'boolean') nextSaved = b.saved
      if (typeof b.disliked === 'boolean') {       // 同一包里两样都给了真：不喜欢算数
        nextDisliked = b.disliked
        if (b.disliked) nextLiked = false
      }
      if (typeof b.note === 'string') nextNote = cleanStr(b.note, 500)
    } else {
      setStatus(ctx, 400)
      return { success: false, error: 'bad_action' }
    }

    if (!nextLiked && !nextSaved && !nextDisliked) {
      await col.deleteOne({ feed_id: feedId, item_key: itemKey })
      const counts = await computeCounts(feedId)
      return {
        success: true,
        removed: true,
        item_key: itemKey,
        item: { item_key: itemKey, liked: false, saved: false, disliked: false, liked_at: 0, saved_at: 0, disliked_at: 0, note: '', updated_at: now },
        counts,
        server_time: now,
      }
    }

    const nextLikedAt = nextLiked ? (existing && existing.liked && existing.liked_at ? Number(existing.liked_at) : now) : 0
    const nextSavedAt = nextSaved ? (existing && existing.saved && existing.saved_at ? Number(existing.saved_at) : now) : 0
    const nextDislikedAt = nextDisliked ? (existing && existing.disliked && existing.disliked_at ? Number(existing.disliked_at) : now) : 0
    const incomingSnap = cleanSnapshot(b.snapshot)
    const mergedSnap = Object.assign({}, (existing && existing.snapshot) || {}, incomingSnap || {})

    const docSet = {
      liked: nextLiked,
      saved: nextSaved,
      disliked: nextDisliked,
      liked_at: nextLikedAt,
      saved_at: nextSavedAt,
      disliked_at: nextDislikedAt,
      note: nextNote,
      snapshot: mergedSnap,
      updated_at: now,
    }

    await col.updateOne(
      { feed_id: feedId, item_key: itemKey },
      { $set: docSet, $setOnInsert: { feed_id: feedId, item_key: itemKey, created_at: now } },
      { upsert: true }
    )

    const counts = await computeCounts(feedId)
    return {
      success: true,
      removed: false,
      item: {
        item_key: itemKey,
        ...docSet,
        created_at: (existing && Number(existing.created_at)) || now,
      },
      counts,
      server_time: now,
    }
  } catch (e: any) {
    console.error('[feed_reactions] error:', e)
    setStatus(ctx, 500)
    return { success: false, error: 'internal_error' }
  }
}
