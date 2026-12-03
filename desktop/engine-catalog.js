// 为在线下载生成目录：artifacts/release/engines/*.wbpack → artifacts/release/engine-assets/
//   <id>-<platform>.wbpack   引擎包（硬链接，不额外占空间）
//   engines-<platform>.json  应用读取的目录（id、版本、大小、sha256）
// 然后把 engine-assets 里的文件上传到 GitHub Release（tag 固定为 engines），应用从
//   https://github.com/<repo>/releases/download/engines/engines-<platform>.json 读取。
// 每个平台各自生成并上传自己的目录文件；重复运行会合并，不会丢掉其他引擎的记录。
import { readdirSync, readFileSync, writeFileSync, mkdirSync, statSync, existsSync, linkSync, copyFileSync, rmSync, createReadStream } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const root = resolve(import.meta.dirname, '..')
const source = join(root, 'artifacts/release/engines'), output = join(root, 'artifacts/release/engine-assets')
const platform = `${process.platform}-${process.arch}`
if (!existsSync(source)) throw Error('没有找到引擎包目录：' + source + '（先运行 npm run desktop:engines）')

function manifestOf(pack) {
  const attempts = [['tar', ['-xOf', pack, 'manifest.json']]]
  if (process.platform === 'win32') attempts.push([join(process.env.USERPROFILE || '', 'scoop/apps/7zip/current/7z.exe'), ['e', '-so', pack, 'manifest.json']])
  for (const [command, args] of attempts) {
    try { return JSON.parse(execFileSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 20, stdio: ['ignore', 'pipe', 'ignore'] })) } catch {}
  }
  throw Error('读不出 manifest.json：' + pack)
}
async function sha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

mkdirSync(output, { recursive: true })
const catalogPath = join(output, `engines-${platform}.json`)
const old = existsSync(catalogPath) ? JSON.parse(readFileSync(catalogPath, 'utf8')).engines || [] : []
const wanted = process.argv.slice(2)
const entries = new Map(old.map(entry => [entry.id, entry]))
for (const name of readdirSync(source).filter(n => n.endsWith('.wbpack'))) {
  const pack = join(source, name), manifest = manifestOf(pack)
  if (manifest.format !== 'workbench-engine') throw Error(name + ' 不是引擎包')
  if (manifest.platform && manifest.platform !== platform) throw Error(`${name} 是 ${manifest.platform} 的引擎包，本机是 ${platform}`)
  if (wanted.length && !wanted.includes(manifest.id)) continue
  const file = `${manifest.id}-${platform}.wbpack`, target = join(output, file)
  rmSync(target, { force: true })
  try { linkSync(pack, target) } catch { copyFileSync(pack, target) }
  const size = statSync(target).size
  if (size >= 2 * 1024 ** 3) throw Error(`${file} 超过 GitHub Release 单文件 2GB 上限，需要拆分或换下载源`)
  entries.set(manifest.id, { id: manifest.id, version: String(manifest.version || ''), file, size, sha256: await sha256(target) })
  console.log(`${file}  ${(size / 1024 ** 2).toFixed(0)} MB  ${manifest.version || ''}`)
}
writeFileSync(catalogPath, JSON.stringify({ format: 'workbench-engine-catalog', formatVersion: 1, platform, updatedAt: new Date().toISOString(), engines: [...entries.values()] }, null, 2))
console.log(`\n目录：${catalogPath}\n上传（首次需创建 release）：\n  gh release create engines --repo asen5269/personal-workbench --title "转换引擎" --notes "在线下载用的转换引擎包，由应用自动读取，请勿删除" 2>/dev/null || true\n  gh release upload engines "${output}"/*${platform}* --clobber --repo asen5269/personal-workbench`)
