import cloud from '@lafjs/cloud'

// ── 运行时回收（1218 交付页打开 9 秒）──────────────────────────────────────────────
// 病：laf 运行时自己监听三张内部表（__functions__ / __conf__ / __website_hosting__）的变更流，
//     数据库每重启一次它就重开几条、旧的不关。进程活得越久积得越多。它们和业务查询共用一个
//     100 条上限的连接池：积过 100 条后，每一次业务查库都得排在它们后面。
// 实锚（1218 20:57，进程已连跑 48.8 天）：服务端这类游标 529 条（该是 3 条），池 100/100 占满、
//     排队 525，连 ping 都要 4.3 秒；get_render 查一次、写一次浏览量，所以一页 9 秒。
//     同一个容器里新开一条连接 ping 只要 1 毫秒——库和网络都没病，病在这个进程攒的游标。
// 治：只有换进程。平台的重启口要 kubeconfig 短票（1 小时一换），自动化调不动；所以留这一个口：
//     进程自己退出，K8s 原地拉起新进程。
// 闸：① 同一把 RENDER_SAVE_TOKEN，只认请求头；没配就全拒。
//     ② 默认只在「此刻真在排队」时才退（池占满且有人排队）；看不到池＝不退，交给调用方报错。
//     ③ 进程起来不到 10 分钟不退，防连环重启。force=1 是人手动用的，跳过 ②③。
//     ④ dry_run=1 只报数不退。
// 调用方：本机每日巡检量到查库比不查库慢半秒以上才调（shared/scripts/laf_runtime_guard.py）。
const _authed = (ctx: FunctionContext) => {
  const expected = (process.env.RENDER_SAVE_TOKEN || '').trim()
  if (!expected) return false
  const h: any = ctx.headers || {}
  const got = (h['x-save-token'] || '').toString().trim()
  return got.length > 0 && got === expected
}

const MIN_UPTIME_S = 600

function _pool(): { total: number; checkedOut: number; waitQueue: number; max: number } | null {
  try {
    const servers: any = (cloud.mongo as any).client.topology.s.servers
    const acc = { total: 0, checkedOut: 0, waitQueue: 0, max: 0 }
    let seen = 0
    for (const sv of servers.values()) {
      const p = sv.pool
      if (!p) continue
      seen += 1
      acc.total += p.totalConnectionCount
      acc.checkedOut += p.currentCheckedOutCount
      acc.waitQueue += p.waitQueueSize
      acc.max += (p.options && p.options.maxPoolSize) || 0
    }
    if (!seen || [acc.total, acc.checkedOut, acc.waitQueue, acc.max].some(n => typeof n !== 'number' || isNaN(n))) return null
    return acc
  } catch (e) {
    return null // 驱动内部结构变了：宁可不退，让调用方看到 pool=null 去报
  }
}

export default async function (ctx: FunctionContext) {
  if (!_authed(ctx)) {
    try { (ctx as any).response.status(401) } catch (e) { /* 老 runtime 无 response.status */ }
    return { error: 'unauthorized' }
  }
  const q: any = ctx.query || {}
  const force = String(q.force || '') === '1'
  const dryRun = String(q.dry_run || '') === '1'
  const pool = _pool()
  const uptime_s = Math.round(process.uptime())
  const queued = !!pool && pool.max > 0 && pool.checkedOut >= pool.max && pool.waitQueue > 0
  const recycled = !dryRun && (force || (queued && uptime_s >= MIN_UPTIME_S))
  if (recycled) {
    console.error('runtime_recycle: exiting', JSON.stringify({ pool, uptime_s, force }))
    setTimeout(() => process.exit(0), 300) // 先把这次回应送出去
  }
  return { recycled, queued, uptime_s, pool }
}
