import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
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
