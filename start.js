import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'

const server = spawn(process.execPath, ['server/index.js'], { stdio: 'inherit' })
let vite = null
let stopped = false

const stop = () => {
  if (stopped) return
  stopped = true
  server.kill()
  vite?.kill()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
server.on('exit', () => {
  stopped = true
  vite?.kill()
  process.exit()
})

// 等后端端口 3001 就绪后再起 Vite，避免桌面端/浏览器在后端加载期间请求 /api 拿到代理空 500 响应
function waitForPort(port, host, timeoutMs = 15000) {
  return new Promise(resolve => {
    const deadline = Date.now() + timeoutMs
    const probe = () => {
      if (stopped || Date.now() >= deadline) return resolve()
      const socket = createConnection({ port, host })
      socket.once('connect', () => { socket.destroy(); resolve() })
      socket.once('error', () => { socket.destroy(); setTimeout(probe, 100) })
    }
    probe()
  })
}

await waitForPort(3001, '127.0.0.1')
if (!stopped) {
  vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5173', '--strictPort'], { stdio: 'inherit' })
  vite.on('exit', () => { server.kill(); process.exit() })
}
