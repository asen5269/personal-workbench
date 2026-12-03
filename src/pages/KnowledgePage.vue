<script setup>
import { ref, reactive, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  IconFilePlus, IconFolderPlus, IconFolderOpen, IconSearch, IconHash, IconFiles,
  IconGraph, IconLayoutSidebarLeftCollapse, IconLayoutSidebarRightCollapse,
  IconEdit, IconColumns2, IconEye, IconSparkles, IconListTree, IconLink,
  IconRefresh, IconCornerDownLeft, IconSettings, IconExternalLink, IconPlugConnected, IconUnlink,
} from '@tabler/icons-vue'
import AppDialog from '../components/AppDialog.vue'
import KnowledgeTreeNode from '../components/knowledge/KnowledgeTreeNode.vue'
import KnowledgeGraph from '../components/knowledge/KnowledgeGraph.vue'
import { readAiConfig, aiConfigured } from '../state/ai-config.js'
import { modelConfigRevision } from '../state/model-config.js'
import { openSettings } from '../state/ui.js'

const isDesktop = Boolean(window.__WORKBENCH_DESKTOP__ && window.__TAURI__?.core?.invoke)

// ---- 仓库与导航状态 ----
const vault = reactive({ connected: false, path: '', name: '', hasObsidianConfig: false })
const discoveredVaults = ref([])
const manualVaultPath = ref('')
const connectingVault = ref(false)
const tree = ref([])
const allNotes = ref([])
const allTags = ref([])
const graphData = ref({ nodes: [], edges: [] })
const expanded = ref(new Set())

const leftOpen = ref(true)
const rightOpen = ref(true)
const leftTab = ref('files') // files | search | tags
const rightTab = ref('links') // links | outline | ai
const viewMode = ref('split') // edit | split | preview
const graphDialogOpen = ref(false)

// ---- 当前打开的笔记 ----
const activePath = ref('')
const content = ref('')
const noteMeta = reactive({ title: '', updated: 0, words: 0, tags: [], headings: [], outlinks: [], backlinks: [] })
const saveState = ref('saved') // saved | dirty | saving
const loadingTree = ref(true)
const editorEl = ref(null)
let saveTimer = null

// ---- 搜索与标签 ----
const searchQuery = ref('')
const searchResults = ref([])
const searching = ref(false)
const selectedTag = ref('')
let searchTimer = null

// ---- [[ 双向链接自动补全 ----
const wikiMenu = reactive({ open: false, query: '', start: 0, index: 0 })

// ---- AI 助手 ----
const aiInput = ref('')
const aiLoading = ref(false)
const aiAnswer = ref('')
const chatReady = computed(() => (modelConfigRevision.value, aiConfigured()))

async function api(url, options) {
  const res = await fetch(url, options)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`)
  return data
}
const jsonPost = (url, body, method = 'POST') =>
  api(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

// ---- 加载树与笔记 ----
async function loadTree({ keepSelection = true } = {}) {
  loadingTree.value = true
  try {
    const data = await api('/api/knowledge/tree')
    vault.connected = Boolean(data.connected)
    vault.path = data.vaultPath || ''
    vault.name = data.vaultName || ''
    vault.hasObsidianConfig = Boolean(data.hasObsidianConfig)
    discoveredVaults.value = Array.isArray(data.vaults) ? data.vaults : []
    tree.value = data.tree || []
    allNotes.value = data.notes || []
    allTags.value = data.tags || []
    graphData.value = data.graph || { nodes: [], edges: [] }

    if (!vault.connected) {
      activePath.value = ''
      content.value = ''
      return
    }

    // 默认展开一级文件夹
    if (!expanded.value.size) {
      for (const item of tree.value) if (item.type === 'folder') expanded.value.add(item.path)
    }

    if (!keepSelection || !activePath.value || !allNotes.value.some(n => n.path === activePath.value)) {
      const first = allNotes.value[0]
      if (first) await openNote(first.path)
      else {
        activePath.value = ''
        content.value = ''
      }
    }
  } catch (e) {
    ElMessage.error('读取知识库失败：' + e.message)
  } finally {
    loadingTree.value = false
  }
}

async function openNote(path) {
  if (!path) return
  if (saveState.value === 'dirty') await flushSave()
  try {
    const data = await api('/api/knowledge/note?path=' + encodeURIComponent(path))
    activePath.value = data.path
    content.value = data.content
    Object.assign(noteMeta, {
      title: data.title,
      updated: data.updated,
      words: data.words,
      tags: data.tags || [],
      headings: data.headings || [],
      outlinks: data.outlinks || [],
      backlinks: data.backlinks || [],
    })
    saveState.value = 'saved'
    // 自动展开所在父目录
    const parts = path.split('/').slice(0, -1)
    let acc = ''
    for (const p of parts) {
      acc = acc ? `${acc}/${p}` : p
      expanded.value.add(acc)
    }
  } catch (e) {
    ElMessage.error(e.message)
  }
}

function onContentInput() {
  saveState.value = 'dirty'
  clearTimeout(saveTimer)
  saveTimer = setTimeout(flushSave, 650)
  checkWikiTrigger()
}

async function flushSave() {
  clearTimeout(saveTimer)
  if (!activePath.value || saveState.value === 'saving') return
  saveState.value = 'saving'
  try {
    const res = await jsonPost('/api/knowledge/note', { path: activePath.value, content: content.value }, 'PUT')
    noteMeta.updated = res.updated
    noteMeta.words = res.words
    noteMeta.tags = res.tags || []
    noteMeta.headings = res.headings || []
    saveState.value = 'saved'
    // 后台刷新树与图谱，保持反向链接与标签同步
    api('/api/knowledge/tree').then(data => {
      tree.value = data.tree || []
      allNotes.value = data.notes || []
      allTags.value = data.tags || []
      graphData.value = data.graph || { nodes: [], edges: [] }
    }).catch(() => {})
    api('/api/knowledge/note?path=' + encodeURIComponent(activePath.value)).then(data => {
      noteMeta.outlinks = data.outlinks || []
      noteMeta.backlinks = data.backlinks || []
    }).catch(() => {})
  } catch (e) {
    saveState.value = 'dirty'
    ElMessage.error('保存失败：' + e.message)
  }
}

// ---- 新建 / 重命名 / 删除 / 切换本地 Vault ----
async function createNote(dir = '') {
  try {
    const { value } = await ElMessageBox.prompt('输入新笔记标题', dir ? `在「${dir}」中新建笔记` : '新建笔记', {
      confirmButtonText: '创建',
      cancelButtonText: '取消',
      inputPlaceholder: '例如：读书笔记 / 项目方案',
    })
    const title = (value || '').trim()
    if (!title) return
    const res = await jsonPost('/api/knowledge/note', { dir, title })
    await loadTree({ keepSelection: true })
    await openNote(res.path)
  } catch (e) {
    if (e && e !== 'cancel') ElMessage.error(e.message || '创建失败')
  }
}

async function createFolder() {
  try {
    const { value } = await ElMessageBox.prompt('输入文件夹路径（支持多级，如 专题/历史）', '新建文件夹', {
      confirmButtonText: '创建',
      cancelButtonText: '取消',
      inputPlaceholder: '例如：项目文档',
    })
    const path = (value || '').trim()
    if (!path) return
    const res = await jsonPost('/api/knowledge/folder', { path })
    expanded.value.add(res.path)
    await loadTree({ keepSelection: true })
  } catch (e) {
    if (e && e !== 'cancel') ElMessage.error(e.message || '创建失败')
  }
}

async function renameNode(node) {
  try {
    const isFile = node.type === 'note'
    const currentVal = isFile ? node.path.replace(/\.md$/i, '') : node.path
    const { value } = await ElMessageBox.prompt('修改名称或路径（可用 / 移动到其他文件夹）', '重命名', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      inputValue: currentVal,
    })
    const next = (value || '').trim()
    if (!next || next === currentVal) return
    const res = await jsonPost('/api/knowledge/rename', { from: node.path, to: next })
    const wasActive = activePath.value === node.path
    await loadTree({ keepSelection: true })
    if (wasActive) await openNote(res.to)
    ElMessage.success('已重命名')
  } catch (e) {
    if (e && e !== 'cancel') ElMessage.error(e.message || '重命名失败')
  }
}

async function deleteNode(node) {
  try {
    await ElMessageBox.confirm(
      node.type === 'folder' ? `删除文件夹「${node.name}」及其下全部笔记？此操作会直接删除磁盘文件。` : `删除笔记「${node.title}」？此操作会直接删除磁盘上的 .md 文件。`,
      '确认删除',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    )
  } catch { return }
  try {
    await api('/api/knowledge/item?path=' + encodeURIComponent(node.path), { method: 'DELETE' })
    if (activePath.value === node.path || activePath.value.startsWith(node.path + '/')) activePath.value = ''
    await loadTree({ keepSelection: true })
    ElMessage.success('已删除')
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function connectVaultPath(dir) {
  const target = String(dir || '').trim()
  if (!target) return
  connectingVault.value = true
  try {
    await jsonPost('/api/knowledge/vault', { path: target })
    expanded.value = new Set()
    activePath.value = ''
    manualVaultPath.value = ''
    await loadTree({ keepSelection: false })
    ElMessage.success('已连接 Obsidian 仓库')
  } catch (e) {
    ElMessage.error(e.message || '连接仓库失败')
  } finally {
    connectingVault.value = false
  }
}

async function switchVault() {
  if (!isDesktop) {
    ElMessage.info('请在下方输入本机 Obsidian 仓库的绝对路径进行连接')
    return
  }
  try {
    const dir = await window.__TAURI__.core.invoke('pick_directory', { title: '选择本地 Obsidian 仓库文件夹（含 .obsidian）' })
    if (!dir) return
    await connectVaultPath(dir)
  } catch (e) {
    ElMessage.error(e.message || '选择目录失败')
  }
}

async function disconnectVault() {
  try {
    await jsonPost('/api/knowledge/vault', { path: '' })
    expanded.value = new Set()
    activePath.value = ''
    content.value = ''
    await loadTree({ keepSelection: false })
    ElMessage.success('已断开 Obsidian 仓库连接')
  } catch (e) {
    ElMessage.error(e.message)
  }
}

async function openInObsidian() {
  try {
    await jsonPost('/api/knowledge/open-in-obsidian', { path: activePath.value })
  } catch (e) {
    ElMessage.error(e.message || '未能打开 Obsidian')
  }
}

function toggleFolder(path) {
  if (expanded.value.has(path)) expanded.value.delete(path)
  else expanded.value.add(path)
  expanded.value = new Set(expanded.value)
}

// ---- 搜索与标签过滤 ----
watch(searchQuery, q => {
  clearTimeout(searchTimer)
  const kw = q.trim()
  if (!kw) { searchResults.value = []; return }
  searchTimer = setTimeout(async () => {
    searching.value = true
    try {
      const res = await api('/api/knowledge/search?q=' + encodeURIComponent(kw))
      searchResults.value = res.items || []
    } catch { searchResults.value = [] } finally { searching.value = false }
  }, 240)
})

const tagNotes = computed(() => {
  if (!selectedTag.value) return []
  return allNotes.value.filter(n => n.tags?.includes(selectedTag.value))
})

// ---- [[ 双链补全与键盘增强 ----
const wikiCandidates = computed(() => {
  const q = wikiMenu.query.trim().toLowerCase()
  return allNotes.value
    .filter(n => !q || n.title.toLowerCase().includes(q) || n.path.toLowerCase().includes(q))
    .slice(0, 8)
})

function checkWikiTrigger() {
  const el = editorEl.value
  if (!el) return
  const pos = el.selectionStart
  const before = content.value.slice(0, pos)
  const m = before.match(/\[\[([^\]\n]{0,40})$/)
  if (m) {
    wikiMenu.open = true
    wikiMenu.query = m[1]
    wikiMenu.start = pos - m[0].length
    wikiMenu.index = 0
  } else {
    wikiMenu.open = false
  }
}

function insertWikiLink(note) {
  const el = editorEl.value
  if (!el) return
  const pos = el.selectionStart
  const target = note.title
  const replacement = `[[${target}]]`
  content.value = content.value.slice(0, wikiMenu.start) + replacement + content.value.slice(pos)
  wikiMenu.open = false
  onContentInput()
  nextTick(() => {
    const nextPos = wikiMenu.start + replacement.length
    el.focus()
    el.setSelectionRange(nextPos, nextPos)
  })
}

function onEditorBlur() {
  setTimeout(() => { wikiMenu.open = false }, 160)
}

function onEditorKeydown(e) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault()
    flushSave()
    return
  }
  if (wikiMenu.open && wikiCandidates.value.length) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      wikiMenu.index = (wikiMenu.index + 1) % wikiCandidates.value.length
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      wikiMenu.index = (wikiMenu.index - 1 + wikiCandidates.value.length) % wikiCandidates.value.length
      return
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      insertWikiLink(wikiCandidates.value[wikiMenu.index])
      return
    }
    if (e.key === 'Escape') {
      wikiMenu.open = false
      return
    }
  }
  if (e.key === 'Tab') {
    e.preventDefault()
    const el = e.target
    const s = el.selectionStart, end = el.selectionEnd
    content.value = content.value.slice(0, s) + '  ' + content.value.slice(end)
    onContentInput()
    nextTick(() => el.setSelectionRange(s + 2, s + 2))
  }
}

// 剪贴板粘贴图片自动上传到 attachments/
async function onEditorPaste(e) {
  const file = [...(e.clipboardData?.files || [])].find(f => /^image\/(png|jpeg|webp)$/.test(f.type))
  if (!file) return
  e.preventDefault()
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = () => reject(new Error('读取剪贴板图片失败'))
      reader.readAsDataURL(file)
    })
    const res = await jsonPost('/api/knowledge/attachments', { dataUrl })
    const el = editorEl.value
    const s = el?.selectionStart ?? content.value.length
    const snippet = `![[${res.path}]]`
    content.value = content.value.slice(0, s) + snippet + content.value.slice(s)
    onContentInput()
    ElMessage.success('图片已保存到 attachments/')
  } catch (err) {
    ElMessage.error(err.message || '粘贴图片失败')
  }
}

// ---- Obsidian Markdown 渲染器（安全转义 + 支持 [[双链]]、![[图片]]、#标签、任务列表、表格、代码块） ----
const escHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const noteLookup = computed(() => {
  const byPath = new Map(), byTitle = new Map()
  for (const n of allNotes.value) {
    byPath.set(n.path.replace(/\.md$/i, '').toLowerCase(), n.path)
    if (!byTitle.has(n.title.toLowerCase())) byTitle.set(n.title.toLowerCase(), n.path)
  }
  return raw => {
    const clean = String(raw || '').trim().replace(/\.md$/i, '').toLowerCase()
    return byPath.get(clean) || byTitle.get(clean) || ''
  }
})

function renderInline(line) {
  let s = escHtml(line)
  // 行内代码占位保护
  const codes = []
  s = s.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(`<code>${c}</code>`)
    return `\x00C${codes.length - 1}\x00`
  })
  // ![[attachments/xxx.png]] 图片嵌入
  s = s.replace(/!\[\[([^\]\n]+)\]\]/g, (_, target) => {
    const clean = target.trim().replace(/^attachments\//i, '')
    return `<img class="kb-img" src="/api/knowledge/attachments/${encodeURIComponent(clean)}" alt="${clean}" loading="lazy" />`
  })
  // Markdown 图片
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => {
    if (!/^(https?:\/\/|\/api\/knowledge\/)/i.test(url)) return escHtml(alt)
    return `<img class="kb-img" src="${url}" alt="${alt}" loading="lazy" />`
  })
  // [[双链]] 或 [[目标|别名]]
  s = s.replace(/\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g, (_, target, alias) => {
    const resolved = noteLookup.value(target)
    const cls = resolved ? 'kb-wikilink' : 'kb-wikilink is-missing'
    return `<a href="javascript:void(0)" class="${cls}" data-wikilink="${escHtml(target.trim())}">${escHtml((alias || target).trim())}</a>`
  })
  // 普通链接
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
  // 加粗 / 斜体 / 删除线
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>')
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>')
  // #标签
  s = s.replace(/(^|[\s(（\[【])#([\p{L}\p{N}_/-]{1,32})/gu, '$1<span class="kb-tag-pill" data-tag="$2">#$2</span>')
  // 还原行内代码
  s = s.replace(/\x00C(\d+)\x00/g, (_, i) => codes[Number(i)])
  return s
}

const renderedHtml = computed(() => {
  const lines = String(content.value || '').split('\n')
  const out = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    // 代码块
    if (/^\s*```/.test(line)) {
      const buf = []
      i++
      while (i < lines.length && !/^\s*```/.test(lines[i])) { buf.push(lines[i]); i++ }
      i++
      out.push(`<pre class="kb-code"><code>${escHtml(buf.join('\n'))}</code></pre>`)
      continue
    }
    // 标题
    const hm = line.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/)
    if (hm) {
      const lv = hm[1].length
      out.push(`<h${lv} data-line="${i + 1}">${renderInline(hm[2])}</h${lv}>`)
      i++
      continue
    }
    // 分割线
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { out.push('<hr />'); i++; continue }
    // 引用块
    if (/^>\s?/.test(line)) {
      const q = []
      while (i < lines.length && /^>\s?/.test(lines[i])) { q.push(renderInline(lines[i].replace(/^>\s?/, ''))); i++ }
      out.push(`<blockquote>${q.join('<br />')}</blockquote>`)
      continue
    }
    // 任务/无序列表
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const raw = lines[i].replace(/^\s*[-*+]\s+/, '')
        const tm = raw.match(/^\[( |x|X)\]\s+(.*)$/)
        if (tm) {
          const checked = tm[1].toLowerCase() === 'x'
          items.push(`<li class="kb-task"><input type="checkbox" ${checked ? 'checked' : ''} disabled /><span>${renderInline(tm[2])}</span></li>`)
        } else {
          items.push(`<li>${renderInline(raw)}</li>`)
        }
        i++
      }
      out.push(`<ul>${items.join('')}</ul>`)
      continue
    }
    // 有序列表
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${renderInline(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`)
        i++
      }
      out.push(`<ol>${items.join('')}</ol>`)
      continue
    }
    if (!line.trim()) { i++; continue }
    // 普通段落
    const para = []
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|>\s?|\s*[-*+]\s+|\s*\d+\.\s+|\s*```)/.test(lines[i])) {
      para.push(renderInline(lines[i]))
      i++
    }
    out.push(`<p>${para.join('<br />')}</p>`)
  }
  return out.join('\n')
})

async function onPreviewClick(e) {
  const link = e.target.closest?.('[data-wikilink]')
  if (link) {
    const target = link.getAttribute('data-wikilink')
    const existing = noteLookup.value(target)
    if (existing) {
      await openNote(existing)
    } else {
      try {
        const res = await jsonPost('/api/knowledge/note', { title: target, openIfExists: true })
        await loadTree({ keepSelection: true })
        await openNote(res.path)
        ElMessage.success(`已创建并打开「${target}」`)
      } catch (err) {
        ElMessage.error(err.message)
      }
    }
    return
  }
  const tag = e.target.closest?.('[data-tag]')
  if (tag) {
    selectedTag.value = tag.getAttribute('data-tag')
    leftTab.value = 'tags'
    leftOpen.value = true
  }
}

function jumpToLine(lineNo) {
  const el = editorEl.value
  if (el && viewMode.value !== 'preview') {
    const lines = content.value.split('\n')
    const offset = lines.slice(0, Math.max(0, lineNo - 1)).reduce((acc, l) => acc + l.length + 1, 0)
    el.focus()
    el.setSelectionRange(offset, offset)
  }
  const heading = document.querySelector(`.kb-preview [data-line="${lineNo}"]`)
  heading?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

// ---- AI 知识助手 ----
async function askAi(preset = '') {
  const question = (preset || aiInput.value).trim()
  if (!question) return
  const cfg = readAiConfig()
  if (!aiConfigured(cfg)) {
    openSettings('models', 'chat')
    return
  }
  aiLoading.value = true
  aiAnswer.value = ''
  try {
    const res = await jsonPost('/api/knowledge/ask', {
      config: cfg,
      path: activePath.value,
      question,
    })
    aiAnswer.value = res.answer || '（模型没有返回内容）'
    if (!preset) aiInput.value = ''
  } catch (e) {
    ElMessage.error(e.message || 'AI 问答失败')
  } finally {
    aiLoading.value = false
  }
}

function appendAiToNote() {
  if (!aiAnswer.value || !activePath.value) return
  content.value = `${content.value.trimEnd()}\n\n${aiAnswer.value.trim()}\n`
  onContentInput()
  ElMessage.success('已插入到当前笔记末尾')
}

onMounted(() => loadTree({ keepSelection: false }))
onBeforeUnmount(() => { if (saveState.value === 'dirty') flushSave() })
</script>

<template>
  <!-- 未连接 Obsidian 仓库时的连接引导页 -->
  <section v-if="!loadingTree && !vault.connected" class="kb-connect-stage" aria-label="连接 Obsidian 仓库">
    <div class="kb-connect-card">
      <div class="kb-connect-icon"><IconPlugConnected :size="28" /></div>
      <h1>连接你的 Obsidian 仓库</h1>
      <p class="kb-connect-desc">知识库直接读写你本机的 Obsidian Vault（含 <code>.obsidian</code> 配置目录），所有修改实时同步，支持双向链接、关系图谱与 AI 协同。</p>

      <!-- 自动发现的本机 Obsidian 仓库 -->
      <div v-if="discoveredVaults.length" class="kb-discovered">
        <div class="kb-discovered-head">本机检测到的 Obsidian 仓库（点击连接）</div>
        <button
          v-for="v in discoveredVaults"
          :key="v.id"
          type="button"
          class="kb-vault-choice"
          :disabled="connectingVault"
          @click="connectVaultPath(v.path)"
        >
          <div class="kb-vault-choice-info">
            <strong>{{ v.name }}</strong>
            <small>{{ v.path }}</small>
          </div>
          <span class="kb-vault-choice-act">{{ v.open ? '当前打开 · 连接' : '连接' }}</span>
        </button>
      </div>

      <div class="kb-connect-actions">
        <el-button v-if="isDesktop" type="primary" :loading="connectingVault" @click="switchVault">
          <IconFolderOpen :size="16" />选择本机 Obsidian 文件夹
        </el-button>
        <div v-else class="kb-manual-row">
          <el-input v-model="manualVaultPath" placeholder="输入本机 Obsidian 仓库绝对路径，如 /Users/you/Documents/MyVault" @keydown.enter.prevent="connectVaultPath(manualVaultPath)" />
          <el-button type="primary" :loading="connectingVault" :disabled="!manualVaultPath.trim()" @click="connectVaultPath(manualVaultPath)">连接</el-button>
        </div>
        <el-button text @click="loadTree({ keepSelection: false })"><IconRefresh :size="14" />重新扫描本机仓库</el-button>
      </div>
      <p class="kb-connect-tip">还没创建仓库？先在本机打开 Obsidian 创建一个本地 Vault，再回到这里一键连接。</p>
    </div>
  </section>

  <section v-else class="kb-shell" aria-label="Obsidian 知识库">
    <!-- 左栏：文件树 / 搜索 / 标签 -->
    <aside v-show="leftOpen" class="kb-left">
      <div class="kb-vault-head">
        <div class="kb-vault-info" :title="vault.path">
          <strong>{{ vault.name || 'Obsidian' }}</strong>
          <small>{{ allNotes.length }} 篇笔记</small>
        </div>
        <div class="kb-vault-actions">
          <button type="button" title="新建笔记" @click="createNote('')"><IconFilePlus :size="16" /></button>
          <button type="button" title="新建文件夹" @click="createFolder"><IconFolderPlus :size="16" /></button>
          <button v-if="isDesktop" type="button" title="切换其他 Obsidian 仓库" @click="switchVault"><IconFolderOpen :size="16" /></button>
          <button type="button" title="断开当前仓库" @click="disconnectVault"><IconUnlink :size="15" /></button>
          <button type="button" title="刷新仓库" @click="loadTree({ keepSelection: true })"><IconRefresh :size="15" /></button>
        </div>
      </div>

      <div class="kb-left-tabs" role="tablist">
        <button type="button" :class="{ active: leftTab === 'files' }" @click="leftTab = 'files'"><IconFiles :size="14" />文件</button>
        <button type="button" :class="{ active: leftTab === 'search' }" @click="leftTab = 'search'"><IconSearch :size="14" />搜索</button>
        <button type="button" :class="{ active: leftTab === 'tags' }" @click="leftTab = 'tags'"><IconHash :size="14" />标签</button>
      </div>

      <div class="kb-left-body">
        <!-- 文件树 -->
        <template v-if="leftTab === 'files'">
          <p v-if="loadingTree" class="kb-side-empty">正在扫描知识库…</p>
          <p v-else-if="!tree.length" class="kb-side-empty">还没有笔记，点击上方新建</p>
          <KnowledgeTreeNode
            v-for="node in tree"
            :key="node.path"
            :node="node"
            :active-path="activePath"
            :expanded="expanded"
            @open="openNote"
            @toggle="toggleFolder"
            @create-note="createNote"
            @rename="renameNode"
            @delete="deleteNode"
          />
        </template>

        <!-- 全文搜索 -->
        <template v-else-if="leftTab === 'search'">
          <div class="kb-search-wrap">
            <el-input v-model="searchQuery" size="small" clearable placeholder="搜索标题或正文…">
              <template #prefix><IconSearch :size="14" /></template>
            </el-input>
          </div>
          <p v-if="searching" class="kb-side-empty">搜索中…</p>
          <p v-else-if="searchQuery.trim() && !searchResults.length" class="kb-side-empty">没有匹配内容</p>
          <button
            v-for="r in searchResults"
            :key="r.path"
            type="button"
            class="kb-hit-card"
            :class="{ active: r.path === activePath }"
            @click="openNote(r.path)"
          >
            <strong>{{ r.title }}</strong>
            <small>{{ r.excerpt || r.path }}</small>
          </button>
        </template>

        <!-- 标签索引 -->
        <template v-else>
          <p v-if="!allTags.length" class="kb-side-empty">正文里输入 #标签 即可自动归类</p>
          <div v-else class="kb-tag-cloud">
            <button
              v-for="t in allTags"
              :key="t.name"
              type="button"
              :class="{ active: selectedTag === t.name }"
              @click="selectedTag = selectedTag === t.name ? '' : t.name"
            >#{{ t.name }} <small>{{ t.count }}</small></button>
          </div>
          <div v-if="selectedTag" class="kb-tag-notes">
            <button v-for="n in tagNotes" :key="n.path" type="button" class="kb-hit-card" :class="{ active: n.path === activePath }" @click="openNote(n.path)">
              <strong>{{ n.title }}</strong>
              <small>{{ n.path }}</small>
            </button>
          </div>
        </template>
      </div>

      <div class="kb-left-foot">
        <button type="button" class="kb-graph-btn" @click="graphDialogOpen = true">
          <IconGraph :size="15" />全局关系图谱 ({{ graphData.nodes.length }})
        </button>
      </div>
    </aside>

    <!-- 中栏：编辑器 / 分屏 / 阅读 -->
    <div class="kb-main">
      <div class="kb-toolbar">
        <div class="kb-toolbar-left">
          <button type="button" class="kb-icon-btn" :title="leftOpen ? '收起左栏' : '展开左栏'" @click="leftOpen = !leftOpen">
            <IconLayoutSidebarLeftCollapse :size="17" />
          </button>
          <span v-if="activePath" class="kb-crumb" :title="activePath">{{ activePath.replace(/\.md$/i, '') }}</span>
          <span v-else class="kb-crumb is-muted">未选择笔记</span>
        </div>

        <div class="kb-toolbar-right">
          <span v-if="activePath" class="kb-save-state">
            {{ saveState === 'saving' ? '保存中…' : saveState === 'dirty' ? '未保存' : `${noteMeta.words} 字 · 已保存` }}
          </span>
          <div class="kb-mode-seg" role="group" aria-label="视图模式">
            <button type="button" :class="{ active: viewMode === 'edit' }" title="纯编辑" @click="viewMode = 'edit'"><IconEdit :size="14" /></button>
            <button type="button" :class="{ active: viewMode === 'split' }" title="分屏预览" @click="viewMode = 'split'"><IconColumns2 :size="14" /></button>
            <button type="button" :class="{ active: viewMode === 'preview' }" title="纯阅读" @click="viewMode = 'preview'"><IconEye :size="14" /></button>
          </div>
          <button type="button" class="kb-icon-btn" title="在 Obsidian 中打开" @click="openInObsidian"><IconExternalLink :size="16" /></button>
          <button type="button" class="kb-icon-btn" title="全局关系图谱" @click="graphDialogOpen = true"><IconGraph :size="17" /></button>
          <button type="button" class="kb-icon-btn" :title="rightOpen ? '收起右栏' : '展开右栏'" @click="rightOpen = !rightOpen">
            <IconLayoutSidebarRightCollapse :size="17" />
          </button>
        </div>
      </div>

      <div v-if="!activePath" class="kb-empty-stage">
        <IconFiles :size="36" />
        <strong>选择一篇笔记，或新建第一篇 Markdown 文档</strong>
        <el-button type="primary" size="small" @click="createNote('')">新建笔记</el-button>
      </div>

      <div v-else class="kb-workspace" :class="`mode-${viewMode}`">
        <!-- 编辑区 -->
        <div v-if="viewMode !== 'preview'" class="kb-editor-pane">
          <textarea
            ref="editorEl"
            v-model="content"
            data-bare
            class="kb-textarea"
            spellcheck="false"
            placeholder="开始写作… 输入 [[ 可插入双向链接，输入 # 添加标签，Ctrl/⌘+V 可直接粘贴图片"
            @input="onContentInput"
            @keydown="onEditorKeydown"
            @paste="onEditorPaste"
            @blur="onEditorBlur"
          />
          <!-- [[ 双向链接补全浮层 -->
          <div v-if="wikiMenu.open" class="kb-wiki-pop">
            <div class="kb-wiki-head">插入双向链接 [[…]]</div>
            <p v-if="!wikiCandidates.length" class="kb-wiki-empty">没有匹配笔记，直接闭合 ]] 后点击即可创建</p>
            <button
              v-for="(n, idx) in wikiCandidates"
              :key="n.path"
              type="button"
              :class="{ active: idx === wikiMenu.index }"
              @mousedown.prevent="insertWikiLink(n)"
            >
              <strong>{{ n.title }}</strong>
              <small>{{ n.path }}</small>
            </button>
          </div>
        </div>

        <!-- 实时渲染预览区 -->
        <article
          v-if="viewMode !== 'edit'"
          class="kb-preview"
          @click="onPreviewClick"
          v-html="renderedHtml"
        />
      </div>
    </div>

    <!-- 右栏：关联（局部图谱 + 反向链接 + 出链）/ 大纲 / AI 助手 -->
    <aside v-show="rightOpen" class="kb-right">
      <div class="kb-right-tabs" role="tablist">
        <button type="button" :class="{ active: rightTab === 'links' }" @click="rightTab = 'links'"><IconLink :size="14" />关联</button>
        <button type="button" :class="{ active: rightTab === 'outline' }" @click="rightTab = 'outline'"><IconListTree :size="14" />大纲</button>
        <button type="button" :class="{ active: rightTab === 'ai' }" @click="rightTab = 'ai'"><IconSparkles :size="14" />AI</button>
      </div>

      <div class="kb-right-body">
        <!-- 关联面板 -->
        <template v-if="rightTab === 'links'">
          <div class="kb-panel-sec">
            <div class="kb-sec-head">
              <span>局部图谱</span>
              <button type="button" @click="graphDialogOpen = true">展开全局</button>
            </div>
            <KnowledgeGraph :nodes="graphData.nodes" :edges="graphData.edges" :active-id="activePath" :height="210" local-only @select="openNote" />
          </div>

          <div class="kb-panel-sec">
            <div class="kb-sec-head"><span>反向链接 ({{ noteMeta.backlinks.length }})</span></div>
            <p v-if="!noteMeta.backlinks.length" class="kb-side-empty">暂无其他笔记引用当前文档</p>
            <button v-for="b in noteMeta.backlinks" :key="b.path" type="button" class="kb-hit-card" @click="openNote(b.path)">
              <strong>{{ b.title }}</strong>
              <small>{{ b.excerpt || b.path }}</small>
            </button>
          </div>

          <div class="kb-panel-sec">
            <div class="kb-sec-head"><span>出链 ({{ noteMeta.outlinks.length }})</span></div>
            <p v-if="!noteMeta.outlinks.length" class="kb-side-empty">当前文档未链接其他笔记</p>
            <button
              v-for="o in noteMeta.outlinks"
              :key="o.raw"
              type="button"
              class="kb-hit-card"
              @click="o.exists ? openNote(o.path) : jsonPost('/api/knowledge/note', { title: o.raw, openIfExists: true }).then(r => loadTree({ keepSelection: true }).then(() => openNote(r.path)))"
            >
              <strong>{{ o.title }}</strong>
              <small>{{ o.exists ? o.path : '尚未创建 · 点击新建' }}</small>
            </button>
          </div>
        </template>

        <!-- 文档大纲 -->
        <template v-else-if="rightTab === 'outline'">
          <p v-if="!noteMeta.headings.length" class="kb-side-empty">文档中暂无 # 标题</p>
          <button
            v-for="h in noteMeta.headings"
            :key="h.line + ':' + h.text"
            type="button"
            class="kb-outline-row"
            :style="{ paddingLeft: `${8 + (h.level - 1) * 12}px` }"
            @click="jumpToLine(h.line)"
          >
            {{ h.text }}
          </button>
        </template>

        <!-- AI 知识助手 -->
        <template v-else>
          <div class="kb-ai-box">
            <p class="kb-ai-desc">自动读取当前笔记及 [[双链]] 关联文档作为上下文。</p>
            <div v-if="!chatReady" class="kb-ai-warn">
              <span>尚未启用语言模型</span>
              <el-button size="small" type="primary" @click="openSettings('models', 'chat')"><IconSettings :size="13" />去配置</el-button>
            </div>
            <div class="kb-ai-presets">
              <button type="button" :disabled="aiLoading" @click="askAi('请用要点总结当前笔记的核心观点')">总结要点</button>
              <button type="button" :disabled="aiLoading" @click="askAi('请基于当前笔记和关联笔记，梳理一份结构化大纲')">提炼大纲</button>
              <button type="button" :disabled="aiLoading" @click="askAi('请润色当前笔记的表达，使其更清晰精炼')">润色优化</button>
            </div>
            <el-input
              v-model="aiInput"
              type="textarea"
              :rows="3"
              placeholder="针对当前笔记提问，或让 AI 补充扩展…"
              @keydown.meta.enter.prevent="askAi()"
              @keydown.ctrl.enter.prevent="askAi()"
            />
            <el-button type="primary" size="small" :loading="aiLoading" :disabled="!aiInput.trim()" @click="askAi()">
              <IconSparkles v-if="!aiLoading" :size="14" />发送给 AI
            </el-button>
            <div v-if="aiAnswer" class="kb-ai-reply">
              <div class="kb-ai-reply-head">
                <span>AI 回复</span>
                <button type="button" @click="appendAiToNote"><IconCornerDownLeft :size="13" />插入笔记</button>
              </div>
              <pre>{{ aiAnswer }}</pre>
            </div>
          </div>
        </template>
      </div>
    </aside>

    <!-- 全局关系图谱弹窗 -->
    <AppDialog v-model="graphDialogOpen" title="全局知识关系图谱" description="点击任意节点直接打开笔记；支持滚轮缩放与拖动节点" :width="920">
      <KnowledgeGraph
        :nodes="graphData.nodes"
        :edges="graphData.edges"
        :active-id="activePath"
        :height="540"
        @select="p => { graphDialogOpen = false; openNote(p) }"
      />
    </AppDialog>
  </section>
</template>

<style scoped>
.kb-connect-stage {
  display: grid;
  place-items: center;
  min-height: calc(100vh - 130px);
  padding: 20px;
}
.kb-connect-card {
  width: min(560px, 100%);
  padding: 32px 28px;
  border: 1px solid var(--color-line);
  border-radius: var(--radius-card);
  background: var(--color-surface);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 14px;
}
.kb-connect-icon {
  width: 54px; height: 54px; border-radius: 16px;
  display: grid; place-items: center;
  background: var(--color-accent-soft); color: var(--color-accent);
}
.kb-connect-card h1 { margin: 0; font-size: 20px; font-weight: 700; color: var(--color-ink); }
.kb-connect-desc { margin: 0; font-size: 13.5px; line-height: 1.65; color: var(--color-muted); max-width: 460px; }
.kb-connect-desc code { padding: 1px 5px; border-radius: 4px; background: color-mix(in srgb, var(--color-line) 50%, transparent); font-size: 12px; }
.kb-discovered { width: 100%; display: flex; flex-direction: column; gap: 8px; text-align: left; margin-top: 4px; }
.kb-discovered-head { font-size: 12px; font-weight: 600; color: var(--color-muted); }
.kb-vault-choice {
  width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 11px 14px; border: 1px solid var(--color-line); border-radius: 10px;
  background: color-mix(in srgb, var(--color-line) 16%, transparent); color: var(--color-ink);
  font: inherit; text-align: left; cursor: pointer; transition: border-color .15s, background .15s;
}
.kb-vault-choice:hover { border-color: var(--color-accent); background: var(--color-accent-soft); }
.kb-vault-choice-info { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.kb-vault-choice-info strong { font-size: 13.5px; font-weight: 600; }
.kb-vault-choice-info small { font-size: 11.5px; color: var(--color-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kb-vault-choice-act { flex: none; font-size: 12px; font-weight: 600; color: var(--color-accent); }
.kb-connect-actions { width: 100%; display: flex; flex-direction: column; align-items: center; gap: 8px; margin-top: 6px; }
.kb-connect-actions .el-button { display: inline-flex; align-items: center; gap: 6px; }
.kb-manual-row { width: 100%; display: flex; gap: 8px; }
.kb-connect-tip { margin: 4px 0 0; font-size: 12px; color: var(--color-muted); }

.kb-shell {
  display: flex;
  height: calc(100vh - 116px);
  min-height: 540px;
  gap: 10px;
  color: var(--color-ink);
}

.kb-left, .kb-right, .kb-main {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border: 1px solid var(--color-line);
  border-radius: var(--radius-card);
  background: var(--color-surface);
  overflow: hidden;
}
.kb-left { width: 256px; flex: none; }
.kb-right { width: 280px; flex: none; }
.kb-main { flex: 1; min-width: 0; }

.kb-vault-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 10px 10px 8px; border-bottom: 1px solid var(--color-line); }
.kb-vault-info { min-width: 0; display: flex; flex-direction: column; }
.kb-vault-info strong { font-size: 13.5px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kb-vault-info small { font-size: 11px; color: var(--color-muted); }
.kb-vault-actions { display: inline-flex; gap: 2px; flex: none; }
.kb-vault-actions button, .kb-icon-btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; border: 0; border-radius: 7px;
  background: transparent; color: var(--color-ink-2); cursor: pointer;
}
.kb-vault-actions button:hover, .kb-icon-btn:hover { background: var(--color-accent-soft); color: var(--color-accent-strong); }

.kb-vault-banner { display: flex; align-items: center; justify-content: space-between; padding: 4px 10px; background: var(--color-accent-soft); font-size: 11.5px; color: var(--color-accent-strong); }
.kb-vault-banner button { border: 0; background: none; color: inherit; font-weight: 600; text-decoration: underline; cursor: pointer; font-size: 11.5px; }

.kb-left-tabs, .kb-right-tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 3px; padding: 6px; border-bottom: 1px solid var(--color-line); }
.kb-left-tabs button, .kb-right-tabs button {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  height: 28px; border: 0; border-radius: 7px; background: transparent;
  color: var(--color-muted); font: inherit; font-size: 12px; cursor: pointer;
}
.kb-left-tabs button.active, .kb-right-tabs button.active { background: var(--color-accent-soft); color: var(--color-accent-strong); font-weight: 600; }

.kb-left-body, .kb-right-body { flex: 1; min-height: 0; overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 4px; }
.kb-left-foot { padding: 8px; border-top: 1px solid var(--color-line); }
.kb-graph-btn {
  width: 100%; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  height: 32px; border: 1px solid var(--color-line); border-radius: 8px;
  background: transparent; color: var(--color-ink-2); font: inherit; font-size: 12.5px; cursor: pointer;
}
.kb-graph-btn:hover { border-color: var(--color-accent-line); color: var(--color-accent-strong); background: var(--color-accent-soft); }

.kb-search-wrap { margin-bottom: 6px; }
.kb-side-empty { margin: 16px 8px; text-align: center; font-size: 12px; color: var(--color-muted); }
.kb-hit-card {
  width: 100%; text-align: left; display: flex; flex-direction: column; gap: 2px;
  padding: 7px 9px; border: 1px solid transparent; border-radius: 8px;
  background: color-mix(in srgb, var(--color-line) 24%, transparent); color: var(--color-ink);
  font: inherit; cursor: pointer;
}
.kb-hit-card:hover { border-color: var(--color-accent-line); }
.kb-hit-card.active { background: var(--color-accent-soft); border-color: var(--color-accent-line); }
.kb-hit-card strong { font-size: 12.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kb-hit-card small { font-size: 11px; color: var(--color-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.kb-tag-cloud { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 8px; }
.kb-tag-cloud button {
  border: 1px solid var(--color-line); background: transparent; color: var(--color-ink-2);
  border-radius: 999px; padding: 2px 9px; font: inherit; font-size: 12px; cursor: pointer;
}
.kb-tag-cloud button.active { border-color: var(--color-accent); background: var(--color-accent-soft); color: var(--color-accent-strong); font-weight: 600; }
.kb-tag-cloud button small { opacity: .65; margin-left: 2px; }
.kb-tag-notes { display: flex; flex-direction: column; gap: 5px; }

.kb-toolbar {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 6px 10px; border-bottom: 1px solid var(--color-line); flex: none;
}
.kb-toolbar-left, .kb-toolbar-right { display: flex; align-items: center; gap: 6px; min-width: 0; }
.kb-crumb { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kb-crumb.is-muted { color: var(--color-muted); font-weight: 400; }
.kb-save-state { font-size: 11.5px; color: var(--color-muted); white-space: nowrap; }
.kb-mode-seg { display: inline-flex; padding: 2px; border: 1px solid var(--color-line); border-radius: 7px; }
.kb-mode-seg button {
  display: inline-flex; align-items: center; justify-content: center;
  width: 26px; height: 24px; border: 0; border-radius: 5px;
  background: transparent; color: var(--color-muted); cursor: pointer;
}
.kb-mode-seg button.active { background: var(--color-accent-soft); color: var(--color-accent-strong); }

.kb-empty-stage { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; color: var(--color-muted); }

.kb-workspace { flex: 1; min-height: 0; display: grid; }
.kb-workspace.mode-edit { grid-template-columns: 1fr; }
.kb-workspace.mode-preview { grid-template-columns: 1fr; }
.kb-workspace.mode-split { grid-template-columns: 1fr 1fr; }

.kb-editor-pane { position: relative; display: flex; flex-direction: column; min-height: 0; border-right: 1px solid var(--color-line); }
.kb-workspace.mode-edit .kb-editor-pane { border-right: 0; }
.kb-textarea {
  flex: 1; width: 100%; height: 100%; border: 0 !important; outline: 0 !important; box-shadow: none !important; border-radius: 0 !important; resize: none;
  padding: 16px 20px; background: transparent; color: var(--color-ink);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 13.5px; line-height: 1.75;
}

.kb-wiki-pop {
  position: absolute; left: 20px; bottom: 16px; width: 290px; max-height: 240px; overflow-y: auto;
  border: 1px solid var(--color-line); border-radius: 10px; background: var(--color-surface);
  box-shadow: 0 10px 28px rgba(0, 0, 0, .14); padding: 6px; z-index: 10;
  display: flex; flex-direction: column; gap: 2px;
}
.kb-wiki-head { font-size: 11px; font-weight: 600; color: var(--color-muted); padding: 3px 8px 5px; }
.kb-wiki-empty { font-size: 12px; color: var(--color-muted); padding: 8px; margin: 0; }
.kb-wiki-pop button {
  text-align: left; border: 0; border-radius: 7px; padding: 6px 8px; background: transparent;
  color: var(--color-ink); display: flex; flex-direction: column; cursor: pointer; font: inherit;
}
.kb-wiki-pop button.active, .kb-wiki-pop button:hover { background: var(--color-accent-soft); color: var(--color-accent-strong); }
.kb-wiki-pop button strong { font-size: 12.5px; }
.kb-wiki-pop button small { font-size: 11px; color: var(--color-muted); }

.kb-preview {
  min-height: 0; overflow-y: auto; padding: 20px 26px 40px;
  font-size: 14.5px; line-height: 1.8; color: var(--color-ink);
}
.kb-preview :deep(h1) { font-size: 24px; margin: 0 0 14px; padding-bottom: 8px; border-bottom: 1px solid var(--color-line); }
.kb-preview :deep(h2) { font-size: 19px; margin: 22px 0 10px; }
.kb-preview :deep(h3) { font-size: 16px; margin: 18px 0 8px; }
.kb-preview :deep(h4) { font-size: 14.5px; margin: 14px 0 6px; }
.kb-preview :deep(p) { margin: 0 0 12px; }
.kb-preview :deep(ul), .kb-preview :deep(ol) { margin: 0 0 12px; padding-left: 22px; }
.kb-preview :deep(li.kb-task) { list-style: none; margin-left: -18px; display: flex; align-items: center; gap: 7px; }
.kb-preview :deep(blockquote) { margin: 0 0 12px; padding: 8px 14px; border-left: 3px solid var(--color-accent); background: color-mix(in srgb, var(--color-accent-soft) 35%, transparent); border-radius: 0 8px 8px 0; color: var(--color-ink-2); }
.kb-preview :deep(code) { padding: 1px 5px; border-radius: 5px; background: color-mix(in srgb, var(--color-line) 50%, transparent); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; }
.kb-preview :deep(pre.kb-code) { margin: 0 0 14px; padding: 12px 14px; border-radius: 10px; background: color-mix(in srgb, var(--color-line) 35%, transparent); overflow-x: auto; }
.kb-preview :deep(pre.kb-code code) { background: none; padding: 0; }
.kb-preview :deep(.kb-img) { max-width: 100%; border-radius: 8px; margin: 8px 0; display: block; }
.kb-preview :deep(.kb-wikilink) { color: var(--color-accent); font-weight: 600; text-decoration: none; border-bottom: 1px solid color-mix(in srgb, var(--color-accent) 45%, transparent); padding: 0 1px; }
.kb-preview :deep(.kb-wikilink.is-missing) { color: var(--color-muted); border-bottom-style: dashed; }
.kb-preview :deep(.kb-tag-pill) { display: inline-block; padding: 0 7px; border-radius: 999px; background: var(--color-accent-soft); color: var(--color-accent-strong); font-size: 12px; font-weight: 500; cursor: pointer; }
.kb-preview :deep(hr) { border: 0; border-top: 1px solid var(--color-line); margin: 16px 0; }

.kb-panel-sec { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; }
.kb-sec-head { display: flex; align-items: center; justify-content: space-between; font-size: 12px; font-weight: 600; color: var(--color-muted); }
.kb-sec-head button { border: 0; background: none; color: var(--color-accent); font: inherit; font-size: 11.5px; cursor: pointer; }

.kb-outline-row {
  text-align: left; border: 0; border-radius: 6px; padding: 5px 8px;
  background: transparent; color: var(--color-ink-2); font: inherit; font-size: 12.5px; cursor: pointer;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.kb-outline-row:hover { background: var(--color-accent-soft); color: var(--color-accent-strong); }

.kb-ai-box { display: flex; flex-direction: column; gap: 8px; }
.kb-ai-desc { margin: 0; font-size: 12px; color: var(--color-muted); line-height: 1.5; }
.kb-ai-warn { display: flex; align-items: center; justify-content: space-between; padding: 8px 10px; border-radius: 8px; background: color-mix(in srgb, var(--color-warning) 12%, transparent); font-size: 12px; }
.kb-ai-presets { display: flex; flex-wrap: wrap; gap: 5px; }
.kb-ai-presets button {
  border: 1px solid var(--color-line); border-radius: 999px; background: transparent;
  color: var(--color-ink-2); font: inherit; font-size: 11.5px; padding: 3px 9px; cursor: pointer;
}
.kb-ai-presets button:hover { border-color: var(--color-accent-line); color: var(--color-accent-strong); }
.kb-ai-reply { border: 1px solid var(--color-line); border-radius: 9px; padding: 8px 10px; background: color-mix(in srgb, var(--color-line) 18%, transparent); }
.kb-ai-reply-head { display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; font-weight: 600; color: var(--color-muted); margin-bottom: 6px; }
.kb-ai-reply-head button { display: inline-flex; align-items: center; gap: 3px; border: 0; background: none; color: var(--color-accent); font: inherit; cursor: pointer; }
.kb-ai-reply pre { margin: 0; white-space: pre-wrap; word-break: break-word; font: inherit; font-size: 12.5px; line-height: 1.65; }

@media (max-width: 1024px) {
  .kb-right { display: none; }
  .kb-workspace.mode-split { grid-template-columns: 1fr; }
}
</style>
