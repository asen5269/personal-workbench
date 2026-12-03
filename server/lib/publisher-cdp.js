// 基于本机正式版 Chrome + CDP（Chrome DevTools Protocol）的安全填表驱动。
// 仅负责打开真实浏览器、上传本地素材并填写表单，最后的「发布 / 发表」按钮由创作者人工确认后点击，
// 不注入 webdriver，不保存平台密码，无需 Python 或 Playwright 依赖。
//
// CDP 驱动与抖音/微信视频号填表适配思路参考：
// - CzzzzzzJ/mdldm-maitian-publisher (Apache-2.0)
// - CzzzzzzJ/mdldm-maitian (MIT)

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'

export const SAFE_FILL_PLATFORMS = ['douyin', 'tencent']

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export function findChromeExecutable() {
  const envBin = process.env.WORKBENCH_PUBLISHER_CHROME
  if (envBin && existsSync(envBin)) return envBin

  const candidates = process.platform === 'darwin'
    ? [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
      ]
    : process.platform === 'win32'
      ? [
          process.env.ProgramFiles,
          process.env['ProgramFiles(x86)'],
          process.env.LOCALAPPDATA,
          'C:\\Program Files',
        ]
          .filter(Boolean)
          .flatMap(dir => [
            join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(dir, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          ])
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']

  return candidates.find(p => existsSync(p)) || ''
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function fetchVersion(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
    signal: AbortSignal.timeout(2000),
    redirect: 'error',
  })
  if (!res.ok) throw new Error('Chrome 调试端口不可用')
  return res.json()
}

// 维护每个账号对应的 Chrome CDP 连接（独立持久化 user-data-dir，避免串号）
class ChromeSession {
  constructor(browserPath, profileDir) {
    this.browserPath = browserPath
    this.profileDir = profileDir
    this.port = null
    this.ws = null
    this.seq = 0
    this.waiting = new Map()
    this.tabs = new Map() // targetId -> sessionId
  }

  async ensureConnected() {
    if (this.ws && this.ws.readyState === 1) return
    if (!this.browserPath || !existsSync(this.browserPath)) {
      throw new Error('未检测到本机 Chrome 或 Edge 浏览器，请安装 Chrome 或设置 WORKBENCH_PUBLISHER_CHROME')
    }

    let version
    if (this.port) {
      version = await fetchVersion(this.port).catch(() => null)
    }
    if (!version) {
      this.port = await getFreePort()
      mkdirSync(this.profileDir, { recursive: true, mode: 0o700 })
      const args = [
        `--user-data-dir=${this.profileDir}`,
        `--remote-debugging-port=${this.port}`,
        '--remote-debugging-address=127.0.0.1',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--disable-background-timer-throttling',
        '--window-size=1440,960',
      ]
      let launchError = null
      const proc = spawn(this.browserPath, args, { detached: true, stdio: 'ignore' })
      proc.once('error', err => { launchError = err })
      proc.unref()

      for (let i = 0; i < 30; i++) {
        await sleep(400)
        if (launchError) throw new Error('启动 Chrome 失败：' + launchError.message)
        version = await fetchVersion(this.port).catch(() => null)
        if (version) break
      }
      if (!version) throw new Error('Chrome 启动超时，请确认本机浏览器可正常运行')
    }

    const endpoint = new URL(version.webSocketDebuggerUrl)
    if (
      endpoint.protocol !== 'ws:'
      || !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)
      || Number(endpoint.port) !== this.port
      || !endpoint.pathname.startsWith('/devtools/browser/')
    ) {
      throw new Error('Chrome 返回了无效的本地调试地址')
    }

    const sock = new WebSocket(endpoint)
    await new Promise((resolve, reject) => {
      sock.onopen = resolve
      sock.onerror = () => reject(new Error('无法连接到 Chrome 调试端口'))
    })
    this.ws = sock
    sock.onmessage = event => {
      const msg = JSON.parse(event.data)
      if (msg.id && this.waiting.has(msg.id)) {
        const w = this.waiting.get(msg.id)
        this.waiting.delete(msg.id)
        clearTimeout(w.timer)
        if (msg.error) w.reject(new Error(msg.error.message))
        else w.resolve(msg.result)
        return
      }
      // 自动确认“离开此网站？”等原生弹窗，防止流程卡死
      if (msg.method === 'Page.javascriptDialogOpening' && msg.sessionId) {
        this.raw('Page.handleJavaScriptDialog', { accept: true }, msg.sessionId).catch(() => {})
      }
      if (msg.method === 'Target.targetDestroyed' && msg.params?.targetId) {
        this.tabs.delete(msg.params.targetId)
      }
    }
    sock.onclose = () => {
      this.ws = null
      for (const w of this.waiting.values()) {
        clearTimeout(w.timer)
        w.reject(new Error('Chrome 调试连接已断开'))
      }
      this.waiting.clear()
      this.tabs.clear()
    }
    await this.raw('Target.setDiscoverTargets', { discover: true })
  }

  raw(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) return reject(new Error('Chrome 未连接'))
      const id = ++this.seq
      const timer = setTimeout(() => {
        if (this.waiting.has(id)) {
          this.waiting.delete(id)
          reject(new Error(`CDP 命令 ${method} 超时`))
        }
      }, 60_000)
      timer.unref()
      this.waiting.set(id, { resolve, reject, timer })
      try {
        this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
      } catch (err) {
        this.waiting.delete(id)
        clearTimeout(timer)
        reject(err)
      }
    })
  }

  async openTab(url, { background = false } = {}) {
    await this.ensureConnected()
    const { targetId } = await this.raw('Target.createTarget', { url })
    const { sessionId } = await this.raw('Target.attachToTarget', { targetId, flatten: true })
    this.tabs.set(targetId, sessionId)
    await this.raw('Page.enable', {}, sessionId).catch(() => {})
    await this.raw('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId).catch(() => {})
    if (!background) await this.raw('Target.activateTarget', { targetId }).catch(() => {})
    return new CdpTab(this, targetId, sessionId)
  }

  disconnect() {
    if (this.ws) {
      try { this.ws.close() } catch {}
      this.ws = null
    }
  }
}

class CdpTab {
  constructor(session, targetId, sessionId) {
    this.session = session
    this.targetId = targetId
    this.sessionId = sessionId
  }

  send(method, params = {}) {
    return this.session.raw(method, params, this.sessionId)
  }

  async activate() {
    await this.session.raw('Target.activateTarget', { targetId: this.targetId }).catch(() => {})
  }

  async close() {
    await this.session.raw('Target.closeTarget', { targetId: this.targetId }).catch(() => {})
  }

  async url() {
    const info = await this.session.raw('Target.getTargetInfo', { targetId: this.targetId }).catch(() => null)
    return info?.targetInfo?.url || ''
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    })
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || '页面脚本执行失败')
    }
    return res.result?.value
  }

  async waitFor(expression, timeoutMs = 20_000, intervalMs = 500, shouldStop = () => false) {
    const end = Date.now() + timeoutMs
    while (Date.now() < end) {
      if (shouldStop()) throw new Error('任务已手动停止')
      try {
        const value = await this.evaluate(expression)
        if (value) return value
      } catch {}
      await sleep(intervalMs)
    }
    return null
  }

  async setFiles(expr, files) {
    const res = await this.send('Runtime.evaluate', { expression: expr })
    if (!res.result?.objectId) throw new Error('找不到文件上传输入框')
    await this.send('DOM.setFileInputFiles', { objectId: res.result.objectId, files })
  }

  insertText(text) {
    return this.send('Input.insertText', { text })
  }

  async pressKey(key = 'Enter') {
    const codes = { Enter: 13, Escape: 27 }
    const base = { key, code: key, windowsVirtualKeyCode: codes[key], nativeVirtualKeyCode: codes[key] }
    const text = key === 'Enter' ? { text: '\r' } : {}
    await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, ...text })
    if (key === 'Enter') await this.send('Input.dispatchKeyEvent', { type: 'char', ...base, text: '\r' })
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
  }

  async typeLines(text) {
    const lines = String(text || '').split('\n')
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) await this.insertText(lines[i])
      if (i < lines.length - 1) await this.pressKey('Enter')
      await sleep(50)
    }
  }

  async rectOf(expr) {
    return this.evaluate(`(()=>{const e=${expr}; if(!e) return null; e.scrollIntoView({block:'center'}); const r=e.getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+r.height/2}})()`)
  }

  async click(expr) {
    const rect = await this.rectOf(expr)
    if (!rect) return false
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y, button: 'none' })
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
    return true
  }

  focusEnd(expr) {
    return this.evaluate(`(()=>{const e=${expr}; if(!e) return false; e.focus(); const s=getSelection(); s.selectAllChildren(e); s.collapseToEnd(); return true})()`)
  }

  fire(expr) {
    return this.evaluate(`(()=>{const e=${expr}; if(!e) return false; for(const t of ['pointerdown','mousedown','pointerup','mouseup','click']) e.dispatchEvent(new MouseEvent(t,{bubbles:true,cancelable:true,view:window})); return true})()`)
  }
}

const byText = (text, root = 'document.body') =>
  `(()=>{const w=document.createTreeWalker(${root},NodeFilter.SHOW_TEXT);let n;const h=[];while((n=w.nextNode())) if(n.nodeValue.trim()===${JSON.stringify(text)}) h.push(n.parentElement); return h.filter(e=>e.getClientRects().length).at(-1)||null})()`

const firstByText = (text, root = 'document.body') => byText(text, root).replace('.at(-1)', '[0]')

const LOGIN_URL = /login|passport|signin/i

async function isLoggedOut(tab) {
  const url = await tab.url()
  if (LOGIN_URL.test(url)) return true
  // 抖音掉登录时不跳转 URL，原地弹出扫码框
  return tab.evaluate(`/扫码登录/.test(document.body?.innerText || '') && /验证码登录|密码登录/.test(document.body?.innerText || '')`).catch(() => false)
}

async function pickDouyinTopics(tab, topics) {
  const itemsExpr = `[...document.querySelectorAll('[class*=mention-suggest] [class*=tag-hash]')]`
  const picked = []
  for (const topic of topics.slice(0, 5)) {
    await tab.insertText('#' + topic)
    let hit = 'none'
    const findExpr = `${itemsExpr}.filter(e=>e.getClientRects().length).find(e=>e.innerText.split('\\n')[0].trim()==='#'+${JSON.stringify(topic)})`
    for (let i = 0; i < 8 && hit !== 'picked'; i++) {
      await sleep(500)
      hit = await tab.evaluate(`(()=>{const it=${itemsExpr}.filter(e=>e.getClientRects().length); const h=it.find(e=>e.innerText.split('\\n')[0].trim()==='#'+${JSON.stringify(topic)}); return h?'found':(it.length?'nomatch':'none')})()`).catch(() => 'none')
      if (hit === 'found') hit = (await tab.click(findExpr)) ? 'picked' : 'none'
    }
    if (hit === 'picked') picked.push(topic)
    else await tab.insertText(' ')
    await sleep(400)
  }
  return picked
}

const douyinAdapter = {
  name: '抖音',
  url: 'https://creator.douyin.com/creator-micro/content/upload',
  ready: `!!document.querySelector('input[type=file]')`,
  uploadDone: `!document.body.innerText.includes('上传过程中')`,

  async fill(tab, job, files, onStage, shouldStop) {
    const TITLE = `document.querySelector('input[placeholder="填写作品标题，为作品获得更多流量"]')`
    const EDITOR = `document.querySelector('.editor-kit-container[contenteditable=true]')`
    const COVER_INPUT = `[...document.querySelectorAll('input.semi-upload-hidden-input')].find(i=>{let p=i;for(let k=0;k<4;k++)p=p?.parentElement;return p?.innerText?.includes('上传封面')})`

    const video = files.find(f => f.type === 'video')
    const coverH = (job.covers?.['4:3'] || job.covers?.['16:9']) ? files.find(f => f.id === (job.covers['4:3'] || job.covers['16:9'])) : null
    const coverV = job.covers?.['3:4'] ? files.find(f => f.id === job.covers['3:4']) : null
    const fallbackCover = !coverH && !coverV && job.cover ? files.find(f => f.id === job.cover) : null
    if (!video) throw new Error('缺少视频文件')

    onStage('running', '正在上传视频到抖音创作后台')
    await tab.setFiles(`document.querySelector('input[type=file]')`, [video.path])
    if (!await tab.waitFor(`!!${TITLE}`, 30_000, 500, shouldStop)) {
      throw new Error('视频选择后未出现抖音作品表单，请检查页面状态')
    }
    await sleep(1200)

    onStage('running', '正在填写抖音标题、简介与话题')
    const title = String(job.title || '').slice(0, 30)
    await tab.evaluate(`${TITLE}.focus()`)
    await tab.insertText(title)
    await sleep(300)

    if (job.description || (job.tags && job.tags.length)) {
      await tab.focusEnd(EDITOR)
      if (job.description) await tab.typeLines(job.description)
      if (job.tags?.length) {
        if (job.description) await tab.pressKey('Enter')
        await pickDouyinTopics(tab, job.tags)
      }
    }

    const hCover = coverH || fallbackCover
    const vCover = coverV
    if (hCover || vCover) {
      onStage('running', '正在上传抖音封面')
      if (await tab.click(firstByText('选择封面'))) {
        if (await tab.waitFor(`!!${COVER_INPUT}`, 15_000, 500, shouldStop)) {
          await sleep(1200)
          if (hCover) {
            await tab.setFiles(COVER_INPUT, [hCover.path])
            await sleep(2800)
          }
          if (vCover) {
            await tab.click(firstByText('设置竖封面'))
            await sleep(1800)
            await tab.setFiles(COVER_INPUT, [vCover.path])
            await sleep(2800)
          }
          await tab.click(byText('完成'))
          await sleep(1500)
        }
      }
    }

    onStage('running', '表单已填完，正在等待视频上传完成')
    const uploaded = await tab.waitFor(this.uploadDone, 60 * 60_000, 3000, shouldStop)
    if (!uploaded) throw new Error('等待抖音视频上传超时，请直接去浏览器查看进度')
    await tab.activate()
    return {
      status: 'filled',
      message: '抖音表单已填好且视频上传完成，请前往 Chrome 核对内容并亲手点击「发布」',
    }
  },
}

const tencentAdapter = {
  name: '微信视频号',
  url: 'https://channels.weixin.qq.com/platform/post/create',
  ready: `!!(document.querySelector('wujie-app')?.shadowRoot?.querySelector('input[type=file][accept^=video]'))`,
  uploadDone: `!(document.querySelector('wujie-app')?.shadowRoot?.textContent || '').includes('取消上传')`,

  async fill(tab, job, files, onStage, shouldStop) {
    const R = `document.querySelector('wujie-app')?.shadowRoot`
    const SHORT = `${R}?.querySelector('input[placeholder="填写短标题有机会获得更多流量"]')`
    const EDITOR = `${R}?.querySelector('.input-editor')`
    const IMG = `[...(${R}?.querySelectorAll('input[type=file]') || [])].find(i=>/image/.test(i.accept))`

    const video = files.find(f => f.type === 'video')
    const coverV = job.covers?.['3:4'] ? files.find(f => f.id === job.covers['3:4']) : (job.cover ? files.find(f => f.id === job.cover) : null)
    const coverH = (job.covers?.['4:3'] || job.covers?.['16:9']) ? files.find(f => f.id === (job.covers['4:3'] || job.covers['16:9'])) : null
    if (!video) throw new Error('缺少视频文件')

    onStage('running', '正在上传视频到微信视频号助手')
    await tab.setFiles(`${R}.querySelector('input[type=file][accept^=video]')`, [video.path])
    if (!await tab.waitFor(`!!(${SHORT}) && !!(${EDITOR})`, 30_000, 500, shouldStop)) {
      throw new Error('视频选择后未出现视频号表单，请检查页面状态')
    }
    await sleep(1200)

    onStage('running', '正在填写视频号短标题、描述与话题')
    // 视频号短标题限制 6–16 字，超出自动截断以免被页面拒绝
    const shortTitle = [...String(job.title || '').trim()].slice(0, 16).join('')
    if (shortTitle) {
      await tab.evaluate(`(${SHORT}).focus()`)
      await tab.insertText(shortTitle)
      await sleep(300)
    }

    const body = job.description || job.title || ''
    if (body || (job.tags && job.tags.length)) {
      await tab.focusEnd(EDITOR)
      if (body) await tab.typeLines(body)
      if (job.tags?.length) {
        if (body) await tab.pressKey('Enter')
        for (const tag of job.tags) {
          await tab.insertText('#' + tag + ' ')
          await sleep(350)
        }
      }
    }

    onStage('running', '表单已填完，正在等待视频号视频上传完成')
    const uploaded = await tab.waitFor(this.uploadDone, 60 * 60_000, 3000, shouldStop)
    if (!uploaded) throw new Error('等待视频号视频上传超时，请直接去浏览器查看进度')

    if (coverV || coverH) {
      onStage('running', '视频上传完成，正在补充视频号封面')
      await sleep(1000)
      const applySlot = async (wrap, file) => {
        if (!await tab.click(`${R}.querySelector('${wrap} .edit-btn')`)) return
        await sleep(1200)
        await tab.click(byText('直接编辑', R))
        if (await tab.waitFor(`!!(${IMG})`, 15_000, 500, shouldStop)) {
          await sleep(600)
          await tab.setFiles(IMG, [file.path])
          await sleep(3000)
          await tab.click(byText('确认', R))
          await sleep(1500)
        }
      }
      if (coverV) await applySlot('.vertical-cover-wrap', coverV)
      if (coverH) await applySlot('.horizon-cover-wrap', coverH)
    }

    await tab.activate()
    return {
      status: 'filled',
      message: '视频号表单已填好且视频上传完成，请前往 Chrome 核对内容并亲手点击「发表」',
    }
  },
}

export function parseMetricNumber(raw) {
  if (raw == null) return null
  const text = String(raw).replace(/,/g, '').trim()
  const match = text.match(/^([\d.]+)\s*(万|亿|K|M|w)?/i)
  if (!match) return null
  const mult = { '万': 1e4, w: 1e4, '亿': 1e8, k: 1e3, m: 1e6 }[(match[2] || '').toLowerCase()] || 1
  return Math.round(parseFloat(match[1]) * mult)
}

async function collectDouyinMetrics(session, onStage, shouldStop) {
  onStage('running', '正在后台采集抖音账号粉丝数')
  let followers = null
  const homeTab = await session.openTab('https://creator.douyin.com/creator-micro/home', { background: true })
  try {
    await sleep(3500)
    if (shouldStop()) throw new Error('任务已手动停止')
    if (await isLoggedOut(homeTab)) {
      onStage('waiting_user', '抖音尚未登录，请在弹出的 Chrome 窗口中扫码登录，完成后自动继续同步')
      await homeTab.activate()
      const logged = await homeTab.waitFor(`!/login|passport|signin/i.test(location.href) && !(/扫码登录/.test(document.body?.innerText || '') && /验证码登录|密码登录/.test(document.body?.innerText || ''))`, 180_000, 1000, shouldStop)
      if (!logged) return { status: 'expired', message: '等待抖音扫码登录超时，请重试' }
      await sleep(2500)
    }
    const count = await homeTab.evaluate(`fetch('/web/api/media/user/info/',{credentials:'include'}).then(r=>r.json()).then(x=>x?.user?.follower_count ?? null)`).catch(() => null)
    if (typeof count === 'number' && Number.isFinite(count)) followers = count
  } finally {
    await homeTab.close()
  }

  onStage('running', '正在后台采集抖音近期作品播放与互动数据')
  const items = []
  const seen = new Set()
  const manageTab = await session.openTab('https://creator.douyin.com/creator-micro/content/manage', { background: true })
  try {
    const NEXT_SEL = '[aria-label="下一页"],[title="下一页"],[aria-label="Next Page"],[title="Next Page"],[class*="page-next"]'
    const readExpr = `(() => {
      const cards = [...document.querySelectorAll('[class*=video-card-info]')];
      const text = document.body?.innerText || '';
      if (!cards.length) {
        if (/扫码登录|登录后查看|请先登录/.test(text)) return { error: 'EXPIRED' };
        if (/暂无作品|暂无视频|还没有作品/.test(text)) return { videos: [], sig: 'empty', finished: true };
        return null;
      }
      const videos = [], ids = [];
      for (const card of cards) {
        const key = Object.keys(card).find(k => k.startsWith('__reactFiber'));
        let fiber = card[key], v = null;
        for (let i = 0; i < 25 && fiber; i++, fiber = fiber.return) {
          if (!fiber.memoizedProps) continue;
          v = Object.values(fiber.memoizedProps).find(x => x && typeof x === 'object' && x.aweme_id && x.desc !== undefined);
          if (v) break;
        }
        if (!v || !/^\\d+$/.test(String(v.aweme_id))) continue;
        const id = String(v.aweme_id);
        ids.push(id);
        const st = v.statistics || {};
        const pub = Number(v.publish_time || v.create_time);
        videos.push({
          id,
          title: String(v.item_title || v.desc || id).slice(0, 200),
          url: 'https://www.douyin.com/video/' + id,
          publishedAt: Number.isFinite(pub) && pub > 0 ? new Date(pub * 1000).toISOString() : '',
          views: Number(st.play_count ?? 0) || 0,
          likes: Number(st.digg_count ?? 0) || 0,
          comments: Number(st.comment_count ?? 0) || 0,
          favorites: Number(st.collect_count ?? 0) || 0,
          shares: Number(st.share_count ?? 0) || 0,
          extra: {},
        });
      }
      const next = document.querySelector(${JSON.stringify(NEXT_SEL)});
      const disabled = !next || next.disabled || next.getAttribute('aria-disabled') === 'true' || /disabled/.test(String(next.className) + ' ' + String(next.parentElement?.className || ''));
      return { videos, sig: ids.join(','), finished: disabled };
    })()`

    let prevSig = ''
    for (let page = 0; page < 5; page++) {
      if (shouldStop()) throw new Error('任务已手动停止')
      let data = null
      for (let i = 0; i < 20; i++) {
        data = await manageTab.evaluate(readExpr).catch(() => null)
        if (data?.error === 'EXPIRED') return { status: 'expired', message: '抖音登录已过期，请先扫码登录' }
        if (data && data.sig && data.sig !== prevSig) break
        await sleep(1000)
      }
      if (!data || data.sig === prevSig) break
      for (const v of data.videos || []) {
        if (!seen.has(v.id)) {
          seen.add(v.id)
          items.push(v)
        }
      }
      if (data.finished) break
      prevSig = data.sig
      await manageTab.click(`document.querySelector(${JSON.stringify(NEXT_SEL)})`)
      await sleep(1800)
    }
  } finally {
    await manageTab.close()
  }

  return {
    status: 'ready',
    message: `已同步抖音数据：${followers != null ? `${followers} 粉丝，` : ''}${items.length} 条作品`,
    metrics: { followers, history: [], items },
  }
}

async function collectTencentMetrics(session, onStage, shouldStop) {
  onStage('running', '正在后台采集微信视频号粉丝与近期趋势')
  const SHADOW_TEXT = `(()=>{const R=document.querySelector('wujie-app')?.shadowRoot;if(!R)return '';const w=document.createTreeWalker(R,NodeFilter.SHOW_TEXT);let s=[],x;while(x=w.nextNode()){const p=x.parentElement;if(p&&/STYLE|SCRIPT/.test(p.tagName))continue;const v=x.textContent.trim().replace(/\\s+/g,' ');if(v)s.push(v)}return s.join(' | ')})()`
  let followers = null
  let history = []

  const fanTab = await session.openTab('https://channels.weixin.qq.com/platform/statistic/follower', { background: true })
  try {
    await sleep(5000)
    if (shouldStop()) throw new Error('任务已手动停止')
    if (await isLoggedOut(fanTab)) {
      onStage('waiting_user', '微信视频号尚未登录，请在弹出的 Chrome 窗口中扫码登录，完成后自动继续同步')
      await fanTab.activate()
      const logged = await fanTab.waitFor(`!/login/i.test(location.href) && !!document.querySelector('wujie-app')?.shadowRoot`, 180_000, 1000, shouldStop)
      if (!logged) return { status: 'expired', message: '等待微信视频号扫码登录超时，请重试' }
      await sleep(3000)
    }
    let text = ''
    for (let i = 0; i < 8; i++) {
      text = await fanTab.evaluate(SHADOW_TEXT).catch(() => '')
      if (/关注者总数 \| \d/.test(text)) break
      await sleep(2000)
    }
    followers = parseMetricNumber((text.match(/关注者总数 \| ([\d,.万]+)/) || [])[1])
    history = [...text.matchAll(/(\d{4})\/(\d{1,2})\/(\d{1,2}) \| (-?[\d,]+) \| ([\d,]+) \| ([\d,]+) \| ([\d,]+)/g)].map(m => ({
      day: `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`,
      followers: parseMetricNumber(m[7]),
      gain: parseMetricNumber(m[5]),
      loss: parseMetricNumber(m[6]),
    })).filter(h => h.followers != null)
  } finally {
    await fanTab.close()
  }

  onStage('running', '正在后台采集微信视频号作品播放与互动数据')
  const items = []
  const listTab = await session.openTab('https://channels.weixin.qq.com/platform/post/list', { background: true })
  try {
    await sleep(6000)
    if (shouldStop()) throw new Error('任务已手动停止')
    const rawList = await listTab.evaluate(`(()=>{
      const R = document.querySelector('wujie-app')?.shadowRoot;
      if (!R) return [];
      const out = [];
      for (const c of R.querySelectorAll('.post-feed-item')) {
        const text = (c.innerText || '').trim();
        const lines = text.split('\\n').map(l => l.trim()).filter(Boolean);
        const title = (lines[0] || '').slice(0, 180);
        if (!title) continue;
        const mTime = text.match(/(\\d{4}年\\d{2}月\\d{2}日\\s*\\d{2}:\\d{2})/);
        const stats = {};
        for (const d of c.querySelectorAll('.data-item')) {
          const h = d.innerHTML || '';
          const k = /eyes/.test(h) ? 'views' : /outlined-like/.test(h) ? 'likes' : /comment/.test(h) ? 'comments' : /icon-share/.test(h) ? 'shares' : /thumb/.test(h) ? 'recommend' : '';
          if (k) stats[k] = (d.innerText || '').trim();
        }
        out.push({ title, timeText: mTime ? mTime[1] : '', stats });
      }
      return out;
    })()`).catch(() => [])

    for (let i = 0; i < (rawList || []).length; i++) {
      const r = rawList[i]
      const pubMatch = r.timeText.match(/(\d{4})年(\d{2})月(\d{2})日\s*(\d{2}):(\d{2})/)
      const publishedAt = pubMatch ? `${pubMatch[1]}-${pubMatch[2]}-${pubMatch[3]}T${pubMatch[4]}:${pubMatch[5]}:00+08:00` : ''
      const key = `${publishedAt || 'idx-' + i}::${r.title.slice(0, 40)}`
      items.push({
        id: key,
        title: r.title,
        url: '',
        publishedAt,
        views: parseMetricNumber(r.stats?.views) ?? 0,
        likes: parseMetricNumber(r.stats?.likes) ?? 0,
        comments: parseMetricNumber(r.stats?.comments) ?? 0,
        favorites: 0,
        shares: parseMetricNumber(r.stats?.shares) ?? 0,
        extra: r.stats?.recommend != null ? { 推荐: parseMetricNumber(r.stats.recommend) ?? 0 } : {},
      })
    }
  } finally {
    await listTab.close()
  }

  return {
    status: 'ready',
    message: `已同步视频号数据：${followers != null ? `${followers} 粉丝，` : ''}${items.length} 条作品`,
    metrics: { followers, history, items },
  }
}

export const cdpAdapters = {
  douyin: douyinAdapter,
  tencent: tencentAdapter,
}

export function createChromeFillRuntime(directory) {
  const sessions = new Map()
  const stopped = new Set()

  function getSession(accountId) {
    let session = sessions.get(accountId)
    if (!session) {
      session = new ChromeSession(findChromeExecutable(), join(directory, 'cdp-profiles', accountId))
      sessions.set(accountId, session)
    }
    return session
  }

  return {
    status() {
      const browser = findChromeExecutable()
      return {
        ready: Boolean(browser),
        browser,
        platforms: SAFE_FILL_PLATFORMS,
      }
    },

    stop(jobId) {
      stopped.add(jobId)
      return true
    },

    close() {
      for (const session of sessions.values()) session.disconnect()
      sessions.clear()
    },

    async execute(job, onEvent) {
      const adapter = cdpAdapters[job.account?.platform]
      if (!adapter) throw new Error('当前平台暂不支持 Chrome 安全填表与数据同步，目前支持抖音与微信视频号')
      const onStage = (status, message) => onEvent({ type: 'stage', status, message })
      const shouldStop = () => stopped.has(job.id)
      stopped.delete(job.id)

      const session = getSession(job.account.id)

      if (job.action === 'sync') {
        try {
          return job.account.platform === 'douyin'
            ? await collectDouyinMetrics(session, onStage, shouldStop)
            : await collectTencentMetrics(session, onStage, shouldStop)
        } finally {
          stopped.delete(job.id)
        }
      }

      const tab = await session.openTab(adapter.url)

      try {
        if (job.action === 'check') {
          onStage('running', `正在 Chrome 中检查${adapter.name}登录状态`)
          const end = Date.now() + 30_000
          while (Date.now() < end) {
            if (shouldStop()) throw new Error('任务已手动停止')
            if (await isLoggedOut(tab)) {
              await tab.close()
              return { status: 'expired', message: `${adapter.name}未登录或登录已过期，请点击扫码登录` }
            }
            if (await tab.evaluate(adapter.ready).catch(() => false)) {
              await tab.close()
              return { status: 'ready', message: `${adapter.name} Chrome 登录状态有效` }
            }
            await sleep(1000)
          }
          await tab.close()
          return { status: 'expired', message: `${adapter.name}上传页 30 秒内未就绪，请重新登录` }
        }

        if (job.action === 'login') {
          onStage('waiting_user', `请在弹出的 Chrome 窗口中扫码登录${adapter.name}`)
          await tab.activate()
          const ready = await tab.waitFor(adapter.ready, 180_000, 1000, shouldStop)
          if (!ready) return { status: 'expired', message: `等待${adapter.name}扫码登录超时，请重试` }
          return { status: 'ready', message: `${adapter.name}已在 Chrome 完成登录` }
        }

        // action === 'publish' && mode === 'fill'
        onStage('running', `正在 Chrome 中打开${adapter.name}上传页并检查登录`)
        let ready = false
        const checkDeadline = Date.now() + 25_000
        while (Date.now() < checkDeadline) {
          if (shouldStop()) throw new Error('任务已手动停止')
          if (await tab.evaluate(adapter.ready).catch(() => false)) {
            ready = true
            break
          }
          if (await isLoggedOut(tab)) {
            onStage('waiting_user', `${adapter.name}尚未登录，请在 Chrome 窗口中扫码登录，完成后自动继续填表`)
            await tab.activate()
            ready = Boolean(await tab.waitFor(adapter.ready, 180_000, 1000, shouldStop))
            break
          }
          await sleep(1000)
        }
        if (!ready) throw new Error(`${adapter.name}上传页未就绪或登录超时，请先在 Chrome 中完成登录`)

        return await adapter.fill(tab, job, job.files || [], onStage, shouldStop)
      } finally {
        stopped.delete(job.id)
      }
    },
  }
}
