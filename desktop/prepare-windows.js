import { mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { root, preparePayload, nodeLicense } from './payload.js'
const out=join(root,'artifacts/desktop-payload')
if(process.platform!=='win32'||process.arch!=='x64')throw Error('此准备脚本仅支持 Windows x64')
preparePayload(out,{node:process.execPath,nodeName:'node.exe'})
mkdirSync(join(root,'src-tauri/icons'),{recursive:true})
if(!existsSync(join(root,'src-tauri/icons/icon.png')))await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" rx="52" fill="#618a6c"/><path d="M60 76h136v24h-56v76h65v24H51v-24h65v-76H60z" fill="white"/></svg>')).png().toFile(join(root,'src-tauri/icons/icon.png'))
await nodeLicense(out)
console.log('Windows resources prepared (no user database or library files included).')
