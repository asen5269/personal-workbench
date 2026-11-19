// 桌面版核心 payload（前端 dist + 后端 + 生产依赖 + Node），Windows 与 macOS 共用。
// 后端直接 import 的 src/ 下文件会被自动收集，新增共享文件时无需改这里。
import { readdirSync, copyFileSync, statSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { join, resolve, dirname, relative } from 'node:path'
import { prepareDependencies } from './prepare-dependencies.js'

export const root = resolve(import.meta.dirname, '..')

export function copy(from, to) {
  if (!existsSync(from)) throw Error('缺少打包依赖：' + from)
  if (statSync(from).isFile()) { mkdirSync(dirname(to), { recursive: true }); copyFileSync(from, to) }
  else { mkdirSync(to, { recursive: true }); for (const name of readdirSync(from)) copy(join(from, name), join(to, name)) }
}

const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)])

// 从打进安装包的后台代码（server/index.js、server/lib）出发，收集被 import 的 src/ 文件（含它们之间的相对引用）。
// 不扫整个 server/：开发时的数据目录 server/data 里有发布引擎的 Python 环境等第三方 JS，不是后台代码
function sharedSources() {
  const found = new Set(), queue = [join(root, 'server/index.js'), ...walk(join(root, 'server/lib'))].filter(p => p.endsWith('.js'))
  const src = join(root, 'src') + '/'
  while (queue.length) {
    const file = queue.pop()
    for (const [, spec] of readFileSync(file, 'utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = resolve(dirname(file), spec)
      if (!target.startsWith(src) || found.has(target)) continue
      found.add(target)
      if (target.endsWith('.js')) queue.push(target)
    }
  }
  return [...found]
}

// 运行时用不到的文件：类型声明、source map、Markdown 文档、原生模块源码。
// 不按 doc/test 之类的目录名删：有的包把运行代码放在同名目录里（如 yaml 的 dist/doc）。
const junkFile = /(\.d\.[cm]?ts|\.map|\.md|\.markdown|\.tsbuildinfo)$/i
const junkDir = new Set(['__tests__', '.github'])
function pruneModules(dir, depth = 0) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && depth > 0 && junkDir.has(entry.name.toLowerCase())) rmSync(path, { recursive: true, force: true })
      else pruneModules(path, entry.name === 'node_modules' ? 0 : depth + 1)
    } else if (junkFile.test(entry.name)) rmSync(path, { force: true })
  }
  // better-sqlite3 已有预编译 .node，SQLite 源码和编译脚本不需要
  for (const name of ['deps', 'src']) rmSync(join(dir, 'better-sqlite3', name), { recursive: true, force: true })
}

export function preparePayload(out, { node, nodeName }) {
  if (!existsSync(join(root, 'dist/index.html'))) throw Error('请先运行 npm run build')
  for (const name of ['dist', 'desktop', 'server', 'src', 'engines']) rmSync(join(out, name), { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  for (const name of readdirSync(join(root, 'dist'))) if (!['site-icons', 'toolbox-images'].includes(name)) copy(join(root, 'dist', name), join(out, 'dist', name))
  copy(join(root, 'desktop'), join(out, 'desktop'))
  copy(join(root, 'server/lib'), join(out, 'server/lib'))
  copy(join(root, 'server/python'), join(out, 'server/python'))
  copy(join(root, 'server/index.js'), join(out, 'server/index.js'))
  for (const file of sharedSources()) copy(file, join(out, relative(root, file)))
  copy(node, join(out, nodeName))
  writeFileSync(join(out, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  prepareDependencies(out)
  pruneModules(join(out, 'node_modules'))
  // 转换引擎不进核心包，由 desktop/prepare-engines.js 单独打成 .wbpack 离线引擎包
}

export async function nodeLicense(out) {
  if (existsSync(join(out, 'NODE-LICENSE.txt'))) return
  const response = await fetch(`https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE`)
  if (!response.ok) throw Error('Node 许可证下载失败')
  writeFileSync(join(out, 'NODE-LICENSE.txt'), await response.text())
}
