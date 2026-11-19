// 把 fetch 抛出的网络错误整理成能看懂的中文：说明连的是哪个服务器、真正的原因是什么。
// Node 的 fetch 失败时只有一句 "fetch failed"，真正的原因（域名解析失败、连接被拒、证书不对、超时……）在 error.cause 里；
// 以前一律显示成“无法连接服务商”，用户和我们都看不出到底是地址写错、没网还是证书问题。
import { httpError } from './http-error.js'

const HINTS = {
  ENOTFOUND: '域名解析失败，请检查接口地址有没有写错，以及网络、DNS 是否正常',
  EAI_AGAIN: '域名解析失败（DNS 暂时不可用），请检查网络',
  ECONNREFUSED: '连接被拒绝，请检查接口地址和端口，以及服务有没有启动',
  ECONNRESET: '连接被对方中断，可能是网络不稳定、被代理或防火墙拦截，或接口地址的协议（http / https）写错了',
  EPIPE: '连接被对方中断，可能是网络不稳定或被代理、防火墙拦截',
  ETIMEDOUT: '连接超时，服务器没有响应，可能需要代理才能访问这个地址',
  UND_ERR_CONNECT_TIMEOUT: '连接超时，服务器没有响应，可能需要代理才能访问这个地址',
  UND_ERR_SOCKET: '连接被对方中断，可能是网络不稳定、被代理或防火墙拦截',
  UND_ERR_HEADERS_TIMEOUT: '服务器长时间没有响应',
  EHOSTUNREACH: '找不到到达这个服务器的网络路径，请检查网络',
  ENETUNREACH: '网络不可用，请检查网络连接',
  ERR_INVALID_URL: '接口地址无效',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'HTTPS 证书校验失败（证书链不完整或被代理替换）',
  SELF_SIGNED_CERT_IN_CHAIN: 'HTTPS 证书校验失败（自签名证书）',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'HTTPS 证书校验失败（自签名证书）',
  CERT_HAS_EXPIRED: 'HTTPS 证书已过期',
  ERR_TLS_CERT_ALTNAME_INVALID: 'HTTPS 证书和域名不匹配',
  ERR_SSL_WRONG_VERSION_NUMBER: '协议不匹配：这个地址不支持 https，请改成 http，或反过来',
}

/** 返回 { code, reason }：错误码和中文原因；认不出来的原样带上英文信息，方便定位。 */
export function describeNetworkError(error) {
  const cause = error?.cause
  const code = String(cause?.code || cause?.errors?.[0]?.code || error?.code || '')
  if (HINTS[code]) return { code, reason: HINTS[code] }
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return { code: error.name, reason: '等待服务器响应超时' }
  if (/bad port/i.test(String(cause?.message || error?.message))) return { code: 'BAD_PORT', reason: '接口地址里的端口是被禁止访问的端口（fetch 规范里的受限端口），请换一个端口' }
  // 请求头里的非法字符（比如 API Key 里混进了中文、换行或空格）会在发出请求前就抛 TypeError，不是网络问题
  if (error instanceof TypeError && /header|ByteString|Invalid character/i.test(error.message + String(cause?.message))) return { code: 'INVALID_HEADER', reason: '请求头里有非法字符，请检查 API Key 是否多复制了中文、换行或空格' }
  const detail = [code, cause?.message || error?.message].filter(Boolean).join(' ')
  return { code, reason: detail ? `${detail.slice(0, 160)}` : '未知网络错误' }
}

/** 构造“连不上服务商”的错误：带上目标主机和真正的原因。url 可以是字符串或 URL。 */
export function connectError(error, url) {
  let host = ''
  try { host = new URL(String(url)).host } catch {}
  const { reason } = describeNetworkError(error)
  return httpError(502, `无法连接服务商${host ? `（${host}）` : ''}：${reason}`)
}
