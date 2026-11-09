import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
const win=process.platform==='win32'
const root=resolve(process.argv[2]||resolve(import.meta.dirname,win?'../artifacts/desktop-payload':'../artifacts/desktop-payload-macos'))
const packs=resolve(process.argv[3]||resolve(import.meta.dirname,'../artifacts/release/engines'))
assert.ok(!existsSync(join(root,'engines')),'核心包不应再包含转换引擎')
const data=mkdtempSync(join(tmpdir(),'workbench-desktop-test-')),ready=join(data,'ready')
const token=crypto.randomUUID()
const env={...process.env,PATH:win?join(process.env.SystemRoot,'System32'):'/usr/bin:/bin',NODE_PATH:'',PYTHONHOME:'',PYTHONPATH:'',WORKBENCH_DESKTOP:'1',WORKBENCH_PORT:'0',WORKBENCH_DATA_DIR:data,WORKBENCH_SESSION_TOKEN:token,WORKBENCH_READY_FILE:ready,WORKBENCH_PACK_DIRS:packs,WORKBENCH_7Z:win?join(process.env.USERPROFILE,'scoop/apps/7zip/current/7z.exe'):''}
const child=spawn(join(root,win?'node.exe':'node'),[join(root,'desktop/server-bootstrap.js')],{cwd:tmpdir(),env,windowsHide:true,stdio:['ignore','pipe','pipe']})
let logs='';child.stdout.on('data',chunk=>logs+=chunk);child.stderr.on('data',chunk=>logs+=chunk)
try{
  for(let i=0;!existsSync(ready);i++){if(i>600||child.exitCode!==null)throw Error('Backend failed: '+logs);await new Promise(r=>setTimeout(r,100))}
  const url=readFileSync(ready,'utf8'),headers={Cookie:`workbench_session=${token}`}
  assert.equal((await fetch(url+'/api/entries')).status,403)
  assert.equal((await fetch(url+'/__desktop/start?token='+token,{redirect:'manual'})).status,302)
  assert.equal((await fetch(url+'/',{headers})).status,200)
  assert.deepEqual(await(await fetch(url+'/api/entries',{headers})).json(),[])
  const created=await fetch(url+'/api/entries',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({type:'account',name:'desktop smoke test'})})
  assert.equal(created.status,200)
  const convert=async(name,buffer,mode,fields={})=>{
    const form=new FormData();form.append('file',new Blob([buffer]),name)
    for(const [key,value] of Object.entries(fields))form.append(key,value)
    const response=await fetch(url+'/api/file-tools/convert?mode='+mode,{method:'POST',headers,body:form})
    if(!response.ok)throw Error(name+': '+await response.text())
    assert.ok((await response.arrayBuffer()).byteLength>0)
  }
  await convert('test.png',await sharp({create:{width:16,height:16,channels:3,background:'#618a6c'}}).png().toBuffer(),'image',{format:'webp'})
  const json=async(path,options)=>{const response=await fetch(url+path,{...options,headers:{...headers,...options?.headers}});const body=await response.json();if(!response.ok)throw Error(path+': '+body.error);return body}
  // 核心包不带引擎：此时应全部缺失
  const before=await json('/api/engines')
  assert.ok(before.engines.every(engine=>engine.source===null),'清空 PATH 后不应找到任何转换引擎：'+JSON.stringify(before.engines))
  console.log('Engine packs found:',before.packs.map(pack=>pack.name+(pack.error?' ('+pack.error+')':'')).join(', ')||'none')
  // 也验证后端引用的 src/ 共享模块（信息管理字段）已打进 payload
  assert.equal((await json('/api/entries')).length,1)
  for(const id of ['office','media','pandoc','pdf-word','asr']){
    const pack=before.packs.find(item=>item.id===id)
    assert.ok(pack,'缺少引擎包 '+id+'.wbpack，先运行 npm run desktop:engines')
    const started=Date.now();await json('/api/engines/import-local',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({file:pack.file})})
    console.log(`Imported ${id} in ${((Date.now()-started)/1000).toFixed(1)}s`)
  }
  const after=await json('/api/engines')
  assert.ok(after.engines.every(engine=>engine.source==='imported'),JSON.stringify(after.engines))
  const pdf=await PDFDocument.create();pdf.addPage().drawText('Desktop PDF conversion test')
  await convert('test.pdf',await pdf.save(),'pdf-docx')
  await convert('test.txt',Buffer.from('Desktop office conversion test'),'universal',{target:'docx'})
  await convert('test.md',Buffer.from('# Desktop pandoc test'),'universal',{target:'html'})
  await convert('test.srt',Buffer.from('1\n00:00:00,000 --> 00:00:01,000\nhello\n'),'universal',{target:'vtt'})
  const capabilities=await json('/api/file-tools/capabilities')
  assert.ok(Object.entries(capabilities.engines).every(([id,ok])=>ok||id==='calibre'),JSON.stringify(capabilities.engines))
  const engines=join(data,'engines')
  const exe=name=>win?name+'.exe':name
  for(const name of ['ffmpeg','ffprobe'])execFileSync(join(engines,'media',exe(name)),['-version'],{env,windowsHide:true})
  execFileSync(join(engines,'pdf-word',win?'python.exe':'bin/python3'),['-I','-c','import pdf2docx,pymupdf; print("PDF engines OK")'],{env,windowsHide:true})
  execFileSync(join(engines,'pandoc',exe('pandoc')),['--version'],{env,windowsHide:true})
  execFileSync(join(engines,'office',win?'program/soffice.com':'LibreOffice.app/Contents/MacOS/soffice'),['--headless','--version'],{env,windowsHide:true,timeout:60000})
  // 语音转文字：后端识别到引擎，并用引擎自带 Python 跑一遍转写脚本（macOS 用 say 生成普通话，其他系统用静音）
  assert.equal((await json('/api/transcribe/status')).available,true)
  const wav=join(data,'speech.wav'),ffmpeg=join(engines,'media',exe('ffmpeg'))
  let spoken=false
  if(!win)try{execFileSync('/usr/bin/say',['-v','Tingting','-o',join(data,'speech.aiff'),'今天天气很好'],{env});spoken=true}catch{}
  execFileSync(ffmpeg,['-v','error','-y',...(spoken?['-i',join(data,'speech.aiff')]:['-f','lavfi','-i','anullsrc=r=16000:cl=mono','-t','2']),'-ac','1','-ar','16000','-c:a','pcm_s16le',wav],{env,windowsHide:true})
  const transcript=JSON.parse(execFileSync(join(engines,'asr',win?'python.exe':'bin/python3'),['-I',join(root,'server/python/asr_transcribe.py'),join(engines,'asr','models'),wav,'天气'],{env,windowsHide:true,encoding:'utf8',timeout:180000}))
  if(spoken)assert.match(transcript.text,/天气/);else assert.equal(typeof transcript.text,'string')
  console.log('ASR OK:',transcript.text||'(静音)')
  console.log('PASS: core without engines, clean PATH, authenticated server, frontend, fresh SQLite; engine packs imported: FFmpeg, Python PDF, Pandoc, LibreOffice, ASR. Data: '+data)
}finally{if(child.exitCode===null&&child.signalCode===null){child.kill();await new Promise(resolve=>child.once("exit",resolve))}}
