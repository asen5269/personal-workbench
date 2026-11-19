import { registerPublisher } from './lib/publisher.js'
import { foreignOriginError } from './lib/local-origin.js'
import { registerCustomers } from './lib/customers.js'
import { registerRewrite } from './lib/rewrite.js'
import { registerRewriteHistory } from './lib/rewrite-history.js'
import { registerImageStudio } from './lib/image-studio.js'
import { registerVideoStudio } from './lib/video-studio.js'
import { registerParseHistory } from './lib/parse-history.js'
import { registerNotes } from './lib/notes.js'
import { registerTasks, upgradeTasks } from './lib/tasks.js'
import { registerBackup, registerSettings } from './lib/backup.js'
import { registerEntries, upgradeEntries } from './lib/entries.js'
import { registerCountdowns } from './lib/countdowns.js'
import { registerSearch } from './lib/search.js'
import { registerFeeds } from './lib/feeds.js'
import { registerPersonal } from './lib/personal.js'
import { registerNetease } from './lib/netease.js'
import { registerBookmarks } from './lib/bookmarks.js'
import { registerDownloadJobs } from './lib/download-jobs.js'
import { registerToolbox } from './lib/toolbox.js'
import { registerLibrary } from './lib/library.js'
import {warmNativeReveal} from './lib/native-open.js'
import { registerFileTools } from './lib/file-tools.js'
import { registerEngines } from './lib/engines.js'
import { registerTranscribe } from './lib/transcribe.js'
import { registerPet } from './lib/pet.js'
import { registerPetStudio } from './lib/pet-studio.js'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { join } from 'node:path'
import { parseMedia } from './lib/media-parser.js'
import { prepareMedia } from './lib/media-quality.js'
import { platformReferer } from './lib/platforms.js'
import { sendLocalMedia } from './lib/media-response.js'
import { Readable } from 'node:stream'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dataDirectory, writablePublic } from './lib/app-paths.js'
import fastifyStatic from '@fastify/static'
const app = Fastify({ logger: true })
app.addHook('onRequest', async (req, reply) => {
  if (!req.url.startsWith('/api/')) return
  const error = foreignOriginError(req)
  if (error) return reply.code(403).send({ error })
})
mkdirSync(dataDirectory,{recursive:true})
const db = new Database(join(dataDirectory,'workbench.db'))
registerPublisher(app, db)
registerNotes(app, db)
registerTasks(app, db)
registerNetease(app)
registerBookmarks(app, db)
registerToolbox(app,db)
registerLibrary(app,db)
registerFileTools(app)
registerEngines(app)
const settings = registerSettings(db)
registerBackup(app, db, { directory: join(dataDirectory, 'backups'), settings, afterRestore: () => { upgradeTasks(db); upgradeEntries(db) } })
registerCustomers(app, db, settings)
registerEntries(app, db, settings)
registerCountdowns(app, db)
registerSearch(app, db)
registerFeeds(app, db)
registerPersonal(app, db, settings)

const history=registerParseHistory(app,db)
registerTranscribe(app,db)
registerRewrite(app, { history: registerRewriteHistory(app, db) })
registerImageStudio(app, db)
registerVideoStudio(app, db)
const petStore = registerPet(app)
registerPetStudio(app, { petStore })
registerDownloadJobs(app,{parseMedia,prepareMedia,platformReferer,history})
app.post('/api/parse', async (req, reply) => { const input=String(req.body?.input||'').trim();if(!input||input.length>4000)return reply.code(400).send({error:'请输入作品链接或分享内容'});try{const parsed=await parseMedia(input);const data=await prepareMedia(parsed,{original:req.body?.quality==='original',referer:platformReferer(parsed.platform)});const id=history.record(data,data,req.body?.quality==='original'?'original':'standard');return history.data(id)}catch(error){return reply.code(502).send({error:error.message,quality_report:error.qualityReport})} })
app.get('/api/media/:id', async (req, reply) => { const asset=db.prepare('SELECT * FROM parse_media WHERE id=?').get(req.params.id); if(!asset) return reply.code(404).send({error:'素材已失效，请重新解析'}); if(asset.path)return sendLocalMedia(req,reply,asset.path);const url=asset.url; try { const headers={ 'User-Agent':'Mozilla/5.0', 'Referer':asset.referer }; if(req.headers.range) headers.Range=req.headers.range; const response=await fetch(url,{headers,signal:AbortSignal.timeout(30000)}); if(!response.ok) return reply.code(502).send({error:'素材获取失败'}); for(const h of ['content-type','content-length','content-range','accept-ranges']) if(response.headers.has(h)) reply.header(h,response.headers.get(h)); if(req.query.download) reply.header('Content-Disposition',`attachment; filename="media.${req.query.download==='video'?'mp4':'jpg'}"`); return reply.code(response.status).send(Readable.fromWeb(response.body)) } catch { return reply.code(502).send({error:'素材获取失败'}) } })
if(process.env.WORKBENCH_DESKTOP==='1'){
  const token=process.env.WORKBENCH_SESSION_TOKEN
  if(!token)throw Error('Missing desktop session token')
  app.addHook('onRequest',async(req,reply)=>{
    if(req.url.startsWith('/__desktop/start?')&&req.query.token===token){reply.header('Set-Cookie',`workbench_session=${token}; HttpOnly; SameSite=Strict; Path=/`);return reply.redirect(req.query.view==='island'?'/island.html':req.query.view==='pet'?'/pet.html':'/')}
    const valid=String(req.headers.cookie||'').split(';').some(c=>c.trim()===`workbench_session=${token}`)
    if(!valid)return reply.code(403).send({error:'Unauthorized'})
    if(req.headers.origin&&req.headers.origin!==`http://${req.headers.host}`)return reply.code(403).send({error:'Invalid origin'})
  })
  app.get('/__desktop/start',()=>({}))
  mkdirSync(writablePublic,{recursive:true})
  await app.register(fastifyStatic,{root:[writablePublic,join(import.meta.dirname,'../dist')],index:['index.html']})
  app.setNotFoundHandler((req,reply)=>req.url.startsWith('/api/')?reply.code(404).send({error:'Not found'}):reply.sendFile('index.html'))
}
app.listen({port:process.env.WORKBENCH_DESKTOP==='1'?Number(process.env.WORKBENCH_PORT||38641):3001,host:'127.0.0.1'}).then(address=>{
  if(process.env.WORKBENCH_READY_FILE)writeFileSync(process.env.WORKBENCH_READY_FILE,address)
  warmNativeReveal().catch(()=>{})
}).catch(error=>{app.log.error(error);process.exit(1)})
