// macOS 核心 payload：放进 .app/Contents/Resources/payload，不压缩、无需安装时解压。
// 只保留本机架构：Node 用 lipo 瘦身，原生模块删掉其他平台的预编译文件。
import { readdirSync, rmSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { root, preparePayload, nodeLicense } from './payload.js'
if(process.platform!=='darwin')throw Error('此准备脚本仅支持 macOS')
const arch=process.arch, out=join(root,'artifacts/desktop-payload-macos')
preparePayload(out,{node:process.execPath,nodeName:'node'})
const node=join(out,'node')
const archs=execFileSync('lipo',['-archs',node],{encoding:'utf8'}).trim().split(/\s+/)
const lipoArch=arch==='x64'?'x86_64':'arm64'
if(archs.length>1)execFileSync('lipo',[node,'-thin',lipoArch,'-output',node])
// 去掉其他平台的预编译二进制
const own=`darwin-${arch}`
const prune=dir=>{if(!existsSync(dir))return;for(const name of readdirSync(dir)){const path=join(dir,name);if(/^(win32|linux|linuxmusl|freebsd|openbsd|android|darwin)[-_]/.test(name)&&!name.startsWith(own))rmSync(path,{recursive:true,force:true});else if(statSync(path).isDirectory())prune(path)}}
prune(join(out,'node_modules'))
// Gatekeeper：去掉下载隔离属性，并对 Node 和原生模块做 ad-hoc 签名，Apple Silicon 必须签名才能运行
execFileSync('xattr',['-cr',out])
const binaries=execFileSync('find',[out,'-type','f','(','-name','*.node','-o','-name','*.dylib','-o','-path',node,')'],{encoding:'utf8'}).trim().split('\n').filter(Boolean)
for(const file of binaries)execFileSync('codesign',['--force','--sign','-',file])
await nodeLicense(out)
const size=Number(execFileSync('du',['-sk',out],{encoding:'utf8'}).split('\t')[0])
console.log(`macOS ${arch} payload prepared: ${(size/1024).toFixed(0)} MB, ${binaries.length} native binaries signed.`)
