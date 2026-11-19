import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, stat, unlink, rm } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { createPublisherRuntime } from './publisher-runtime.js'
import { dataDirectory } from './app-paths.js'
import { httpError as fail } from './http-error.js'
import { foreignOriginError } from './local-origin.js'

export const publisherPlatforms = [
  { id: 'douyin', name: '抖音', kinds: ['video', 'note'], titleLimit: 30 },
  { id: 'xiaohongshu', name: '小红书', kinds: ['video', 'note'], titleLimit: 20 },
  { id: 'kuaishou', name: '快手', kinds: ['video', 'note'], titleLimit: 30 },
  { id: 'bilibili', name: 'B站', kinds: ['video'], titleLimit: 80 },
  { id: 'tencent', name: '微信视频号', kinds: ['video'], draftKinds: ['video'], titleLimit: 1000 },
  { id: 'wechat', name: '公众号', kinds: ['article'], draftKinds: ['article'], titleLimit: 64 },
]
const field = (value, max) => { if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw fail(400, '字段格式或长度无效'); return value.trim() }
const activeStates = ['queued', 'running', 'waiting_user', 'submitting']
const MAX_ASSET = 2 * 1024 ** 3

export function registerPublisher(app, db, { directory = join(dataDirectory, 'publisher'), runtime = createPublisherRuntime(directory), maxAssetSize = MAX_ASSET } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS publisher_assets (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS publisher_works (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS publisher_accounts (id TEXT PRIMARY KEY, platform TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS publisher_jobs (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, work_id TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL, message TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, updated INTEGER NOT NULL);
  `)
  const asset = id => db.prepare('SELECT * FROM publisher_assets WHERE id=?').get(id)
  const account = id => db.prepare('SELECT * FROM publisher_accounts WHERE id=?').get(id)
  const workFromRow = row => row && { id: row.id, ...JSON.parse(row.data), updated: row.updated }
  const work = id => workFromRow(db.prepare('SELECT * FROM publisher_works WHERE id=?').get(id))
  const job = id => db.prepare('SELECT * FROM publisher_jobs WHERE id=?').get(id)
  const assetPath = item => join(directory, 'assets', item.id + extname(item.name).toLowerCase())
  const publicJob = row => { const { data, ...rest } = row; const snapshot = JSON.parse(data); return { ...rest, title: snapshot.title || '', platform: snapshot.platform || account(row.account_id)?.platform || '', accountName: snapshot.accountName || account(row.account_id)?.name || '', mode: snapshot.mode, result: snapshot.result } }
  function update(id, status, message, result) {
    const row = job(id)
    if (!row) return
    const data = JSON.parse(row.data)
    if (result) data.result = { status: result.status, url: /^https:\/\//.test(result.url || '') ? result.url : undefined }
    db.prepare('UPDATE publisher_jobs SET status=?,message=?,data=?,updated=? WHERE id=?').run(status, String(message || '').slice(0,1000), JSON.stringify(data), Date.now(), id)
  }
  // 队列永不随重启或恢复备份重新发布。
  db.prepare("UPDATE publisher_jobs SET status=CASE WHEN status='queued' THEN 'cancelled' WHEN action<>'publish' THEN 'failed' ELSE 'unknown' END,message='服务已重启，请先核对平台原记录',updated=? WHERE status IN ('queued','running','waiting_user','submitting')").run(Date.now())
  db.prepare("UPDATE publisher_accounts SET status='unchecked' WHERE status='working'").run()
  let pumping = false, closing = false
  const installing = { status: 'idle', message: '' }
  const emit = id => event => {
    if (event.type === 'stage' && ['running','waiting_user','submitting'].includes(event.status)) update(id, event.status, event.message)
  }
  async function pump() {
    if (pumping || closing) return
    pumping = true
    try {
      let row
      while (!closing && (row = db.prepare("SELECT * FROM publisher_jobs WHERE status='queued' ORDER BY created,rowid LIMIT 1").get())) {
        const a = account(row.account_id), snapshot = JSON.parse(row.data)
        if (!a) { update(row.id, 'failed', '账号已移除'); continue }
        update(row.id, 'running', row.action === 'login' ? '请在弹出的浏览器中登录' : '启动发布浏览器')
        db.prepare("UPDATE publisher_accounts SET status='working' WHERE id=?").run(a.id)
        try {
          const files = []
          for (const id of [...(snapshot.assets || []), ...(snapshot.cover ? [snapshot.cover] : [])]) {
            const item = asset(id)
            if (!item || !(await stat(assetPath(item)).catch(() => null))?.isFile()) throw Error('作品文件已丢失，请重新导入')
            files.push({ ...item, path: assetPath(item) })
          }
          const result = await runtime.execute({ ...snapshot, id: row.id, action: row.action, account: a, files }, emit(row.id))
          if (row.action !== 'publish') {
            const ready = result.status === 'ready'
            db.prepare('UPDATE publisher_accounts SET status=?,updated=? WHERE id=?').run(ready ? 'ready' : 'expired', Date.now(), a.id)
            update(row.id, ready ? 'complete' : 'failed', result.message || (ready ? '账号登录状态已验证' : '登录未完成，请重试'))
          } else {
            const allowed = ['submitted','draft','published','unknown','failed']
            const status = allowed.includes(result.status) ? result.status : 'unknown'
            update(row.id, status, result.message || '执行结束，请核对平台作品记录', result)
          }
        } catch (error) {
          update(row.id, row.action === 'publish' && ['submitting','waiting_user'].includes(job(row.id)?.status) ? 'unknown' : 'failed', error.message)
        } finally {
          db.prepare("UPDATE publisher_accounts SET status='unchecked' WHERE id=? AND status='working'").run(a.id)
        }
      }
    } finally { pumping = false }
  }
  function enqueue(a, action, data = {}, workId = '') {
    const id = randomUUID(), now = Date.now()
    db.prepare('INSERT INTO publisher_jobs VALUES (?,?,?,?,?,?,?,?,?)').run(id, a.id, workId, action, 'queued', JSON.stringify({ ...data, platform: a.platform, accountName: a.name }), '等待执行', now, now)
    return id
  }
  app.addHook('onClose', async () => { closing = true; runtime.close?.() })
  app.register(async routes => {
    await mkdir(join(directory, 'assets'), { recursive: true, mode: 0o700 })
    routes.addContentTypeParser('application/octet-stream', (req, payload, done) => done(null, payload))
    routes.setErrorHandler((error, req, reply) => {
      if (!error.statusCode) req.log.error(error)
      reply.code(error.statusCode || 500).send({ error: error.statusCode ? error.message : '自媒体操作失败，请检查文件与引擎状态' })
    })
    // 浏览器页面不能跨源调用本地账号及发布接口。
    routes.addHook('onRequest', async req => {
      const message = foreignOriginError(req)
      if (message) throw fail(403, message)
    })
    routes.get('/api/publisher', async () => ({
      platforms: publisherPlatforms, engine: await runtime.status().then(engine=>({ ...engine, installation: installing.status!=='idle'?installing:engine.installation || installing })),
      accounts: db.prepare('SELECT * FROM publisher_accounts ORDER BY updated DESC').all(),
      works: db.prepare('SELECT * FROM publisher_works ORDER BY updated DESC LIMIT 300').all().map(workFromRow),
      jobs: db.prepare('SELECT * FROM publisher_jobs ORDER BY created DESC,rowid DESC LIMIT 200').all().map(publicJob),
      assets: db.prepare('SELECT * FROM publisher_assets ORDER BY created DESC').all(),
    }))
    routes.post('/api/publisher/engine/install', async (req, reply) => {
      if (installing.status === 'running' || pumping) throw fail(409, '引擎安装或发布任务正在运行')
      installing.status = 'running'
      if ((await runtime.status()).installation?.status === 'running') { installing.status='idle'; throw fail(409, '发布引擎已在安装，请等待完成') }
      installing.message = '正在下载引擎、Python 依赖与浏览器，首次安装可能需要数分钟'
      void runtime.install(event => { if (event.message) installing.message = String(event.message).slice(0,500) })
        .then(() => { installing.status = 'complete'; installing.message = '发布引擎已就绪' })
        .catch(error => { installing.status = 'failed'; installing.message = error.message })
      return reply.code(202).send({ status: 'running' })
    })
    routes.post('/api/publisher/assets', { bodyLimit: maxAssetSize }, async req => {
      if (Number(req.headers['content-length']) > maxAssetSize) throw fail(413, '单个文件最大 2GB')
      const name = field(req.query.name, 200)
      if (!name || /[\\/\x00-\x1f]/.test(name) || req.headers['content-type']?.split(';')[0] !== 'application/octet-stream') throw fail(400, '请选择本地文件')
      const ext = extname(name).toLowerCase()
      const type = ['.mp4','.mov','.webm','.m4v'].includes(ext) ? 'video' : ['.png','.jpg','.jpeg','.webp'].includes(ext) ? 'image' : ''
      if (!type) throw fail(400, '支持 MP4、MOV、WebM、M4V 视频和 PNG、JPG、WebP 图片')
      const item = { id: randomUUID(), name, type, size: 0, created: Date.now() }
      try {
        await pipeline(req.body, new Transform({ transform(chunk, encoding, done) { item.size += chunk.length; done(item.size > maxAssetSize ? fail(413,'单个文件最大 2GB') : null, chunk) } }), createWriteStream(assetPath(item), { flags: 'wx', mode: 0o600 }))
        if (!item.size) throw fail(400, '文件内容为空')
        db.prepare('INSERT INTO publisher_assets VALUES (?,?,?,?,?)').run(item.id,name,type,item.size,item.created)
        return item
      } catch (error) { await unlink(assetPath(item)).catch(() => {}); throw error }
    })
    routes.get('/api/publisher/assets/:id', async (req, reply) => {
      const item = asset(req.params.id)
      if (!item) throw fail(404, '素材不存在')
      if (!(await stat(assetPath(item)).catch(() => null))) throw fail(410, '素材文件已丢失')
      return reply.header('Content-Type','application/octet-stream').header('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(item.name)).send(createReadStream(assetPath(item)))
    })
    routes.delete('/api/publisher/assets/:id', async req => {
      const item = asset(req.params.id)
      if (!item) throw fail(404, '素材不存在')
      const inUse = db.prepare('SELECT data FROM publisher_works UNION ALL SELECT data FROM publisher_jobs').all().some(row => { const data=JSON.parse(row.data); return data.cover === item.id || data.assets?.includes(item.id) })
      if (inUse) throw fail(409, '素材已被作品或发布记录引用')
      await unlink(assetPath(item)).catch(() => {})
      db.prepare('DELETE FROM publisher_assets WHERE id=?').run(item.id)
      return { deleted: true }
    })
    routes.post('/api/publisher/accounts', req => {
      const platform = publisherPlatforms.find(p => p.id === req.body?.platform), name = field(req.body?.name,60)
      if (!platform || !name) throw fail(400,'请选择平台并填写账号名称')
      const id=randomUUID()
      db.prepare('INSERT INTO publisher_accounts VALUES (?,?,?,?,?)').run(id,platform.id,name,'unchecked',Date.now())
      return account(id)
    })
    routes.post('/api/publisher/accounts/:id/:action', async (req, reply) => {
      const a = account(req.params.id), action = req.params.action
      if (!a || !['login','check'].includes(action)) throw fail(404,'账号或操作不存在')
      if (!(await runtime.status()).ready || installing.status === 'running') throw fail(409,'请先完成发布引擎安装')
      if (db.prepare("SELECT id FROM publisher_jobs WHERE account_id=? AND status IN ('queued','running','waiting_user','submitting')").get(a.id)) throw fail(409,'该账号已有任务，请等待完成')
      const id = enqueue(a,action); void pump()
      return reply.code(202).send({id})
    })
    routes.delete('/api/publisher/accounts/:id', async req => {
      const a = account(req.params.id)
      if (!a) throw fail(404,'账号不存在')
      if (db.prepare("SELECT id FROM publisher_jobs WHERE account_id=? AND status IN ('queued','running','waiting_user','submitting')").get(a.id)) throw fail(409,'请先等待该账号任务结束')
      await rm(join(directory, 'sessions', a.id), { recursive:true, force:true })
      db.prepare('DELETE FROM publisher_accounts WHERE id=?').run(a.id)
      return {deleted:true}
    })
    function saveWork(req) {
      const body = req.body || {}, kind = body.kind
      if (!['video','note','article'].includes(kind)) throw fail(400,'作品类型无效')
      const title = field(body.title,1000), description = field(body.description ?? '',20000)
      if (!title) throw fail(400,'请填写标题')
      const assets = Array.isArray(body.assets) ? [...new Set(body.assets)] : []
      const cover = body.cover || ''
      if (assets.length > 18 || assets.some(id => typeof id !== 'string' || !asset(id))) throw fail(400,'作品素材无效')
      if (kind === 'video' && (assets.length !== 1 || asset(assets[0]).type !== 'video')) throw fail(400,'请选择一个视频')
      if (kind === 'note' && (!assets.length || assets.some(id => asset(id).type !== 'image'))) throw fail(400,'图文作品需要图片')
      if (kind === 'article' && (!description || assets.some(id => asset(id).type !== 'image'))) throw fail(400,'请填写文章正文，配图须为图片')
      if (cover && asset(cover)?.type !== 'image') throw fail(400,'封面必须为图片')
      const tags = Array.isArray(body.tags) ? body.tags.map(t=>field(t,40)).filter(Boolean) : []
      if (tags.length > 10) throw fail(400,'最多 10 个话题')
      const overrides = {}
      for (const p of publisherPlatforms) {
        const value=body.overrides?.[p.id]
        if (value) overrides[p.id]={ title:field(value.title ?? '',p.titleLimit), description:field(value.description ?? '',20000) }
      }
      const id=req.params.id || randomUUID()
      if(req.params.id && !work(id))throw fail(404,'作品不存在')
      const bilibiliCategory=field(body.bilibiliCategory ?? '',100), bilibiliSource=field(body.bilibiliSource ?? '',1000)
      const data={kind,title,description,assets,cover,tags,overrides,bilibiliCategory,bilibiliSource,bilibiliCopyright:body.bilibiliCopyright==='reprint'?'reprint':'original'}
      db.prepare('INSERT INTO publisher_works VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated=excluded.updated').run(id,JSON.stringify(data),Date.now())
      return work(id)
    }
    routes.post('/api/publisher/works',saveWork)
    routes.put('/api/publisher/works/:id',saveWork)
    routes.delete('/api/publisher/works/:id',req=>{
      if(db.prepare("SELECT id FROM publisher_jobs WHERE work_id=? AND status IN ('queued','running','waiting_user','submitting')").get(req.params.id))throw fail(409,'作品正在分发')
      return {deleted:db.prepare('DELETE FROM publisher_works WHERE id=?').run(req.params.id).changes}
    })
    routes.post('/api/publisher/works/:id/publish',async(req,reply)=>{
      if(!(await runtime.status()).ready || installing.status==='running')throw fail(409,'请先安装发布引擎')
      const w=work(req.params.id), ids=req.body?.accounts
      if(!w)throw fail(404,'作品不存在')
      if(!Array.isArray(ids)||!ids.length||ids.length>10||new Set(ids).size!==ids.length)throw fail(400,'请选择 1–10 个账号')
      const mode=req.body.mode??'publish'
      if(!['publish','draft'].includes(mode))throw fail(400,'分发操作无效')
      const selected=ids.map(account)
      for(const a of selected){
        if(!a)throw fail(400,'账号不存在')
        const p=publisherPlatforms.find(p=>p.id===a.platform)
        if(!p.kinds.includes(w.kind))throw fail(400,p.name+'不支持此作品类型')
        if(mode==='draft'&&!p.draftKinds?.includes(w.kind))throw fail(400,p.name+'暂不支持同步此作品到草稿箱')
        if(a.status!=='ready')throw fail(409,a.name+'需要先检查登录状态')
        const title=w.overrides?.[a.platform]?.title||w.title
        if([...title].length>p.titleLimit)throw fail(400,p.name+'标题最多 '+p.titleLimit+' 字，请设置平台标题')
        if(a.platform==='wechat'&&!w.cover)throw fail(400,'公众号文章需要封面')
        if(a.platform==='bilibili'){
          if(!w.tags.length)throw fail(400,'B站投稿至少填写一个话题')
          if(!w.bilibiliCategory?.includes('/'))throw fail(400,'请在平台设置中填写B站分区，例如：科技/计算机技术')
          if(w.bilibiliCopyright==='reprint'&&!w.bilibiliSource)throw fail(400,'B站转载作品需要填写来源')
        }
        if(db.prepare("SELECT id FROM publisher_jobs WHERE work_id=? AND account_id=? AND action='publish' AND status NOT IN ('failed','cancelled')").get(w.id,a.id))throw fail(409,a.name+'已有分发记录，请先在发布中心核对，避免重复发布')
      }
      const jobs=db.transaction(()=>selected.map(a=>enqueue(a,'publish',{...w,title:w.overrides?.[a.platform]?.title||w.title,description:w.overrides?.[a.platform]?.description||w.description,mode},w.id)))()
      void pump()
      return reply.code(202).send({jobs})
    })
    routes.post('/api/publisher/jobs/:id/cancel',req=>{
      const row=job(req.params.id)
      if(!row||!activeStates.includes(row.status))throw fail(409,'任务已结束')
      if(row.status==='queued')update(row.id,'cancelled','已取消')
      else if(!runtime.stop?.(row.id))throw fail(409,'进程已结束，请刷新查看结果')
      return {cancelled:true}
    })
    routes.post('/api/publisher/jobs/:id/resolve',req=>{
      const row=job(req.params.id)
      if(!row||!['unknown','submitted'].includes(row.status))throw fail(409,'此任务不需要人工核对')
      const status=req.body?.status
      if(!['published','failed','draft'].includes(status) || (status==='draft' && JSON.parse(row.data).mode!=='draft'))throw fail(400,'请选择已发布或确认未发布')
      update(row.id,status,status==='published'?'用户已在平台确认发布':status==='draft'?'用户已在平台确认草稿保存':'用户已在平台确认未发布，可重新分发')
      return {resolved:true}
    })
  })
  return { pump }
}
