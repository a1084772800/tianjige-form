import cloud from '@lafjs/cloud'

// 留言管理（X-Save-Token，与 save_render 同一把 RENDER_SAVE_TOKEN，0904）：
//   {op:'pull', since:<ms>}            → since 之后的留言（含 ip/ua 供审计），升序 ≤50
//   {op:'reply', comment_id, reply}    → 写回复（页面留言区随即可见）
// 1205 并进天机阁站内反馈（tj_feedback 集合，网页「客服」和「这段不准」写进来，函数 tj_feedback）：
//   pull 两个集合 since 之后的按 created_at 升序合并，合计 ≤50；tj_feedback 那条映射成同一形状：
//     render_id='tjfb-'+uid，nick「天机阁用户 138****1234」/「天机阁访客」，text 由这里拼（类型、位置、用户、原文、他写的话）
//   reply 先按 cid 写 render_comments，没写到再写 tj_feedback（他在网页「客服 → 我的留言」里看到）
//   {op:'reward', comment_id, points? | member_days?, adopted?, force?} → 只对 tj_feedback：
//     同一条、同一类（普通 / adopted）只奖一次，再调回 already；普通奖励同一 uid 7 天一次，force 才放行；
//     积分 $inc＋一行 points_logs（type add，service「反馈奖励·…」）；月卡从 max(现在, member_until) 起加天数
const db = cloud.database()
const _ = db.command
const mdb = cloud.mongo.db
const DAY = 86400000
const OPT = { returnDocument: 'after', includeResultMetadata: true } as any
const KIND_LABEL: Record<string, string> = { support: '客服留言', inaccurate: '这段不准', verify2026: '先验准不准·对不上' }

const bjDate = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(0, 10)
const isoOf = (v: any) => { const t = v ? new Date(v).getTime() : NaN; return Number.isFinite(t) ? new Date(t).toISOString() : null }
const fbRenderId = (uid: any) => ('tjfb-' + String(uid || '')).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)
const fbNick = (f: any) => (f.is_guest ? '天机阁访客' : `天机阁用户${f.phone_masked ? ' ' + f.phone_masked : ''}`)

function fbText(f: any): string {
  const until = Number(f.member_until) || 0
  const who = until > (Number(f.created_at) || 0) ? `月卡到 ${bjDate(until)}` : `积分 ${Number(f.points) || 0}`
  return [
    `[天机阁站内反馈] ${KIND_LABEL[f.kind] || f.kind}`,
    f.section ? `位置：${f.section}` : '',
    f.page ? `网页：${f.page}` : '',
    `用户：${fbNick(f)}，${who}`,
    f.quote ? `被点的原文：「${f.quote}」` : '',
    `他写的：${f.text || ''}`,
    `（回复照常写回复文件，他在网页「客服 → 我的留言」里看到；上面的页面链接对这类不适用。发奖励：tj_feedback_reward.py ${f.cid}）`,
  ].filter(Boolean).join('\n')
}

function fbComment(f: any) {
  return {
    id: f.cid, render_id: fbRenderId(f.uid), nick: fbNick(f), text: fbText(f), ip: f.ip || '', ua: f.ua || '',
    created_at: f.created_at, status: f.status || 'new', reply: f.reply || '',
  }
}

const rewardOf = (f: any) => ({
  rewarded_at: f.rewarded_at || 0, reward_type: f.reward_type || '', reward_points: f.reward_points || 0, reward_member_days: f.reward_member_days || 0,
  adopted_at: f.adopted_at || 0, adopted_type: f.adopted_type || '', adopted_points: f.adopted_points || 0, adopted_member_days: f.adopted_member_days || 0,
})

async function reward(b: any) {
  const cid = String(b.comment_id || '').trim()
  const points = Number(b.points) || 0
  const days = Number(b.member_days) || 0
  const adopted = b.adopted === true
  // 积分和天数只给一样；上限防手滑（承诺是 30 积分 / 月卡 3 天 / 采纳 7 天）
  const okPoints = Number.isInteger(points) && points >= 0 && points <= 100
  const okDays = Number.isInteger(days) && days >= 0 && days <= 31
  if (!cid || !okPoints || !okDays || (points > 0) === (days > 0)) return { error: 'bad_request: points 与 member_days 二选一，正整数，积分≤100、天数≤31' }
  const fbc = mdb.collection('tj_feedback')
  const item = await fbc.findOne({ cid })
  if (!item) return { error: 'not_found（只奖 tj_feedback 的条目）' }
  const at = adopted ? 'adopted_at' : 'rewarded_at'
  const pre = adopted ? 'adopted_' : 'reward_'
  if (item[at]) return { success: true, already: true, ...rewardOf(item) }
  const now = Date.now()
  if (!adopted && b.force !== true) {
    const last = await fbc.findOne({ uid: item.uid, cid: { $ne: cid }, rewarded_at: { $gt: now - 7 * DAY } }, { projection: { cid: 1, rewarded_at: 1 } })
    if (last) return { error: 'weekly_limit', code: 'WEEKLY_LIMIT', last_cid: last.cid, last_rewarded_at: last.rewarded_at }
  }
  // 先在条目上原子占位（同条同类只一次），再给用户加；用户行不在就把占位退回
  const type = points ? 'points' : 'member_days'
  const set: any = { [at]: now, [pre + 'type']: type, [pre + 'points']: points, [pre + 'member_days']: days }
  if (!adopted && b.force === true) set.reward_forced = true
  const claim: any = await fbc.findOneAndUpdate({ cid, [at]: { $in: [0, null] } }, { $set: set }, OPT)
  if (!claim || !claim.value) {
    const again = await fbc.findOne({ cid })
    return { success: true, already: true, ...rewardOf(again || {}) }
  }
  const users = mdb.collection('users')
  const r: any = points
    ? await users.findOneAndUpdate({ _id: item.uid }, { $inc: { points } }, OPT)
    : await users.findOneAndUpdate({ _id: item.uid }, [{ $set: { member_until: { $add: [{ $max: ['$$NOW', { $ifNull: ['$member_until', '$$NOW'] }] }, days * DAY] } } }] as any, OPT)
  const u = r && r.value
  if (!u) {
    await fbc.updateOne({ cid }, { $set: { [at]: 0, [pre + 'type']: '', [pre + 'points']: 0, [pre + 'member_days']: 0 } })
    return { error: 'user_not_found', uid: item.uid }
  }
  if (points) {
    await mdb.collection('points_logs').insertOne({
      user_id: item.uid, type: 'add', points, service: `反馈奖励·${adopted ? '采纳改进' : KIND_LABEL[item.kind] || item.kind}`,
      phone: u.phone || '', app_source: '', balance: u.points || 0, feedback_cid: cid, created_at: new Date(),
    }).catch((e: any) => console.error('[render_comment_admin] 反馈奖励流水写入失败:', cid, e))
  }
  return {
    success: true, granted: { type, points, member_days: days, adopted },
    user: { points: u.points || 0, member_until: isoOf(u.member_until) },
  }
}

export default async function (ctx: FunctionContext) {
  const expected = (process.env.RENDER_SAVE_TOKEN || '').trim()
  if (!expected) return { error: 'server_misconfigured: RENDER_SAVE_TOKEN unset' }
  const h: any = ctx.headers || {}
  const got = (h['x-save-token'] || h['X-Save-Token'] || '').toString().trim()
  if (got !== expected) return { error: 'unauthorized' }
  const b: any = ctx.body || {}
  if (b.op === 'pull') {
    const since = Number(b.since || 0)
    const [res, fbs] = await Promise.all([
      db.collection('render_comments').where({ created_at: _.gt(since) })
        .orderBy('created_at', 'asc').limit(50).get(),
      mdb.collection('tj_feedback').find({ created_at: { $gt: since } }).sort({ created_at: 1 }).limit(50).toArray(),
    ])
    const pages = (res.data || []).map((c: any) => ({
      id: c.cid, render_id: c.render_id, nick: c.nick || '', text: c.text, ip: c.ip || '', ua: c.ua || '',
      created_at: c.created_at, status: c.status || 'new', reply: c.reply || '',
    }))
    const comments = [...pages, ...fbs.map(fbComment)].sort((x: any, y: any) => x.created_at - y.created_at).slice(0, 50)
    return { success: true, comments }
  }
  if (b.op === 'reply') {
    const cid = String(b.comment_id || '').trim()
    const reply = String(b.reply || '').trim()
    if (!cid || !reply || reply.length > 4000) return { error: 'bad_request' }
    const r = await db.collection('render_comments').where({ cid }).update({ reply, replied_at: Date.now(), status: 'replied' })
    let updated = r.updated || 0
    if (!updated) {
      const f: any = await mdb.collection('tj_feedback').updateOne({ cid }, { $set: { reply, replied_at: Date.now(), status: 'replied' } })
      updated = (f && f.matchedCount) || 0
    }
    return { success: true, updated }
  }
  if (b.op === 'reward') return reward(b)
  return { error: 'bad_op' }
}
