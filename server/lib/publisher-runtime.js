import { spawn, execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createChromeFillRuntime } from './publisher-cdp.js'

export const PUBLISHER_REVISION = '3847fff01f5434a8a32829833163cd6723cabc59'
const scripts = join(import.meta.dirname, '../python')
export function createPublisherRuntime(directory) {
  const engine = join(directory, 'engine')
  const python = join(engine, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  const children = new Map()
  const cdp = createChromeFillRuntime(directory)
  const cdpJobs = new Set()
  const writeLog = text => mkdir(join(directory, 'logs'), { recursive: true, mode: 0o700 })
    .then(() => writeFile(join(directory, 'logs', 'last-error.log'), text, { mode: 0o600 })).catch(() => {})
  async function status() {
    let installed
    try { installed = JSON.parse(await readFile(join(engine, 'installed.json'), 'utf8')) } catch {}
    let installation
    try { installation = JSON.parse(await readFile(join(engine, 'install-state.json'), 'utf8')) } catch {}
    if (installation?.status === 'running' && Date.now() - (installation.updated || 0) > 30 * 60_000) installation = { status: 'failed', message: '上次安装未完成，请重试' }
    return {
      ready: installed?.revision === PUBLISHER_REVISION && existsSync(python) && (!installed.browser || existsSync(installed.browser)),
      revision: PUBLISHER_REVISION,
      installation,
      chromeFill: cdp.status(),
    }
  }
  function run(command, args, onEvent, timeout, key) {
    return new Promise((resolve, reject) => {
      let result, failure = '', closed = false, pending = '', stderr = ''
      const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', TZ: 'Asia/Shanghai' } })
      if (key) children.set(key, child)
      const timer = setTimeout(() => { child.kill(); reject(Error('发布进程超时，请核对平台原记录后再操作')) }, timeout)
      const consume = chunk => {
        pending += chunk.toString()
        const lines = pending.split('\n'); pending = lines.pop().slice(-16000)
        for (const line of lines) {
          if (!line.startsWith('WB_EVENT ')) continue
          try { const event = JSON.parse(line.slice(9)); if (event.type === 'result') result = event; if(event.type==='stage'&&event.status==='failed')failure=event.message; onEvent(event) } catch {}
        }
      }
      child.stdout.on('data', consume)
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8000) })
      child.once('error', error => { if(key)children.delete(key); clearTimeout(timer); closed = true; reject(error) })
      child.once('close', code => {
        if(key)children.delete(key)
        clearTimeout(timer)
        if (closed) return
        if (result) resolve(result)
        else if (code === 0) resolve({ status: 'complete' })
        else {
          // 引擎异常退出时保留最后一段 stderr，方便排查（只保留最近一次）
          if (stderr.trim()) writeLog(`${new Date().toISOString()} ${key || 'run'} exit=${code}\n${stderr}`)
          reject(Error(failure || (key==='install'?'发布引擎安装失败，请检查 Python 版本与网络连接':'发布引擎未正常完成，请检查引擎依赖与浏览器；已提交的作品请先在平台核对') + (stderr.trim() ? '（日志：publisher/logs/last-error.log）' : '')))
        }
      })
    })
  }
  return {
    status,
    stop(id) {
      const child = children.get(id)
      if (child) { child.kill(); return true }
      if (cdpJobs.has(id)) { cdp.stop(id); return true }
      return false
    },
    close() {
      for (const child of children.values()) child.kill()
      cdp.close()
    },
    async install(onEvent) {
      await mkdir(directory, { recursive: true })
      const candidates = [...new Set([process.env.WORKBENCH_PUBLISHER_PYTHON, 'python3.12', 'python3.11', 'python3.10', ...(process.platform === 'darwin' ? ['/opt/homebrew/bin/python3.12', '/usr/local/bin/python3.12', '/Library/Frameworks/Python.framework/Versions/3.10/bin/python3'] : []), process.platform === 'win32' ? 'python' : 'python3'].filter(Boolean))]
      let last = Error('未找到 Python 3.10–3.12，请安装后重试，或设置 WORKBENCH_PUBLISHER_PYTHON')
      for (const executable of candidates) {
        const compatible = await new Promise(resolve => execFile(executable, ['-c', 'import sys; print("ok" if (3,10)<=sys.version_info[:2]<(3,13) else "unsupported")'], { timeout: 5000, windowsHide: true }, (error, stdout) => resolve(!error && stdout.trim() === 'ok')))
        if (!compatible) continue
        try { return await run(executable, [join(scripts, 'setup_publisher.py'), engine], onEvent, 20 * 60_000, 'install') }
        catch (error) { last = error; if (error.code !== 'ENOENT') throw error }
      }
      throw last
    },
    async execute(job, onEvent) {
      if (job.mode === 'fill' || job.driver === 'chrome') {
        cdpJobs.add(job.id)
        try { return await cdp.execute(job, onEvent) }
        finally { cdpJobs.delete(job.id) }
      }
      if (!(await status()).ready) throw Error('请先在账号管理中安装发布引擎')
      const work = join(directory, 'runs', job.id)
      await mkdir(work, { recursive: true, mode: 0o700 })
      const request = join(work, 'request.json')
      await writeFile(request, JSON.stringify({ ...job, engine, directory, work }), { mode: 0o600 })
      try {
        const result = await run(python, [join(scripts, 'publisher_bridge.py'), request], onEvent, 45 * 60_000, job.id)
        await rm(work, { recursive: true, force: true })
        return result
      } finally {
        // 请求文件含账号信息，无论成败都不保留；失败时只留下 last-page.png 供排查
        await rm(request, { force: true })
      }
    },
  }
}
