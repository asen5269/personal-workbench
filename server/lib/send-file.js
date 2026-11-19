// 把本机文件发给浏览器：支持 Range（视频拖动进度）和下载。图片、视频生成的结果文件都用它。
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'

const attachment = name => `attachment; filename*=UTF-8''${encodeURIComponent(name)}`

export async function sendFile(req, reply, path, { type, downloadName, missing = '文件已经不存在', headers = {} }) {
  let size
  try { size = (await stat(path)).size } catch { return reply.code(404).send({ error: missing }) }
  reply.header('Content-Type', type).header('Accept-Ranges', 'bytes').header('X-Content-Type-Options', 'nosniff')
  for (const [name, value] of Object.entries(headers)) reply.header(name, value)
  if (req.query?.download) reply.header('Content-Disposition', attachment(downloadName))
  if (!req.headers.range) return reply.header('Content-Length', size).send(createReadStream(path))
  const range = req.headers.range.match(/^bytes=(\d*)-(\d*)$/)
  if (!range || (!range[1] && !range[2])) return reply.code(416).header('Content-Range', `bytes */${size}`).send()
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
  const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1
  if (start > end || start >= size) return reply.code(416).header('Content-Range', `bytes */${size}`).send()
  return reply.code(206).header('Content-Range', `bytes ${start}-${end}/${size}`).header('Content-Length', end - start + 1).send(createReadStream(path, { start, end }))
}

// 按文件头判断图片格式；只认这三种，其他一律拒绝
export function sniffImage(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' }
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP') return { mime: 'image/webp', ext: 'webp' }
  return null
}

const SVG_START = /^(?:\uFEFF)?\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i
// 矢量图里不该有脚本和嵌入的外部内容；服务商说没有，这里再核对一遍，有就当成无效结果丢掉
const SVG_UNSAFE = /<(?:script|foreignObject|iframe|embed|object)[\s>/]|\son[a-z]+\s*=|javascript:/i

/** 生成结果允许的格式：位图（PNG / JPEG / WebP）、GIF 动图、SVG 矢量图。SVG 带脚本等不安全内容时 unsafe 为 true。 */
export function sniffResult(buffer) {
  const raster = sniffImage(buffer)
  if (raster) return raster
  const head = buffer.subarray(0, 6).toString('latin1')
  if (head === 'GIF87a' || head === 'GIF89a') return { mime: 'image/gif', ext: 'gif' }
  const text = buffer.subarray(0, 4096).toString('utf8')
  if (SVG_START.test(text)) return { mime: 'image/svg+xml', ext: 'svg', unsafe: SVG_UNSAFE.test(buffer.toString('utf8')) }
  return null
}

// SVG 文件被当作网页直接打开时也不能执行脚本、不能访问本站：用沙箱 + 禁止一切外部加载
export const SVG_HEADERS = { 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:" }
