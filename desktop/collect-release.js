// 把安装包复制到 artifacts/release，与 engines/*.wbpack 组成离线发布目录：
//   Windows：磨坊工作台_x.y.z_x64-setup.exe     macOS：磨坊工作台_x.y.z_aarch64.dmg
//   engines/<id>.wbpack（可只分发需要的引擎包）
import { readdirSync, copyFileSync, mkdirSync, statSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
const root = resolve(import.meta.dirname, '..')
const bundle = join(root, 'src-tauri/target/release/bundle'), release = join(root, 'artifacts/release')
const kinds = { nsis: '.exe', dmg: '.dmg' }
mkdirSync(release, { recursive: true })
const installers = Object.entries(kinds).flatMap(([dir, ext]) => existsSync(join(bundle, dir)) ? readdirSync(join(bundle, dir)).filter(name => name.endsWith(ext)).map(name => join(bundle, dir, name)) : [])
if (!installers.length) throw Error('没有找到安装包：' + bundle)
const mb = path => (statSync(path).size / 1024 ** 2).toFixed(0) + ' MB'
for (const path of installers) { const name = path.split(/[\\/]/).pop(); copyFileSync(path, join(release, name)); console.log(name.padEnd(40), mb(path)) }
const engines = join(release, 'engines')
if (existsSync(engines)) for (const name of readdirSync(engines)) console.log(('engines/' + name).padEnd(40), mb(join(engines, name)))
else console.log('尚未生成引擎包（Windows：npm run desktop:engines）')
