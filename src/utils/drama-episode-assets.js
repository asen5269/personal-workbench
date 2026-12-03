// 判断哪些全剧资产在某一集出场：
// 1. 资产是从这一集剧本里提取、或在这一集里新增的（first_episode_id）；
// 2. 这一集的分镜绑定了它；
// 3. 这一集剧本里出现了它的名字（去掉括号注释、按「·」拆开的片段也算）。

function nameKeys(name) {
  const base = String(name || '').replace(/[（(][^）)]*[）)]/g, '').trim()
  if (!base) return []
  const parts = base.split(/[·・\s/、]+/).map(x => x.trim()).filter(x => x.length >= 2)
  return [...new Set([base, ...parts])]
}

export function episodeAssetIds({ assets = [], episode = null, shots = [] } = {}) {
  const ids = new Set()
  if (!episode) return ids
  for (const s of shots) for (const id of s.asset_ids || []) ids.add(id)
  const script = String(episode.script_md || '')
  for (const a of assets) {
    if (a.first_episode_id && a.first_episode_id === episode.id) ids.add(a.id)
    else if (script && nameKeys(a.name).some(k => script.includes(k))) ids.add(a.id)
  }
  return ids
}
