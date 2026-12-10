import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import Fastify from 'fastify'
import Database from 'better-sqlite3'
import { registerPublisher } from '../server/lib/publisher.js'

async function setup(t, execute) {
  const directory = await mkdtemp(join(tmpdir(),'workbench-publisher-'))
  const db = new Database(':memory:'), app = Fastify()
  const calls=[]
  const runtime={ status:async()=>({ready:true,revision:'test'}),install:async()=>{},execute:async(job,emit)=>{calls.push(job);return execute?execute(job,emit):{status:job.action==='publish'?'submitted':'ready'}} }
  registerPublisher(app,db,{directory,runtime,maxAssetSize:50})
  await app.ready()
  t.after(async()=>{await app.close();db.close();await rm(directory,{recursive:true,force:true})})
  const send=async(method,url,payload)=>{const response=await app.inject({method,url:'/api/publisher'+url,payload});return {code:response.statusCode,data:response.json()}}
  const list=async()=> (await send('GET','')).data
  const wait=async()=>{for(let i=0;i<100;i++){if(!(await list()).jobs.some(j=>['queued','running','submitting','waiting_user'].includes(j.status)))return;await new Promise(r=>setTimeout(r,5))}throw Error('queue did not finish')}
  const addAccount=async(platform='douyin')=>{const {data:a}=await send('POST','/accounts',{platform,name:'测试账号'});await send('POST','/accounts/'+a.id+'/check',{});await wait();return a}
  const upload=async(name='video.mp4')=>{const r=await app.inject({method:'POST',url:'/api/publisher/assets?name='+name,headers:{'content-type':'application/octet-stream'},payload:Buffer.from('video-data')});assert.equal(r.statusCode,200,r.body);return r.json()}
  return {app,db,directory,calls,send,list,wait,addAccount,upload}
}

test('publisher snapshots work, runs serially, blocks duplicates and exposes no session data',async t=>{
  const env=await setup(t)
  const a=await env.addAccount(), b=await env.addAccount('xiaohongshu'),asset=await env.upload()
  const {data:w,code}=await env.send('POST','/works',{kind:'video',title:'标题',description:'简介',assets:[asset.id],tags:['测试']})
  assert.equal(code,200)
  const created=await env.send('POST','/works/'+w.id+'/publish',{accounts:[a.id,b.id]})
  assert.equal(created.code,202)
  await env.wait()
  const jobs=(await env.list()).jobs.filter(j=>j.action==='publish')
  assert.equal(jobs.length,2)
  assert.ok(jobs.every(j=>j.status==='submitted'))
  const runs=env.calls.filter(j=>j.action==='publish')
  assert.notEqual(runs[0].id,runs[1].id)
  assert.equal(runs[0].files[0].id,asset.id)
  assert.equal(JSON.stringify(jobs).includes('cookies'),false)
  await env.send('POST','/accounts/'+a.id+'/check',{});await env.wait()
  assert.equal((await env.send('POST','/works/'+w.id+'/publish',{accounts:[a.id]})).code,409)
  assert.equal((await env.send('DELETE','/assets/'+asset.id)).code,409)
  assert.equal((await env.send('POST','/jobs/'+jobs.find(j=>j.account_id===a.id).id+'/resolve',{status:'failed'})).code,200)
  assert.equal((await env.send('POST','/works/'+w.id+'/publish',{accounts:[a.id]})).code,202)
  await env.wait()
})

test('publisher validates assets, platform compatibility, title limits, request origins and missing files',async t=>{
  const e=await setup(t),a=await e.addAccount('xiaohongshu'),asset=await e.upload()
  assert.equal((await e.send('POST','/works',{kind:'video',title:'标题',assets:['../../private']})).code,400)
  const w=(await e.send('POST','/works',{kind:'video',title:'长'.repeat(21),assets:[asset.id],tags:[]})).data
  assert.equal((await e.send('POST','/works/'+w.id+'/publish',{accounts:[a.id]})).code,400)
  await e.send('PUT','/works/'+w.id,{...w,overrides:{xiaohongshu:{title:'短标题'}}})
  const cross=await e.app.inject({method:'POST',url:'/api/publisher/accounts',headers:{origin:'https://malicious.example'},payload:{name:'账号',platform:'douyin'}})
  assert.equal(cross.statusCode,403)
  const bad=await e.app.inject({method:'POST',url:'/api/publisher/assets?name=..%2Fbad.mp4',headers:{'content-type':'application/octet-stream'},payload:'data'})
  assert.equal(bad.statusCode,400)
  const big=await e.app.inject({method:'POST',url:'/api/publisher/assets?name=big.mp4',headers:{'content-type':'application/octet-stream'},payload:Buffer.alloc(51)})
  assert.equal(big.statusCode,413)
  await rm(join(e.directory,'assets',asset.id+'.mp4'))
  await e.send('POST','/works/'+w.id+'/publish',{accounts:[a.id]});await e.wait()
  assert.equal((await e.list()).jobs.find(j=>j.action==='publish').status,'failed')
})

test('publisher does not retry uncertain submissions or replay tasks after restart',async t=>{
  let count=0
  const e=await setup(t,async(job,emit)=>{
    if(job.action!=='publish')return {status:'ready'}
    count++;emit({type:'stage',status:'submitting',message:'已提交'})
    throw Error('browser disconnected')
  })
  const a=await e.addAccount(),asset=await e.upload(),w=(await e.send('POST','/works',{kind:'video',title:'标题',assets:[asset.id]})).data
  await e.send('POST','/works/'+w.id+'/publish',{accounts:[a.id]});await e.wait()
  assert.equal(count,1)
  const record=(await e.list()).jobs.find(j=>j.action==='publish')
  assert.equal(record.status,'unknown')
  await e.send('POST','/accounts/'+a.id+'/check',{});await e.wait()
  assert.equal((await e.send('POST','/works/'+w.id+'/publish',{accounts:[a.id]})).code,409)
  e.db.prepare("UPDATE publisher_jobs SET status='queued' WHERE id=?").run(record.id)
  const second=Fastify();registerPublisher(second,e.db,{directory:e.directory,runtime:{status:async()=>({ready:true})}})
  await second.ready();await second.close()
  assert.equal(e.db.prepare('SELECT status FROM publisher_jobs WHERE id=?').get(record.id).status,'cancelled')
})


test('Python bridge blocks repeated submit clicks without blocking navigation',async t=>{
  try {
    await promisify(execFile)(process.platform==='win32'?'python':'python3',['tests/publisher_bridge_test.py'],{cwd:join(import.meta.dirname,'..')})
  } catch(error) {
    if(error.code==='ENOENT'){t.skip('Python not installed');return}
    throw error
  }
})

test('WeChat Channels supports account login and video distribution, rejects notes and duplicate submissions',async t=>{
  const e=await setup(t),a=await e.addAccount('tencent')
  const channels=(await e.list()).platforms.find(p=>p.id==='tencent')
  assert.equal(channels.name,'微信视频号')
  assert.deepEqual(channels.kinds,['video'])
  assert.equal((await e.send('POST','/accounts/'+a.id+'/login',{})).code,202)
  await e.wait()
  assert.ok(e.calls.some(j=>j.account.platform==='tencent'&&j.action==='login'))
  const video=await e.upload(),cover=await e.upload('cover.jpg')
  const work=(await e.send('POST','/works',{kind:'video',title:'视频标题',description:'视频简介',tags:['历史'],assets:[video.id],cover:cover.id,overrides:{tencent:{title:'视频号标题',description:'视频号简介'}}})).data
  assert.equal((await e.send('POST','/works/'+work.id+'/publish',{accounts:[a.id]})).code,202)
  await e.wait()
  const run=e.calls.find(j=>j.action==='publish')
  assert.equal(run.account.platform,'tencent')
  assert.equal(run.title,'视频号标题')
  assert.equal(run.description,'视频号简介')
  assert.deepEqual(run.tags,['历史'])
  assert.equal(run.cover,cover.id)
  assert.equal(run.files.length,2)
  await e.send('POST','/accounts/'+a.id+'/check',{});await e.wait()
  assert.equal((await e.send('POST','/works/'+work.id+'/publish',{accounts:[a.id]})).code,409)
  const note=(await e.send('POST','/works',{kind:'note',title:'图文',assets:[cover.id]})).data
  const rejected=await e.send('POST','/works/'+note.id+'/publish',{accounts:[a.id]})
  assert.equal(rejected.code,400)
  assert.match(rejected.data.error,/微信视频号不支持/)
})

test('installed pinned WeChat Channels module imports and accepts bridge upload arguments',async t=>{
  const engine=join(import.meta.dirname,'../server/data/publisher/engine')
  const python=join(engine,'venv',process.platform==='win32'?'Scripts/python.exe':'bin/python')
  if(!await stat(python).catch(()=>null)){t.skip('Publisher engine not installed');return}
  const script=`import argparse, importlib, sys, tempfile
from pathlib import Path
sys.path.insert(0, str(Path(sys.argv[1]) / "server/python"))
import publisher_bridge as bridge
with tempfile.TemporaryDirectory() as directory:
    bridge.configure({"engine": sys.argv[2], "directory": directory, "account": {"id": "test"}})
    module = importlib.import_module("sau_commands.tencent")
    parser = argparse.ArgumentParser()
    module.register(parser.add_subparsers(dest="platform", required=True))
    for action in ("login", "check"):
        flags = ["--headed"] if action == "login" else []
        parsed = parser.parse_args(["tencent", action, "--account", "workbench", *flags])
        assert parsed.action == action
    video = Path(directory) / "video.mp4"
    cover = Path(directory) / "cover.jpg"
    video.write_bytes(b"video")
    cover.write_bytes(b"cover")
    args = parser.parse_args(["tencent", "upload-video", "--account", "workbench", "--file", str(video), "--title=标题", "--desc=简介", "--tags=历史", "--thumbnail", str(cover), "--headed", "--draft"])
    assert args.title == "标题" and args.desc == "简介" and args.headless is False
    assert args.thumbnail == cover and args.draft is True
`
  await promisify(execFile)(python,['-c',script,join(import.meta.dirname,'..'),engine],{timeout:30000})
})

test('draft queues retain mode and unsupported mixed accounts cannot trigger publication',async t=>{
  const e=await setup(t,async job=>({status:job.action==='publish'?'draft':'ready'}))
  const channels=await e.addAccount('tencent'),douyin=await e.addAccount('douyin'),video=await e.upload()
  const work=(await e.send('POST','/works',{kind:'video',title:'视频草稿',assets:[video.id]})).data
  const platforms=(await e.list()).platforms
  assert.deepEqual(platforms.find(p=>p.id==='tencent').draftKinds,['video'])
  assert.deepEqual(platforms.find(p=>p.id==='wechat').draftKinds,['article'])
  const mixed=await e.send('POST','/works/'+work.id+'/publish',{accounts:[channels.id,douyin.id],mode:'draft'})
  assert.equal(mixed.code,400)
  assert.match(mixed.data.error,/抖音暂不支持/)
  assert.equal(e.calls.filter(j=>j.action==='publish').length,0)
  assert.equal((await e.send('POST','/works/'+work.id+'/publish',{accounts:[channels.id],mode:'invalid'})).code,400)
  assert.equal((await e.send('POST','/works/'+work.id+'/publish',{accounts:[channels.id],mode:'draft'})).code,202)
  await e.wait()
  const run=e.calls.find(j=>j.action==='publish')
  assert.equal(run.mode,'draft')
  const job=(await e.list()).jobs.find(j=>j.action==='publish')
  assert.equal(job.mode,'draft')
  assert.equal(job.status,'draft')
})

test('Chrome safe-fill mode works for Douyin and WeChat Channels without Python engine and supports manual publish confirmation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'workbench-publisher-cdp-'))
  const db = new Database(':memory:'), app = Fastify()
  const calls = []
  const runtime = {
    status: async () => ({ ready: false, chromeFill: { ready: true, browser: '/fake/chrome', platforms: ['douyin', 'tencent'] } }),
    install: async () => {},
    execute: async job => {
      calls.push(job)
      return job.action === 'publish'
        ? { status: 'filled', message: '已在 Chrome 填好表单，请亲手点击发布' }
        : { status: 'ready', message: 'Chrome 登录有效' }
    },
  }
  registerPublisher(app, db, { directory, runtime, maxAssetSize: 50 })
  await app.ready()
  t.after(async () => { await app.close(); db.close(); await rm(directory, { recursive: true, force: true }) })
  const send = async (method, url, payload) => {
    const r = await app.inject({ method, url: '/api/publisher' + url, payload })
    return { code: r.statusCode, data: r.json() }
  }
  const wait = async () => {
    for (let i = 0; i < 100; i++) {
      const jobs = (await send('GET', '')).data.jobs
      if (!jobs.some(j => ['queued', 'running', 'submitting', 'waiting_user'].includes(j.status))) return
      await new Promise(r => setTimeout(r, 5))
    }
    throw Error('queue did not finish')
  }

  const dy = (await send('POST', '/accounts', { platform: 'douyin', name: '抖音主号' })).data
  const wx = (await send('POST', '/accounts', { platform: 'tencent', name: '视频号主号' })).data
  const xhs = (await send('POST', '/accounts', { platform: 'xiaohongshu', name: '小红书' })).data
  const video = (await app.inject({ method: 'POST', url: '/api/publisher/assets?name=demo.mp4', headers: { 'content-type': 'application/octet-stream' }, payload: Buffer.from('mp4') })).json()
  const work = (await send('POST', '/works', { kind: 'video', title: '测试视频', description: '内容简介', tags: ['测试'], assets: [video.id] })).data

  // 无 Python 引擎时，抖音/视频号可直接走 Chrome 登录
  assert.equal((await send('POST', '/accounts/' + dy.id + '/login', {})).code, 202)
  await wait()
  assert.equal(calls.at(-1).driver, 'chrome')

  // 不支持安全填表的平台应被拦截
  const bad = await send('POST', '/works/' + work.id + '/publish', { accounts: [xhs.id], mode: 'fill' })
  assert.equal(bad.code, 400)
  assert.match(bad.data.error, /暂不支持安全填表/)

  // 抖音 + 视频号（即便视频号尚未预先 check）均可直接发起安全填表
  const ok = await send('POST', '/works/' + work.id + '/publish', { accounts: [dy.id, wx.id], mode: 'fill' })
  assert.equal(ok.code, 202)
  await wait()

  const list = (await send('GET', '')).data
  const fillJobs = list.jobs.filter(j => j.action === 'publish')
  assert.equal(fillJobs.length, 2)
  assert.ok(fillJobs.every(j => j.status === 'filled' && j.mode === 'fill'))
  assert.equal(list.accounts.find(a => a.id === wx.id).status, 'ready')

  // 用户在 Chrome 手动点击发布后，可在发布中心确认已发布
  const resolved = await send('POST', '/jobs/' + fillJobs[0].id + '/resolve', { status: 'published' })
  assert.equal(resolved.code, 200)
  assert.equal((await send('GET', '')).data.jobs.find(j => j.id === fillJobs[0].id).status, 'published')
})

test('account metrics sync persists followers, history and video stats and cleans up on account deletion', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'workbench-publisher-metrics-'))
  const db = new Database(':memory:'), app = Fastify()
  const runtime = {
    status: async () => ({ ready: false, chromeFill: { ready: true, browser: '/fake/chrome', platforms: ['douyin', 'tencent'] } }),
    install: async () => {},
    execute: async job => ({
      status: 'ready',
      message: '已同步数据',
      metrics: {
        followers: job.account.platform === 'douyin' ? 12340 : 560,
        history: [{ day: '2026-11-23', followers: 540, gain: 25, loss: 5 }],
        items: [{ id: 'v1', title: '测试视频1', url: 'https://www.douyin.com/video/1', publishedAt: '2026-11-24T10:00:00Z', views: 8800, likes: 320, comments: 45, favorites: 90, shares: 18 }],
      },
    }),
  }
  registerPublisher(app, db, { directory, runtime, maxAssetSize: 50 })
  await app.ready()
  t.after(async () => { await app.close(); db.close(); await rm(directory, { recursive: true, force: true }) })
  const send = async (method, url, payload) => {
    const r = await app.inject({ method, url: '/api/publisher' + url, payload })
    return { code: r.statusCode, data: r.json() }
  }
  const wait = async () => {
    for (let i = 0; i < 100; i++) {
      const jobs = (await send('GET', '')).data.jobs
      if (!jobs.some(j => ['queued', 'running', 'submitting', 'waiting_user'].includes(j.status))) return
      await new Promise(r => setTimeout(r, 5))
    }
    throw Error('queue did not finish')
  }

  const dy = (await send('POST', '/accounts', { platform: 'douyin', name: '抖音主号' })).data
  const wx = (await send('POST', '/accounts', { platform: 'tencent', name: '视频号主号' })).data

  assert.equal((await send('POST', '/metrics/sync', {})).code, 202)
  await wait()

  const summary = (await send('GET', '/metrics')).data
  assert.equal(summary.totals.followers, 12900)
  assert.equal(summary.totals.views, 17600)
  assert.equal(summary.items.length, 2)
  assert.equal((await send('GET', '')).data.accounts.find(a => a.id === dy.id).followers, 12340)

  assert.equal((await send('DELETE', '/accounts/' + dy.id)).code, 200)
  const afterDelete = (await send('GET', '/metrics')).data
  assert.equal(afterDelete.totals.followers, 560)
  assert.equal(afterDelete.items.length, 1)
  assert.equal(afterDelete.accounts.find(a => a.id === wx.id).history.length >= 1, true)
})

test('linked local asset references original path without copying and preserves original file on delete', async t => {
  const { app, directory, send } = await setup(t)
  const externalDir = await mkdtemp(join(tmpdir(), 'workbench-external-'))
  t.after(() => rm(externalDir, { recursive: true, force: true }))
  const originFile = join(externalDir, 'my-video.mp4')
  await writeFile(originFile, Buffer.from('fake-mp4-data'))

  const linked = await send('POST', '/assets/link', { path: originFile })
  assert.equal(linked.code, 200)
  assert.equal(linked.data.name, 'my-video.mp4')
  assert.equal(linked.data.type, 'video')
  assert.equal(linked.data.source_path, originFile)

  // 未拷贝到内部 assets 目录
  const copied = await stat(join(directory, 'assets', linked.data.id + '.mp4')).catch(() => null)
  assert.equal(copied, null)

  // 重复关联同一路径复用原记录
  const linkedAgain = await send('POST', '/assets/link', { path: originFile })
  assert.equal(linkedAgain.code, 200)
  assert.equal(linkedAgain.data.id, linked.data.id)

  // 可直接读取原文件内容
  const fetched = await app.inject({ method: 'GET', url: '/api/publisher/assets/' + linked.data.id })
  assert.equal(fetched.statusCode, 200)
  assert.equal(fetched.body, 'fake-mp4-data')

  // 删除素材记录后，原文件完好保留
  const del = await send('DELETE', '/assets/' + linked.data.id)
  assert.equal(del.code, 200)
  assert.equal((await stat(originFile)).isFile(), true)
})

test('draft works created from rewrite can save title, description and tags without assets, and enforce assets on publish', async t => {
  const { send, addAccount, list } = await setup(t)
  const xhs = await addAccount('xiaohongshu')
  const dy = await addAccount('douyin')

  // 不带 draft 标记保存无素材图文/视频仍被拒绝
  assert.equal((await send('POST', '/works', { kind: 'note', title: '无图笔记', assets: [] })).code, 400)
  assert.equal((await send('POST', '/works', { kind: 'video', title: '无视频', assets: [] })).code, 400)

  // 带 draft: true 可直接创建作品（自动带入标题、正文、标签）
  const note = await send('POST', '/works', {
    draft: true,
    kind: 'note',
    title: '加班吐槽笔记',
    description: '正文内容\n\n第二段',
    tags: ['打工人', '职场吐槽'],
    assets: [],
  })
  assert.equal(note.code, 200)
  assert.equal(note.data.title, '加班吐槽笔记')
  assert.equal(note.data.description, '正文内容\n\n第二段')
  assert.deepEqual(note.data.tags, ['打工人', '职场吐槽'])

  const video = await send('POST', '/works', {
    draft: true,
    kind: 'video',
    title: '口播脚本',
    description: '口播正文内容',
    tags: [],
    assets: [],
  })
  assert.equal(video.code, 200)

  const works = (await list()).works
  assert.ok(works.some(w => w.id === note.data.id))
  assert.ok(works.some(w => w.id === video.data.id))

  // 未补齐图片/视频前禁止发起分发
  const pubNote = await send('POST', '/works/' + note.data.id + '/publish', { accounts: [xhs.id] })
  assert.equal(pubNote.code, 400)
  assert.match(pubNote.data.error, /图片/)

  const pubVideo = await send('POST', '/works/' + video.data.id + '/publish', { accounts: [dy.id] })
  assert.equal(pubVideo.code, 400)
  assert.match(pubVideo.data.error, /视频/)
})
