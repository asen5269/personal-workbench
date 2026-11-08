// 把转换引擎打成独立的离线引擎包 artifacts/release/engines/<id>.wbpack。
// 用法：node desktop/prepare-engines.js [office media pandoc pdf-word]（缺省全部）
// 引擎包是 7z 归档，根目录为 manifest.json + 引擎文件，由 server/lib/engines.js 识别。
import { readdirSync, copyFileSync, statSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
const root = resolve(import.meta.dirname, '..')
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('此准备脚本仅支持 Windows x64')
const scoop = join(process.env.USERPROFILE, 'scoop/apps')
const sevenZip = join(scoop, '7zip/current/7z.exe')
const stageRoot = join(root, 'artifacts/desktop-engines'), output = join(root, 'artifacts/release/engines')

// skip：相对引擎根目录、不进包的路径（小写比较）
const copy = (from, to, skip = [], base = from) => {
  if (!existsSync(from)) throw Error('缺少打包依赖：' + from)
  const relative = from.slice(base.length + 1).replaceAll('\\', '/').toLowerCase()
  if (relative && skip.some(path => relative === path || relative.startsWith(path + '/'))) return
  if (statSync(from).isFile()) { mkdirSync(resolve(to, '..'), { recursive: true }); copyFileSync(from, to) }
  else { mkdirSync(to, { recursive: true }); for (const name of readdirSync(from)) copy(join(from, name), join(to, name), skip, base) }
}
const scoopVersion = app => { try { return JSON.parse(readFileSync(join(scoop, app, 'current/manifest.json'), 'utf8')).version || '' } catch { return '' } }

const builders = {
  office(dir) {
    // 去掉帮助和说明文档，其余保持完整，避免转换缺组件
    copy(join(scoop, 'libreoffice/current/LibreOffice'), dir, ['help', 'readmes'])
    return { version: scoopVersion('libreoffice') }
  },
  media(dir) {
    for (const name of ['ffmpeg.exe', 'ffprobe.exe']) copy(join(scoop, 'ffmpeg/current/bin', name), join(dir, name))
    copy(join(scoop, 'ffmpeg/current/LICENSE'), join(dir, 'LICENSE'))
    return { version: scoopVersion('ffmpeg') }
  },
  pandoc(dir) {
    copy(join(scoop, 'pandoc/current/pandoc.exe'), join(dir, 'pandoc.exe'))
    copy(join(scoop, 'pandoc/current/COPYING.rtf'), join(dir, 'COPYING.rtf'))
    return { version: scoopVersion('pandoc') }
  },
  'pdf-word'(dir) {
    // venv 启动器依赖原机器路径，改为携带对应的完整 Python 运行时 + site-packages
    const venv = readFileSync(join(root, '.venv-pdf/pyvenv.cfg'), 'utf8')
    const pythonHome = venv.match(/^home\s*=\s*(.+)$/m)?.[1].trim()
    const version = venv.match(/^version(?:_info)?\s*=\s*(.+)$/m)?.[1].trim() || ''
    copy(pythonHome, dir, ['lib/site-packages', 'doc', 'tcl', 'lib/tkinter', 'lib/idlelib', 'lib/test', 'lib/ensurepip', 'scripts'])
    copy(join(root, '.venv-pdf/Lib/site-packages'), join(dir, 'Lib/site-packages'), ['pip', 'setuptools'])
    return { version: 'Python ' + version }
  },
}

const ids = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(builders)
mkdirSync(output, { recursive: true })
for (const id of ids) {
  if (!builders[id]) throw Error('未知引擎：' + id)
  const dir = join(stageRoot, id), pack = join(output, id + '.wbpack')
  rmSync(dir, { recursive: true, force: true })
  console.log(`Staging ${id}…`)
  const info = builders[id](dir)
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'workbench-engine', formatVersion: 1, id, platform: 'win32-x64', builtAt: new Date().toISOString(), ...info }, null, 2))
  rmSync(pack, { force: true })
  execFileSync(sevenZip, ['a', '-t7z', '-mx=7', '-mmt=on', pack, '.\\*'], { cwd: dir, stdio: 'inherit' })
  console.log(`${id}.wbpack ${(statSync(pack).size / 1024 ** 2).toFixed(0)} MB`)
}
console.log('Engine packs written to ' + output)
