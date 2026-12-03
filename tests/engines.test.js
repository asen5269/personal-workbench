import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, delimiter } from 'node:path'
import { createEngineManager, PLATFORM } from '../server/lib/engines.js'

const exe = name => process.platform === 'win32' ? name + '.exe' : name

function makePack(dir, name, manifest, files) {
  const stage = join(dir, 'stage-' + name)
  mkdirSync(stage, { recursive: true })
  if (manifest) writeFileSync(join(stage, 'manifest.json'), JSON.stringify(manifest))
  for (const file of files) { mkdirSync(join(stage, file, '..'), { recursive: true }); writeFileSync(join(stage, file), 'x') }
  const pack = join(dir, 'packs', name + '.wbpack')
  mkdirSync(join(dir, 'packs'), { recursive: true })
  execFileSync('tar', ['-cf', pack, '-C', stage, '.'])
  return pack
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'wb-engines-'))
  const env = { PATH: '/usr/bin' + delimiter + '/bin' }
  const manager = createEngineManager({ userDir: join(dir, 'data/engines'), bundledDir: join(dir, 'bundled'), packDirs: [join(dir, 'packs')], env })
  return { dir, env, manager }
}

test('引擎包：识别、导入后写入环境变量和 PATH，可卸载', async () => {
  const { dir, env, manager } = setup()
  const pack = makePack(dir, 'pandoc', { format: 'workbench-engine', id: 'pandoc', version: '3.6', platform: PLATFORM }, [exe('pandoc')])
  const [found] = await manager.packs()
  assert.equal(found.id, 'pandoc')
  assert.equal(found.version, '3.6')
  assert.equal(found.installed, false)

  const result = await manager.installLocal(pack)
  assert.equal(result.id, 'pandoc')
  assert.equal(env.WORKBENCH_PANDOC, join(manager.userDir, 'pandoc', exe('pandoc')))
  assert.ok(env.PATH.startsWith(join(manager.userDir, 'pandoc') + delimiter))
  const pandoc = (await manager.status()).find(e => e.id === 'pandoc')
  assert.equal(pandoc.source, 'imported')
  assert.equal(pandoc.version, '3.6')
  assert.ok(pandoc.size > 0)
  assert.equal((await manager.packs())[0].current, true)

  await manager.remove('pandoc')
  assert.equal(env.WORKBENCH_PANDOC, undefined)
  assert.equal(env.PATH, '/usr/bin' + delimiter + '/bin')
  assert.ok(!existsSync(join(manager.userDir, 'pandoc')))
})

test('引擎包：安装目录内置的引擎可被识别，导入的同名引擎优先', async () => {
  const { dir, env, manager } = setup()
  mkdirSync(join(dir, 'bundled/media'), { recursive: true })
  for (const name of ['ffmpeg', 'ffprobe']) writeFileSync(join(dir, 'bundled/media', exe(name)), 'x')
  manager.apply()
  assert.equal(env.WORKBENCH_FFMPEG, join(dir, 'bundled/media', exe('ffmpeg')))
  assert.equal((await manager.status()).find(e => e.id === 'media').source, 'bundled')
  const pack = makePack(dir, 'media', { format: 'workbench-engine', id: 'media', version: '8.0' }, [exe('ffmpeg'), exe('ffprobe')])
  await manager.installLocal(pack)
  assert.equal(env.WORKBENCH_FFMPEG, join(manager.userDir, 'media', exe('ffmpeg')))
})

test('引擎包：拒绝不完整、未知、平台不符的包和扫描目录外的路径', async () => {
  const { dir, manager } = setup()
  const broken = makePack(dir, 'broken', { format: 'workbench-engine', id: 'media' }, [exe('ffmpeg')])
  await assert.rejects(manager.installLocal(broken), /不完整/)
  const unknown = makePack(dir, 'unknown', { format: 'workbench-engine', id: 'calc' }, ['a'])
  await assert.rejects(manager.installLocal(unknown), /未知的引擎/)
  const other = makePack(dir, 'other', { format: 'workbench-engine', id: 'pandoc', platform: 'plan9-mips' }, [exe('pandoc')])
  await assert.rejects(manager.installLocal(other), /适用于 plan9-mips/)
  const plain = makePack(dir, 'plain', null, ['readme.txt'])
  await assert.rejects(manager.installLocal(plain), /缺少 manifest/)
  await assert.rejects(manager.installLocal('/etc/passwd'), /没有找到/)
  const listed = await manager.packs()
  assert.equal(listed.length, 4)
  assert.ok(listed.every(p => p.error || p.id))
  assert.deepEqual((await manager.status()).filter(e => e.source === 'imported'), [])
})

// 本地 HTTP 服务模拟 GitHub Releases：目录文件 + 引擎包，支持 Range
async function serve(files, { interruptAfter = 0 } = {}) {
  const hits = []
  const server = createServer((req, res) => {
    const file = files[req.url.slice(1)]
    hits.push({ url: req.url, range: req.headers.range })
    if (!file) { res.writeHead(404).end(); return }
    const start = req.headers.range ? Number(/bytes=(\d+)-/.exec(req.headers.range)[1]) : 0
    const body = file.subarray(start)
    res.writeHead(start ? 206 : 200, { 'content-length': body.length })
    if (interruptAfter && !start && req.url.endsWith('.wbpack')) { res.write(body.subarray(0, interruptAfter)); setTimeout(() => res.destroy(), 20); return }
    res.end(body)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { base: `http://127.0.0.1:${server.address().port}`, hits, close: () => server.close() }
}
const catalogOf = (pack, extra = {}) => Buffer.from(JSON.stringify({ format: 'workbench-engine-catalog', platform: PLATFORM, engines: [{ id: 'pandoc', version: '3.6', file: 'pandoc.wbpack', size: pack.length, sha256: createHash('sha256').update(pack).digest('hex'), ...extra }] }))
const settle = async manager => { while (['downloading', 'verifying', 'installing'].includes(manager.downloadStatus()?.state)) await new Promise(r => setTimeout(r, 10)); return manager.downloadStatus() }

test('在线下载：读取目录、下载、校验后安装', async () => {
  const { dir } = setup()
  const pack = readFileSync(makePack(dir, 'pandoc', { format: 'workbench-engine', id: 'pandoc', version: '3.6', platform: PLATFORM }, [exe('pandoc')]))
  const remote = await serve({ 'engines.json': catalogOf(pack), 'pandoc.wbpack': pack })
  try {
    const env = { PATH: '/usr/bin' + delimiter + '/bin' }
    const manager = createEngineManager({ userDir: join(dir, 'data/engines'), env, catalogUrl: remote.base + '/engines.json' })
    const [entry] = await manager.online()
    assert.deepEqual([entry.id, entry.version, entry.installed], ['pandoc', '3.6', false])
    assert.equal(entry.sha256, undefined)
    await manager.download('pandoc')
    const job = await settle(manager)
    assert.equal(job.state, 'done', job.error)
    assert.equal(env.WORKBENCH_PANDOC, join(manager.userDir, 'pandoc', exe('pandoc')))
    assert.ok(!existsSync(join(manager.userDir, '.download-pandoc.part')))
    assert.equal((await manager.online())[0].current, true)
    await assert.rejects(manager.download('calc'), /没有这个引擎/)
  } finally { remote.close() }
})

test('在线下载：校验和不符时丢弃，不安装', async () => {
  const { dir } = setup()
  const pack = readFileSync(makePack(dir, 'pandoc', { format: 'workbench-engine', id: 'pandoc', version: '3.6' }, [exe('pandoc')]))
  const remote = await serve({ 'engines.json': catalogOf(pack, { sha256: 'a'.repeat(64) }), 'pandoc.wbpack': pack })
  try {
    const manager = createEngineManager({ userDir: join(dir, 'data/engines'), env: { PATH: '/usr/bin' }, catalogUrl: remote.base + '/engines.json' })
    await manager.download('pandoc')
    const job = await settle(manager)
    assert.equal(job.state, 'error')
    assert.match(job.error, /校验失败/)
    assert.ok(!existsSync(join(manager.userDir, '.download-pandoc.part')))
    assert.ok(!existsSync(join(manager.userDir, 'pandoc')))
  } finally { remote.close() }
})

test('在线下载：连接中断后保留已下载部分，重试时断点续传', async () => {
  const { dir } = setup()
  const pack = readFileSync(makePack(dir, 'pandoc', { format: 'workbench-engine', id: 'pandoc', version: '3.6' }, [exe('pandoc'), 'pad.bin']))
  const remote = await serve({ 'engines.json': catalogOf(pack), 'pandoc.wbpack': pack }, { interruptAfter: 100 })
  try {
    const manager = createEngineManager({ userDir: join(dir, 'data/engines'), env: { PATH: '/usr/bin' }, catalogUrl: remote.base + '/engines.json' })
    await manager.download('pandoc')
    assert.equal((await settle(manager)).state, 'error')
    assert.equal(readFileSync(join(manager.userDir, '.download-pandoc.part')).length, 100)
    await manager.download('pandoc')
    const job = await settle(manager)
    assert.equal(job.state, 'done', job.error)
    assert.ok(remote.hits.some(h => h.range === 'bytes=100-'))
  } finally { remote.close() }
})

test('在线下载：目录不可用或不安全时给出明确错误', async () => {
  const { dir } = setup()
  const mk = catalogUrl => createEngineManager({ userDir: join(dir, 'data/engines'), env: { PATH: '/usr/bin' }, catalogUrl })
  await assert.rejects(mk('http://example.com/engines.json').online(), /必须是 https/)
  const remote = await serve({ 'bad.json': Buffer.from('{"format":"x"}') })
  try {
    await assert.rejects(mk(remote.base + '/missing.json').online(), /尚未发布/)
    await assert.rejects(mk(remote.base + '/bad.json').online(), /格式不正确/)
  } finally { remote.close() }
})
