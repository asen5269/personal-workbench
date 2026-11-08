import { join, delimiter } from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
// payload = 安装目录\payload；引擎由 server/lib/engines.js 在以下位置查找：
//   数据目录\engines\<id>（设置页导入） > payload\engines\<id>（安装时勾选）
const root=fileURLToPath(new URL('../',import.meta.url))
process.env.WORKBENCH_BUNDLED_ENGINES=join(root,'engines')
process.env.WORKBENCH_7Z||=join(root,'..','unpack','7z.exe')
// 安装程序记录的引擎包来源目录（安装包旁边的 engines 文件夹），设置页会扫描这里
let packDirs=[]
try{packDirs=readFileSync(join(root,'engine-packs.txt'),'utf8').split(/\r?\n/).map(s=>s.trim()).filter(Boolean)}catch{}
process.env.WORKBENCH_PACK_DIRS=[process.env.WORKBENCH_PACK_DIRS,...packDirs,join(root,'..','engines')].filter(Boolean).join(delimiter)
await import('../server/index.js')
