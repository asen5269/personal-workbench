// 本机服务只接受来自本机页面的请求，拒绝其他网站通过浏览器跨站调用本地接口。
// 没有 Origin 头的请求（curl、测试、同源 GET）不受影响。
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** 请求来源不可信时返回错误提示，否则返回 null。 */
export function foreignOriginError(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return '不允许跨站访问本地接口'
  const header = req.headers.origin
  if (!header) return null
  try {
    const origin = new URL(header)
    if (['http:', 'https:'].includes(origin.protocol) && LOCAL_HOSTS.has(origin.hostname)) return null
  } catch {}
  return '来源无效'
}
