// 主密码加密：PBKDF2-SHA256 从主密码派生 AES-GCM 密钥，只在浏览器里加解密。
// 密文格式 enc:v1:<iv base64>:<密文 base64>，服务端只认这个格式，不接触明文和主密码。

export const PREFIX = 'enc:v1:'
const CHECK = 'workbench-vault'
const ITERATIONS = 600000
const encoder = new TextEncoder(), decoder = new TextDecoder()

export const isSealed = value => typeof value === 'string' && value.startsWith(PREFIX)

function toBase64(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}
const fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0))

async function deriveKey(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: fromBase64(salt), iterations, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

export async function seal(key, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(text)))
  return `${PREFIX}${toBase64(iv)}:${toBase64(data)}`
}

export async function unseal(key, value) {
  if (!isSealed(value)) return value
  const [iv, data] = value.slice(PREFIX.length).split(':')
  return decoder.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(iv) }, key, fromBase64(data)))
}

export async function createVault(password) {
  const salt = toBase64(crypto.getRandomValues(new Uint8Array(16)))
  const key = await deriveKey(password, salt, ITERATIONS)
  return { key, vault: { v: 1, salt, iterations: ITERATIONS, check: await seal(key, CHECK) } }
}

export async function openVault(vault, password) {
  const key = await deriveKey(password, vault.salt, vault.iterations)
  let check
  try { check = await unseal(key, vault.check) } catch { check = null }
  if (check !== CHECK) throw Error('主密码不正确')
  return key
}
