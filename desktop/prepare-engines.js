// 把转换引擎打成独立的离线引擎包 artifacts/release/engines/<id>.wbpack。
// 用法：node desktop/prepare-engines.js [office media pandoc pdf-word asr]（缺省全部）
// 引擎包根目录为 manifest.json + 引擎文件，由 server/lib/engines.js 识别：
//   Windows：7z 归档，引擎取自 Scoop；
//   macOS：tar.xz 归档（保留符号链接与签名），引擎取自 artifacts/engine-sources 下的官方安装包和 Homebrew FFmpeg。
import { readdirSync, copyFileSync, statSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
const root = resolve(import.meta.dirname, '..')
const platform = `${process.platform}-${process.arch}`
if (!['win32-x64', 'darwin-arm64', 'darwin-x64'].includes(platform)) throw Error('此准备脚本仅支持 Windows x64 和 macOS')
const stageRoot = join(root, 'artifacts/desktop-engines'), output = join(root, 'artifacts/release/engines')
const run = (command, args, options = {}) => execFileSync(command, args, { encoding: 'utf8', ...options })

// skip：相对引擎根目录、不进包的路径（小写比较）
const copy = (from, to, skip = [], base = from) => {
  if (!existsSync(from)) throw Error('缺少打包依赖：' + from)
  const relative = from.slice(base.length + 1).replaceAll('\\', '/').toLowerCase()
  if (relative && skip.some(path => relative === path || relative.startsWith(path + '/'))) return
  if (statSync(from).isFile()) { mkdirSync(resolve(to, '..'), { recursive: true }); copyFileSync(from, to) }
  else { mkdirSync(to, { recursive: true }); for (const name of readdirSync(from)) copy(join(from, name), join(to, name), skip, base) }
}


// 语音转文字：模型与平台无关，从 artifacts/asr-models 只拷运行要用的量化模型和配置
const ASR_MODEL_FILES = ['model_quant.onnx', 'model_eb_quant.onnx', 'config.yaml', 'am.mvn', 'tokens.json', 'seg_dict', 'configuration.json']
function copyAsrModels(dir) {
  const models = join(root, 'artifacts/asr-models')
  for (const name of ['seaco', 'vad', 'punc']) for (const file of ASR_MODEL_FILES) if (existsSync(join(models, name, file))) copy(join(models, name, file), join(dir, 'models', name, file))
  if (existsSync(join(models, 'speaker', 'campplus.onnx'))) copy(join(models, 'speaker', 'campplus.onnx'), join(dir, 'models', 'speaker', 'campplus.onnx'))
  for (const name of ['seaco', 'vad', 'punc']) if (!existsSync(join(dir, 'models', name, 'model_quant.onnx'))) throw Error('缺少 ASR 模型：' + join(models, name))
}
function installAsr(python, dir) {
  const pip = ['-I', '-m', 'pip', 'install', '--disable-pip-version-check', '--no-warn-script-location', '--only-binary', ':all:', '--no-binary', 'jieba']
  run(python, [...pip, '-r', join(root, 'server/python/requirements-asr.lock.txt')], { stdio: 'inherit' })
  run(python, [...pip, '--no-deps', 'funasr-onnx==0.4.9'], { stdio: 'inherit' })
  copyAsrModels(dir)
  run(python, ['-I', '-c', 'import sys,types;sys.modules["librosa"]=types.ModuleType("librosa");import funasr_onnx'])
}

function windowsBuilders() {
  const scoop = join(process.env.USERPROFILE, 'scoop/apps')
  const scoopVersion = app => { try { return JSON.parse(readFileSync(join(scoop, app, 'current/manifest.json'), 'utf8')).version || '' } catch { return '' } }
  return {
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
    asr(dir) {
      // 需要先在 .venv-asr 装好 requirements-asr.lock.txt 与 funasr-onnx；与 pdf-word 一样携带完整运行时
      const venv = readFileSync(join(root, '.venv-asr/pyvenv.cfg'), 'utf8')
      const pythonHome = venv.match(/^home\s*=\s*(.+)$/m)?.[1].trim()
      copy(pythonHome, dir, ['lib/site-packages', 'doc', 'tcl', 'lib/tkinter', 'lib/idlelib', 'lib/test', 'lib/ensurepip', 'scripts'])
      copy(join(root, '.venv-asr/Lib/site-packages'), join(dir, 'Lib/site-packages'), ['pip', 'setuptools'])
      installAsr(join(dir, 'python.exe'), dir)
      return { version: 'SeACo-Paraformer ONNX · funasr-onnx 0.4.9' }
    },
  }
}

function macBuilders() {
  const sources = join(root, 'artifacts/engine-sources')
  // 取 sources 下匹配的最新文件，例如 LibreOffice_26.8.2_MacOS_aarch64.dmg
  const source = (pattern, hint) => {
    const name = existsSync(sources) && readdirSync(sources).filter(n => pattern.test(n)).sort().pop()
    if (!name) throw Error(`缺少 ${hint}，请下载到 ${sources}`)
    return { path: join(sources, name), match: name.match(pattern) }
  }
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  const sign = dir => {
    // 改写过加载路径的 Mach-O 必须重新签名（Apple Silicon 不允许运行无签名代码）
    const files = run('find', [dir, '-type', 'f', '(', '-perm', '+111', '-o', '-name', '*.dylib', '-o', '-name', '*.so', ')']).trim().split('\n').filter(Boolean)
    for (const file of files) if (/Mach-O/.test(run('file', ['-b', file]))) run('codesign', ['--force', '--sign', '-', file])
  }
  return {
    office(dir) {
      const { path, match } = source(new RegExp(`^LibreOffice_([\\d.]+)_MacOS_${arch}\\.dmg$`), 'LibreOffice 官方 dmg')
      const mount = mkdtempSync(join(tmpdir(), 'wb-lo-'))
      run('hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount, path])
      try {
        mkdirSync(dir, { recursive: true })
        // ditto 保留符号链接、扩展属性和官方签名
        run('ditto', [join(mount, 'LibreOffice.app'), join(dir, 'LibreOffice.app')])
      } finally { run('hdiutil', ['detach', mount, '-force']) }
      return { version: match[1] }
    },
    media(dir) {
      // Homebrew FFmpeg 依赖大量动态库：一并复制进 libs/ 并把加载路径改为相对可执行文件
      const prefix = run('brew', ['--prefix', 'ffmpeg']).trim()
      mkdirSync(dir, { recursive: true })
      for (const name of ['ffmpeg', 'ffprobe']) { copyFileSync(join(prefix, 'bin', name), join(dir, name)); run('chmod', ['u+w', join(dir, name)]) }
      run('dylibbundler', ['-cd', '-of', '-b', '-x', join(dir, 'ffmpeg'), '-x', join(dir, 'ffprobe'), '-d', join(dir, 'libs'), '-p', '@executable_path/libs/'], { stdio: 'pipe' })
      sign(dir)
      const leftover = run('otool', ['-L', join(dir, 'ffmpeg'), ...readdirSync(join(dir, 'libs')).map(n => join(dir, 'libs', n))]).split('\n').filter(l => /\/(opt\/homebrew|usr\/local)\//.test(l))
      if (leftover.length) throw Error('仍依赖 Homebrew 路径：\n' + leftover.join('\n'))
      const license = ['LICENSE.md', 'COPYING.GPLv3', 'COPYING.LGPLv2.1'].map(n => join(prefix, n)).find(existsSync)
      if (license) copyFileSync(license, join(dir, 'LICENSE'))
      return { version: run(join(dir, 'ffmpeg'), ['-version']).match(/ffmpeg version (\S+)/)?.[1] || '' }
    },
    pandoc(dir) {
      const { path, match } = source(new RegExp(`^pandoc-([\\d.]+)-${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-macOS\\.zip$`), 'Pandoc 官方 macOS zip')
      const temp = mkdtempSync(join(tmpdir(), 'wb-pandoc-'))
      try {
        run('ditto', ['-x', '-k', path, temp])
        const bin = run('find', [temp, '-type', 'f', '-name', 'pandoc', '-path', '*/bin/*']).trim().split('\n')[0]
        if (!bin) throw Error('Pandoc 压缩包中没有找到 bin/pandoc')
        mkdirSync(dir, { recursive: true })
        copyFileSync(bin, join(dir, 'pandoc'))
        run('chmod', ['755', join(dir, 'pandoc')])
      } finally { rmSync(temp, { recursive: true, force: true }) }
      return { version: match[1] }
    },
    'pdf-word'(dir) {
      // python-build-standalone：可重定位的完整 CPython，再按锁定版本安装 PDF 依赖
      const { path, match } = source(new RegExp(`^cpython-([\\d.]+)-${arch}-apple-darwin-install_only\\.tar\\.gz$`), 'python-build-standalone 的 install_only 包')
      mkdirSync(dir, { recursive: true })
      run('tar', ['-xzf', path, '-C', dir, '--strip-components', '1'])
      const python = join(dir, 'bin/python3')
      run(python, ['-I', '-m', 'pip', 'install', '--disable-pip-version-check', '--no-warn-script-location', '--only-binary', ':all:', '-r', join(root, 'server/python/requirements-pdf.lock.txt')], { stdio: 'inherit' })
      run(python, ['-I', '-c', 'import pdf2docx, pymupdf'])
      const lib = join(dir, 'lib', readdirSync(join(dir, 'lib')).find(n => /^python3\.\d+$/.test(n)))
      for (const junk of ['test', 'idlelib', 'tkinter', 'turtledemo', 'ensurepip']) rmSync(join(lib, junk), { recursive: true, force: true })
      for (const junk of ['include', 'share']) rmSync(join(dir, junk), { recursive: true, force: true })
      for (const name of readdirSync(join(dir, 'lib'))) if (/^(libtcl|libtk|tcl|tk|itcl|thread)/i.test(name)) rmSync(join(dir, 'lib', name), { recursive: true, force: true })
      run('find', [dir, '-name', '__pycache__', '-type', 'd', '-prune', '-exec', 'rm', '-rf', '{}', '+'])
      return { version: 'Python ' + match[1] }
    },
    asr(dir) {
      const { path } = source(new RegExp(`^cpython-([\\d.]+)-${arch}-apple-darwin-install_only\\.tar\\.gz$`), 'python-build-standalone 的 install_only 包')
      mkdirSync(dir, { recursive: true })
      run('tar', ['-xzf', path, '-C', dir, '--strip-components', '1'])
      installAsr(join(dir, 'bin/python3'), dir)
      const lib = join(dir, 'lib', readdirSync(join(dir, 'lib')).find(n => /^python3\.\d+$/.test(n)))
      for (const junk of ['test', 'idlelib', 'tkinter', 'turtledemo', 'ensurepip']) rmSync(join(lib, junk), { recursive: true, force: true })
      for (const junk of ['include', 'share']) rmSync(join(dir, junk), { recursive: true, force: true })
      for (const name of readdirSync(join(dir, 'lib'))) if (/^(libtcl|libtk|tcl|tk|itcl|thread)/i.test(name)) rmSync(join(dir, 'lib', name), { recursive: true, force: true })
      run('find', [dir, '-name', '__pycache__', '-type', 'd', '-prune', '-exec', 'rm', '-rf', '{}', '+'])
      return { version: 'SeACo-Paraformer ONNX · funasr-onnx 0.4.9' }
    },
  }
}

const builders = process.platform === 'win32' ? windowsBuilders() : macBuilders()
const ids = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(builders)
mkdirSync(output, { recursive: true })
for (const id of ids) {
  if (!builders[id]) throw Error('未知引擎：' + id)
  const dir = join(stageRoot, id), pack = join(output, id + '.wbpack')
  rmSync(dir, { recursive: true, force: true })
  console.log(`Staging ${id}…`)
  const info = builders[id](dir)
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ format: 'workbench-engine', formatVersion: 1, id, platform, builtAt: new Date().toISOString(), ...info }, null, 2))
  rmSync(pack, { force: true })
  if (process.platform === 'win32') execFileSync(join(process.env.USERPROFILE, 'scoop/apps/7zip/current/7z.exe'), ['a', '-t7z', '-mx=7', '-mmt=on', pack, '.\\*'], { cwd: dir, stdio: 'inherit' })
  else execFileSync('tar', ['-c', '--xz', '--options', 'xz:threads=0', '-f', pack, '-C', dir, 'manifest.json', ...readdirSync(dir).filter(n => n !== 'manifest.json')], { stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' } })
  console.log(`${id}.wbpack ${(statSync(pack).size / 1024 ** 2).toFixed(0)} MB (${info.version})`)
}
console.log('Engine packs written to ' + output)
