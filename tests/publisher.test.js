import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, stat } from 'node:fs/promises'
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
