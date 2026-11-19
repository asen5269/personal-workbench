import { reactive } from 'vue'
import { createVault, openVault, seal, unseal, isSealed } from '../utils/vault.js'
import { secretFields } from '../utils/record-fields.js'

// 信息管理密码加密的状态。解锁后的密钥只放在内存里（不可导出），闲置一段时间或手动锁定后丢弃。

const IDLE = 10 * 60 * 1000

export const vault = reactive({ loaded: false, meta: null, unlocked: false })
let key = null, idleTimer

async function api(url, options) {
  const response = await fetch(url, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Error(data.error || '操作失败')
  return data
}

export async function loadVault() {
  const { vault: meta } = await api('/api/vault')
  if (vault.meta?.check !== meta?.check) lock()
  vault.meta = meta
  vault.loaded = true
  if (!meta) lock()
  return meta
}

function touch() {
  clearTimeout(idleTimer)
  if (key) idleTimer = setTimeout(lock, IDLE)
}
if (typeof window !== 'undefined') {
  let last = 0
  const active = () => { const now = Date.now(); if (key && now - last > 5000) { last = now; touch() } }
  window.addEventListener('pointerdown', active, { passive: true })
  window.addEventListener('keydown', active, { passive: true })
}

export function lock() {
  key = null
  vault.unlocked = false
  clearTimeout(idleTimer)
}

export async function unlock(password) {
  if (!vault.meta) await loadVault()
  if (!vault.meta) throw Error('还没有设置主密码')
  key = await openVault(vault.meta, password)
  vault.unlocked = true
  touch()
}

/** 解密一个字段；未加密的值原样返回。锁定时抛错。 */
export async function reveal(value) {
  if (!isSealed(value)) return value || ''
  if (!key) throw Error('请先解锁密码')
  touch()
  try { return await unseal(key, value) } catch { throw Error('密码解密失败，可能是用其他主密码加密的') }
}

/** 保存前加密一个字段：开启加密时把明文变成密文，已是密文的保持不变。 */
export async function protect(value) {
  if (!value || isSealed(value) || !vault.meta) return value || ''
  if (!key) throw Error('请先解锁密码')
  touch()
  return seal(key, value)
}

/** 有多少条记录的密码还是明文保存的 */
export function plainCount(entries) {
  return entries.filter(entry => secretFields(entry).some(f => f.value && !isSealed(f.value))).length
}

async function rewrite(nextKey, nextMeta, decode) {
  const previousCheck = vault.meta?.check ?? null
  const [entries, identities] = await Promise.all([api('/api/entries'), api('/api/customer-identities')])
  const customerIdentities = await Promise.all(identities.map(async ({ id, identity }) => ({
    id, previous: identity, identity: await seal(nextKey, await decode(identity, { name: '客户身份证号' })),
  })))
  const payload = []
  for (const entry of entries) {
    const fields = secretFields(entry).filter(f => f.value)
    if (!fields.length) continue
    const secrets = {}
    for (const f of fields) secrets[f.id] = await seal(nextKey, await decode(f.value, entry))
    payload.push({ id: entry.id, secrets })
  }
  await api('/api/vault', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vault: nextMeta, entries: payload, previousCheck, customerIdentities }) })
  key = nextKey
  vault.meta = nextMeta
  vault.unlocked = true
  touch()
  return payload.length
}

/** 第一次设置主密码：把现有明文密码全部加密。 */
export async function setupVault(password) {
  if ((await loadVault())) throw Error('已经设置过主密码')
  const created = await createVault(password)
  return rewrite(created.key, created.vault, async value => {
    if (isSealed(value)) throw Error('发现无法识别的密文，请先从备份恢复')
    return value
  })
}

/** 更换主密码：用旧密码解密，再用新密码重新加密。 */
export async function changeVaultPassword(current, password) {
  const meta = await loadVault()
  if (!meta) throw Error('还没有设置主密码')
  const oldKey = await openVault(meta, current)
  const created = await createVault(password)
  return rewrite(created.key, created.vault, async (value, entry) => {
    if (!isSealed(value)) return value
    try { return await unseal(oldKey, value) } catch { throw Error(`「${entry.name}」的密码无法用当前主密码解开`) }
  })
}
