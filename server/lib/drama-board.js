// 纯 Node.js 离线分镜看板编译器（单文件 HTML，CSS/JS 全内嵌，零外部依赖）
import { parseFeedShots } from './drama-qc.js'
import { findVideoModel } from './drama-presets.js'

const escapeHtml = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

function safeJsonEmbed(payload) {
  return JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function formatBuiltAt(ts = Date.now()) {
  const d = new Date(ts)
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function parseBoardMarkdown(masterMd, assetsMd = '') {
  const src = String(masterMd || '')
  const lines = src.split(/\r?\n/)
  const titleLine = lines.find(l => l.startsWith('# '))
  const title = titleLine ? titleLine.slice(2).trim() : '分镜看板'

  const ratioMatch = src.match(/【画幅】[：:]\s*(16:9|9:16|21:9)/)
  const modelMatch = src.match(/【模型版本】[：:]\s*(2\.5|2\.0|muse)/i)
  const aspect = ratioMatch ? ratioMatch[1] : '未锁定'
  const model = modelMatch ? modelMatch[1].toLowerCase() : '未锁定'

  // 提取围栏投喂段
  const segments = []
  const segHdrRe = /^#{2,4}\s*((?:第\s*\d+\s*段|段\s*\d+|【投喂单元)[^\n]*)/gm
  const matches = [...src.matchAll(segHdrRe)]
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]
    const name = m[1].trim()
    const start = m.index + m[0].length
    const end = i + 1 < matches.length ? matches[i + 1].index : src.length
    const chunk = src.slice(start, end)
    const fence = chunk.match(/```(?:text|prompt)?\s*\n([\s\S]*?)```/)
    const raw = fence ? fence[1].trim() : ''
    const shots = parseFeedShots(raw).map(sh => ({
      no: sh.no,
      start: sh.start,
      end: sh.end,
      text: sh.line.replace(/^(?:\d{1,2}:\d{2}(?:\.\d+)?\s*[-~～→]\s*\d{1,2}:\d{2}(?:\.\d+)?|\d+(?:\.\d+)?\s*[-~～→]\s*\d+(?:\.\d+)?(?:s|秒))\s*(?:[\[【]?\s*镜头\s*\d+\s*[\]】]?)?\s*[,，]?\s*/i, '').trim(),
    }))
    const fields = {}
    for (const ln of raw.split(/\r?\n/)) {
      const fm = ln.match(/^【([^】]{2,8})】\s*[:：]?\s*(.+)$/)
      if (fm && fm[1] !== '时间轴分镜' && fm[1] !== '核心人物') {
        fields[fm[1]] = fm[2].trim().slice(0, 100)
      }
    }
    segments.push({ no: i + 1, name, raw, shots, fields, off: 0 })
  }

  let off = 0
  for (const seg of segments) {
    seg.off = off
    if (seg.shots.length) off += Math.max(...seg.shots.map(s => s.end))
  }

  // 解析资产块（用于 ⑤ 资产出图提示词）
  const assetSrc = String(assetsMd || src)
  const aprompts = []
  const apRe = /^#{2,4}\s*\*{0,2}(图\s*\d+\s*[^\n]*)/gm
  const apMatches = [...assetSrc.matchAll(apRe)]
  for (let i = 0; i < apMatches.length; i++) {
    const m = apMatches[i]
    const head = m[1].replace(/\*/g, '').trim()
    const start = m.index + m[0].length
    const end = i + 1 < apMatches.length ? apMatches[i + 1].index : assetSrc.length
    const chunk = assetSrc.slice(start, end)
    const fence = chunk.match(/```(?:text|prompt)?\s*\n([\s\S]*?)```/)
    const raw = fence ? fence[1].trim() : chunk.trim()
    const parts = head.split('·').map(s => s.trim())
    aprompts.push({
      code: parts[0] || head,
      name: parts[1] || '',
      desc: parts[2] || '',
      raw,
    })
  }

  return { title, aspect, model, segments, total: Number(off.toFixed(1)), aprompts }
}

export function buildBoardHtml({ project, episode, assets = [], shots = [], bundle = {} }) {
  const masterMd = bundle['完整交付主档.md'] || episode?.feed_md || ''
  const assetsMd = bundle['资产提示词与接线单.md'] || ''
  const parsed = parseBoardMarkdown(masterMd, assetsMd)
  const lk = project?.locks || {}
  const sb = project?.style_bible || {}
  const model = project?.locks?.videoModel || parsed.model || '2.5'
  const modelName = model === '未锁定' ? '未锁定' : findVideoModel(model).name
  const aspect = project?.aspect_ratio || parsed.aspect || '16:9'

  const p0a = [
    { k: '项目名称', v: project?.title || parsed.title },
    { k: '模型版本', v: modelName },
    { k: '成片画幅', v: aspect },
    { k: '影像基底', v: lk.visualBase || '3D CG动画' },
    { k: '段缝衔接', v: lk.segmentTransition || '换机位硬切' },
    { k: '角色板式', v: lk.charLayout || '16:9四格纯图板' },
    { k: '场景方案', v: lk.sceneScheme || '二合一方案C++' },
    { k: '打戏档位', v: lk.combatTier || 'auto' },
  ]

  const bible = [
    sb.era ? `时代背景：${sb.era}` : '',
    sb.artDirection ? `画风与质感：${sb.artDirection}` : '',
    sb.lighting ? `光影基调：${sb.lighting}` : '',
    sb.palette ? `色彩方案：${sb.palette}` : '',
    sb.cameraRules ? `机位规则：${sb.cameraRules}` : '',
    sb.fixedRules ? `跨镜固定项：${sb.fixedRules}` : '',
  ].filter(Boolean)

  // 若无围栏投喂段但有分镜，从 shots 合成展示段
  const segments = parsed.segments.length
    ? parsed.segments
    : shots.length
      ? [{
          no: 1,
          name: '段1（分镜预览）',
          raw: shots.map((s, idx) => `${s.shot_code} (${s.duration_sec}s) ${s.shot_size} ${s.camera_move}：${s.action_desc || s.start_state}`).join('\n'),
          off: 0,
          fields: {},
          shots: (() => {
            let t = 0
            return shots.map((s, idx) => {
              const d = Math.max(1, Number(s.duration_sec) || 5)
              const item = {
                no: idx + 1,
                start: t,
                end: t + d,
                text: `${s.shot_size || ''} · ${s.camera_move || ''}。${s.action_desc || s.start_state || ''}${s.audio_desc ? ` 台词：${s.audio_desc}` : ''}`.trim(),
              }
              t += d
              return item
            })
          })(),
        }]
      : []

  const total = segments.reduce((sum, seg) => sum + (seg.shots.length ? Math.max(...seg.shots.map(s => s.end)) : 0), 0)
  let runOff = 0
  for (const seg of segments) {
    seg.off = runOff
    if (seg.shots.length) runOff += Math.max(...seg.shots.map(s => s.end))
  }

  const assetRows = assets.map((a, idx) => {
    const no = a.extra?.assetNo || `图${idx + 1}`
    const refs = segments
      .filter(seg => seg.raw.includes(no) || seg.raw.includes(a.name))
      .map(seg => seg.no)
    return {
      code: a.code || no,
      name: a.name || '',
      view: a.kind === 'character' ? (lk.charLayout || '四格') : a.kind === 'scene' ? (lk.sceneScheme || '场景') : '道具设定图',
      img: `@${no}`,
      imageUrl: a.image_url || '',
      extra: [a.lock_phrase, a.extra?.voiceLabel].filter(Boolean),
      refs,
    }
  })

  const aprompts = parsed.aprompts.length
    ? parsed.aprompts
    : assets.map((a, idx) => ({
        code: `@${a.extra?.assetNo || `图${idx + 1}`}`,
        name: a.name || '',
        desc: a.kind === 'character' ? '角色资产' : a.kind === 'scene' ? '场景资产' : '道具资产',
        raw: a.image_prompt || a.appearance || '',
      }))

  const warnings = []
  if (!segments.length) warnings.push({ seg: 0, msg: '本集尚未生成分镜或七段式投喂稿' })
  if (!aprompts.length) warnings.push({ seg: 0, msg: '尚未提取角色/场景资产提示词' })

  const payload = {
    meta: {
      title: `${project?.title || '磨坊工作台'}-EP${String(episode?.ep_no || 1).padStart(3, '0')}`,
      model,
      model_name: modelName,
      aspect,
      seg_count: segments.length,
      shot_count: segments.reduce((n, s) => n + s.shots.length, 0),
      total: Number(total.toFixed(1)),
      built_at: formatBuiltAt(),
    },
    p0a,
    script: episode?.script_md?.trim() ? [{ t: 'p', v: episode.script_md.trim() }] : [],
    bible,
    assets: assetRows,
    aprompts,
    segments,
    previs: episode?.previs_md?.trim() || '',
    continuity: episode?.continuity_md?.trim() || '',
    warnings,
  }

  return BOARD_TEMPLATE
    .replaceAll('@@TITLE@@', escapeHtml(payload.meta.title))
    .replace('@@DATA@@', safeJsonEmbed(payload))
}

const BOARD_TEMPLATE = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>@@TITLE@@ · 分镜看板</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#F7F6F2;color:#1F1E1B;font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.wrap{max-width:1180px;margin:0 auto;padding:20px}
h1{font-size:19px;font-weight:600;margin:0 0 4px}
h2{font-size:15px;font-weight:600;margin:26px 0 10px;padding-bottom:6px;border-bottom:1px solid #E2E0D9}
.sub{color:#6B6963;font-size:12px;font-weight:400}
.bar{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0 4px}
.chip{background:#fff;border:1px solid #E2E0D9;border-radius:8px;padding:6px 10px;font-size:12px;cursor:default}
button.chip{cursor:pointer}
button.chip:hover{background:#F1EFE8}
.chip b{font-weight:600}
.chip.k{color:#0C447C}
.seg-f{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0}
.seg-f button{cursor:pointer;background:#fff;border:1px solid #E2E0D9;border-radius:999px;padding:4px 12px;font-size:12px}
.seg-f button.on{background:#185FA5;border-color:#185FA5;color:#fff}
.f{border:1px solid #E2E0D9;background:#fff;border-radius:8px;padding:8px 10px;margin:6px 0;font-size:12.5px}
.f .code{font-family:ui-monospace,Consolas,monospace;font-weight:600;margin-right:6px;color:#854F0B}
.lane{margin:8px 0}
.lane .nm{font-size:12px;color:#6B6963;margin-bottom:3px}
.lane .track{position:relative;height:32px;background:#fff;border:1px solid #E2E0D9;border-radius:6px}
.blk{position:absolute;top:3px;height:26px;border-radius:4px;background:#E6F1FB;border:1px solid #85B7EB;font-size:11px;color:#0C447C;text-align:center;line-height:24px;overflow:hidden;cursor:default}
.blk.s1{background:#E1F5EE;border-color:#5DCAA5;color:#085041}
.blk.s2{background:#FAEEDA;border-color:#EF9F27;color:#633806}
.blk.s3{background:#EEEDFE;border-color:#AFA9EC;color:#3C3489}
.ruler{position:relative;height:16px;margin-top:2px}
.ruler span{position:absolute;top:4px;font-size:10.5px;color:#888780;transform:translateX(-50%)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(258px,1fr));gap:8px}
.card{background:#fff;border:1px solid #E2E0D9;border-radius:8px;padding:9px 10px;font-size:12px}
.card .hd{display:flex;justify-content:space-between;font-weight:600;margin-bottom:5px;font-size:12.5px}
.card .row{color:#444441;margin:3px 0}
table{width:100%;border-collapse:collapse;font-size:12px;background:#fff}
th,td{border:1px solid #E2E0D9;padding:5px 7px;text-align:left;vertical-align:top}
th{background:#F1EFE8;font-weight:600}
.aimg{display:inline-block;font-size:11px;padding:1px 7px;border-radius:999px;background:#E6F1FB;border:1px solid #85B7EB;color:#0C447C;font-weight:600;white-space:nowrap}
.asegs{font-size:11.5px;color:#185FA5}
details.pbox{background:#fff;border:1px solid #E2E0D9;border-radius:8px;margin:8px 0;padding:10px 12px}
details.pbox>summary{cursor:pointer;font-size:12.5px;color:#33312C;list-style:none}
details.pbox>summary::-webkit-details-marker{display:none}
details.pbox>summary::before{content:"▸ ";color:#888780}
details.pbox[open]>summary::before{content:"▾ "}
.cpbtn{float:right;font-size:11.5px;padding:2px 9px;border-radius:5px;border:1px solid #85B7EB;background:#E6F1FB;color:#0C447C;cursor:pointer}
.cpbtn:hover{background:#D6E9FA}
pre{white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,Consolas,"Courier New",monospace;font-size:12px;line-height:1.68;color:#33312C;background:#FAF9F5;border:1px solid #E2E0D9;border-radius:6px;padding:10px 12px;margin:8px 0 2px}
.note{font-size:11.5px;color:#888780;margin-top:6px}
.zone{font-size:12px;font-weight:600;letter-spacing:.06em;background:#E6F1FB;color:#0C447C;border:1px solid #85B7EB;border-radius:6px;padding:5px 10px;margin:26px 0 2px}
.zone.prod{background:#F1EFE8;border-color:#D3D1C7;color:#6B6963}
.script .sc{background:#fff;border:1px solid #E2E0D9;border-radius:8px;padding:9px 11px;margin:7px 0}
.script .sc .bd{font-size:12.5px;line-height:1.72;color:#33312C;white-space:pre-wrap}
.chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
.chips .c2{font-size:11px;padding:1px 7px;border-radius:999px;background:#F7F6F2;border:1px solid #E2E0D9;color:#6B6963}
.hide{display:none}
.bline{background:#fff;border:1px solid #E2E0D9;border-radius:8px;padding:10px 12px;margin:8px 0}
.bline .bv{font-size:12.5px;color:#33312C;line-height:1.7;white-space:pre-wrap}
footer{text-align:center;color:#9A968C;font-size:11.5px;padding:16px 0 26px}
</style></head><body><div class="wrap">
<h1>@@TITLE@@</h1>
<div class="sub" id="hdr"></div>
<div class="bar" id="bar"></div>
<div class="seg-f" id="filters"></div>
<div id="alerts"></div>
<div class="zone">创作蓝图层 · P0~P1</div>
<h2>Ⅰ · 创作基准</h2><div id="p0a"></div>
<h2>Ⅱ · 剧本层</h2><div id="script"></div>
<h2>Ⅲ · 视听圣经</h2><div id="bible"></div>
<div class="zone prod">分镜生产层 · P2~P5</div>
<h2>① 时间轴泳道</h2><div id="lanes"></div>
<h2>② 镜头卡矩阵</h2><div class="cards" id="cards"></div>
<h2>③ 投喂提示词原文 <span class="sub">（可整段复制投喂）</span></h2><div id="prompts"></div>
<h2>④ 资产总表</h2><div id="assets"></div>
<h2>⑤ 资产出图提示词</h2><div id="aprompts"></div>
<h2>⑥ 预演与连续性台账</h2><div id="extra"></div>
<footer>由磨坊工作台内置分镜看板引擎生成 · 离线单文件 · 零外部依赖</footer>
</div>
<script>
const D = @@DATA@@;
let curSeg = 0;
const esc = s => (s==null?'':String(s)).replace(/[&<>]/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const vis = n => curSeg===0 || curSeg===n;
function hdr(){
  const p = D.meta;
  document.getElementById('hdr').textContent = '模型 ' + (p.model_name || ('Seedance ' + p.model)) + ' · 画幅 ' + p.aspect + ' · ' + p.seg_count + ' 段 / ' + p.shot_count + ' 镜 / 总时长 ' + p.total + 's · 编译于 ' + p.built_at;
  document.getElementById('bar').innerHTML =
    '<div class="chip k"><b>离线看板</b> ' + D.warnings.length + ' 提示</div>'
    + '<button class="chip" onclick="exportSRT()">⬇ 导出 SRT 字幕</button>'
    + '<button class="chip" onclick="exportTimelineCSV()">⬇ 导出剪辑时间线 CSV</button>'
    + '<button class="chip" onclick="exportPayloadJSON()">⬇ 导出结构化 JSON</button>';
}
function segBtns(){
  document.getElementById('filters').innerHTML =
    '<button class="' + (curSeg===0?'on':'') + '" onclick="setSeg(0)">全部段</button>'
    + D.segments.map(s => '<button class="' + (curSeg===s.no?'on':'') + '" onclick="setSeg(' + s.no + ')">' + esc(s.name) + '</button>').join('');
}
function setSeg(n){ curSeg=n; segBtns(); paint(); }
function paint(){
  hdr(); segBtns();
  document.getElementById('alerts').innerHTML = D.warnings.map(w => '<div class="f"><span class="code">提示</span>' + esc(w.msg) + '</div>').join('');
  document.getElementById('p0a').innerHTML = D.p0a.length ? '<table><tr><th style="width:150px">项</th><th>内容</th></tr>' + D.p0a.map(x => '<tr><td>' + esc(x.k) + '</td><td>' + esc(x.v) + '</td></tr>').join('') + '</table>' : '';
  document.getElementById('script').innerHTML = D.script.length ? '<div class="script"><div class="sc">' + D.script.map(b => '<div class="bd">' + esc(b.v) + '</div>').join('') + '</div></div>' : '<div class="f">暂无剧本</div>';
  document.getElementById('bible').innerHTML = D.bible.length ? D.bible.map(b => '<div class="bline"><div class="bv">' + esc(b) + '</div></div>').join('') : '<div class="f">暂无风格定调细则</div>';
  const total = Math.max(D.meta.total, 1);
  document.getElementById('lanes').innerHTML = D.segments.map(s => {
    const cls = ['','s1','s2','s3']; const off = s.off || 0;
    const blocks = s.shots.map((sh, i) => {
      const a = sh.start + off, b = sh.end + off;
      const L = (a/total*100).toFixed(2), W = Math.max((b-a)/total*100, 1.2).toFixed(2);
      return '<div class="blk ' + cls[i%4] + '" style="left:' + L + '%;width:' + W + '%" title="段内 ' + sh.start + '-' + sh.end + 's ' + esc(sh.text) + '">镜' + sh.no + '</div>';
    }).join('');
    const ticks = Array.from({length:5}, (_,i) => '<span style="left:' + (i*25) + '%">' + Math.round(total*i/4) + 's</span>').join('');
    return '<div class="lane ' + (vis(s.no)?'':'hide') + '"><div class="nm">' + esc(s.name) + ' · ' + s.shots.length + ' 镜 · 整片 ' + off + 's 起</div><div class="track">' + blocks + '</div><div class="ruler">' + ticks + '</div></div>';
  }).join('') || '<div class="f">未解析到分镜段</div>';
  document.getElementById('cards').innerHTML = D.segments.filter(s => vis(s.no)).flatMap(s =>
    s.shots.map(sh => '<div class="card"><div class="hd"><span>' + esc(s.name) + ' · 镜' + sh.no + '</span><span>[' + sh.start + '-' + sh.end + 's]</span></div><div class="row">' + (esc(sh.text)||'—') + '</div></div>')
  ).join('') || '<div class="f">无镜头卡</div>';
  document.getElementById('prompts').innerHTML = D.segments.filter(s => vis(s.no)).map(s => {
    const chips = Object.entries(s.fields||{}).map(([k,v]) => '<span class="c2">' + esc(k) + '：' + esc(v) + '</span>').join('');
    return '<details class="pbox" open><summary>' + esc(s.name) + ' · ' + s.shots.length + ' 镜<button class="cpbtn" onclick="cp(\\'p' + s.no + '\\',event)">复制投喂原文</button></summary>' + (chips ? '<div class="chips">' + chips + '</div>' : '') + '<pre id="p' + s.no + '">' + esc(s.raw||'（无正文）') + '</pre></details>';
  }).join('') || '<div class="f">无投喂原文</div>';
  document.getElementById('assets').innerHTML = D.assets.length
    ? '<table><tr><th>编码</th><th>名字</th><th>视图 / 出图</th><th>图号</th><th>附加信息</th><th>引用段</th></tr>'
      + D.assets.map(a => '<tr><td>' + esc(a.code) + '</td><td>' + esc(a.name||'—') + '</td><td>' + esc(a.view||'—') + '</td><td><span class="aimg">' + esc(a.img) + '</span></td><td class="asegs">' + esc((a.extra||[]).join(' · ')) + '</td><td class="asegs">' + (a.refs.length ? '段 ' + a.refs.join('、') : '—') + '</td></tr>').join('') + '</table>'
    : '<div class="f">暂无资产清单</div>';
  document.getElementById('aprompts').innerHTML = D.aprompts.length
    ? D.aprompts.map((a,i) => '<details class="pbox" open><summary>' + esc(a.code) + ' · ' + esc(a.name) + '<button class="cpbtn" onclick="cp(\\'a' + i + '\\',event)">复制出图提示词</button></summary>' + (a.desc ? '<div class="note">' + esc(a.desc) + '</div>' : '') + '<pre id="a' + i + '">' + esc(a.raw||'（暂无提示词）') + '</pre></details>').join('')
    : '<div class="f">暂无资产出图提示词</div>';
  const extraHtml = [];
  if (D.previs) extraHtml.push('<details class="pbox" open><summary>P4.5 预演故事板</summary><pre>' + esc(D.previs) + '</pre></details>');
  if (D.continuity) extraHtml.push('<details class="pbox" open><summary>P5 跨镜连续性台账</summary><pre>' + esc(D.continuity) + '</pre></details>');
  document.getElementById('extra').innerHTML = extraHtml.join('') || '<div class="note">（暂无预演或连续性台账）</div>';
}
function cp(id,e){
  const t = document.getElementById(id).innerText;
  const done = () => { e.target.innerText='已复制 ✓'; setTimeout(() => { e.target.innerText='复制'; }, 1200); };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done).catch(()=>{});
}
function dlBlob(filename, content, mime){
  const blob = new Blob([content], {type: mime});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); document.body.removeChild(a); }, 300);
}
function fmtSrt(sec){
  let totalMs = Math.max(Math.round(sec * 1000), 0);
  const ms = totalMs % 1000; const totalS = Math.floor(totalMs / 1000);
  const pad = (n, w=2) => String(n).padStart(w, '0');
  return pad(Math.floor(totalS/3600)) + ':' + pad(Math.floor(totalS/60)%60) + ':' + pad(totalS%60) + ',' + pad(ms,3);
}
function exportSRT(){
  let idx = 1, lines = [];
  (D.segments||[]).forEach(seg => {
    const off = seg.off || 0;
    (seg.shots||[]).forEach(sh => {
      const m = (sh.text||'').match(/台词[：:]【([^】]+)】/);
      if (m && !m[1].startsWith('无')) lines.push((idx++) + '\\n' + fmtSrt(off + sh.start) + ' --> ' + fmtSrt(off + sh.end) + '\\n' + m[1] + '\\n');
    });
  });
  dlBlob((D.meta.title||'drama') + '.srt', lines.join('\\n') || '1\\n00:00:00,000 --> 00:00:02,000\\n（无对白）\\n', 'text/plain;charset=utf-8');
}
function exportTimelineCSV(){
  const escCsv = v => '"' + String(v==null?'':v).replace(/"/g, '""') + '"';
  const rows = [['段落', '镜号', '段内起秒', '段内止秒', '全片起秒', '全片止秒', '时长(s)', '镜头内容与台词']];
  (D.segments||[]).forEach(seg => {
    const off = seg.off || 0;
    (seg.shots||[]).forEach(sh => rows.push([seg.name, '镜'+sh.no, sh.start, sh.end, off+sh.start, off+sh.end, Math.max(sh.end-sh.start,0), sh.text||'']));
  });
  dlBlob((D.meta.title||'drama') + '_timeline.csv', '\\uFEFF' + rows.map(r => r.map(escCsv).join(',')).join('\\r\\n'), 'text/csv;charset=utf-8');
}
function exportPayloadJSON(){
  dlBlob((D.meta.title||'drama') + '_payload.json', JSON.stringify(D, null, 2), 'application/json;charset=utf-8');
}
paint();
</script></body></html>`
