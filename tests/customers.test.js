import assert from 'node:assert/strict'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import Fastify from 'fastify'
import { registerSettings } from '../server/lib/backup.js'
import { registerCustomers } from '../server/lib/customers.js'
import { registerEntries } from '../server/lib/entries.js'
import { createVault, seal, unseal } from '../src/utils/vault.js'

test('customer contacts, duplicate override, tag rename, and identity rotation', async t => {
  const db = new Database(':memory:')
  const app = Fastify()
  t.after(async () => { await app.close(); db.close() })
  const settings = registerSettings(db)
  registerCustomers(app, db, settings)
  registerEntries(app, db, settings)
  const send = (method, url, payload) => app.inject({ method, url, payload })
  const tag = (await send('POST', '/api/customer-tags', { name: '公司' })).json()
  const customer = { name: '联系人', phones: ['+86 138-0013-8000'], wechats: [
    { account: 'Example', qr: 'data:image/png;base64,AAAA' },
  ], tagIds: [tag.id] }
  assert.equal((await send('POST', '/api/customers', { ...customer, identity: 'plaintext' })).statusCode, 400)

  const original = await createVault('first password')
  settings.set('vault', original.vault)
  const identity = await seal(original.key, '123456789')
  const created = await send('POST', '/api/customers', { ...customer, identity, vaultCheck: original.vault.check })
  assert.equal(created.statusCode, 200)
  const { id } = created.json()
  const duplicate = { name: '', phones: ['13800138000'], wechats: [] }
  const conflict = await send('POST', '/api/customers', duplicate)
  assert.equal(conflict.statusCode, 409)
  assert.equal(conflict.json().duplicates[0].id, id)
  assert.equal((await send('POST', '/api/customers', { ...duplicate, allowDuplicate: true })).statusCode, 200)

  await send('PUT', '/api/customer-tags/' + tag.id, { name: '新名称' })
  const listing = (await send('GET', '/api/customers')).json()
  assert.equal(listing.tags[0].name, '新名称')
  const summary = listing.customers.find(row => row.id === id)
  assert.deepEqual(summary.tagIds, [tag.id])
  assert.equal(summary.identity, undefined)
  assert.deepEqual(summary.wechats, [{ account: 'Example', hasQr: true }])

  const next = await createVault('next password')
  const rotated = await seal(next.key, '123456789')
  const payload = { vault: next.vault, previousCheck: original.vault.check, entries: [] }
  assert.equal((await send('PUT', '/api/vault', payload)).statusCode, 409)
  const rotation = await send('PUT', '/api/vault', { ...payload, customerIdentities: [{ id, previous: identity, identity: rotated }] })
  assert.equal(rotation.statusCode, 200)
  const detail = (await send('GET', '/api/customers/' + id)).json()
  assert.equal(await unseal(next.key, detail.identity), '123456789')
  assert.equal(detail.wechats[0].qr, customer.wechats[0].qr)
  assert.equal((await send('PUT', '/api/customers/' + id, { ...customer, identity, vaultCheck: original.vault.check })).statusCode, 409)
  assert.equal((await send('DELETE', '/api/customers/' + id)).json().deleted, 1)
})
