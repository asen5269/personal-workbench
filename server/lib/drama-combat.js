// 打戏三档（R1 写实克制 / R2 商业高燃 / R3 玄幻大招）。
// 拆分镜、封装投喂稿时按项目的档位注入内置打戏规则（完全自包含，不依赖外部 skills 目录）。
import { COMBAT_REFERENCE_DOCS } from './drama-combat-rules.js'

export const COMBAT_TIERS = {
  R1: {
    label: 'R1 写实克制',
    rules: [
      '适用写实格斗、警匪追逐、悬疑暗杀、喜剧打斗、儿童向；不套高燃套路，不加气爆、法术光效。',
      '开局 1.5 秒内发生攻防接触即可，不强制硬撞；允许克制收势或悬念收尾。',
      '每次出招写清动力链：蹬地→转髋→送肩→出手→命中→受力；防守写成格挡、闪避、硬吃三态之一，闪避要大幅。',
      '受击要有真实物理反馈：身体失衡、后撤步、撞到场景物件；腾空旋转、连续空翻不超过真人能力。',
      '多人战斗按三拍轮转（打一个、挡一个、躲一个），同一时刻只给观众一个焦点。',
    ],
    refs: ['r1-combat-core.md', 'kinetic-chain-11.md', 'defense-evasion-rules.md'],
  },
  R2: {
    label: 'R2 商业高燃',
    rules: [
      '开局 0.5 秒内两种对立招式正面硬撞，命中瞬间 1~2 帧微停顿（Hit-Stop）。',
      '必有一段近景快速对招；气爆、碎石、冲击波等特效必选；最后一帧停在终结技命中或重创失衡的高潮定格，禁止平缓收尾。',
      '同运镜不超过 2 秒、同景别不超过 3 秒；重磅终结招用三段运镜（低仰蓄力→俯冲跟随→碰撞定格）。',
      '8~12 秒区间必须出现一次局势逆转、破防或破绽抓取。',
      '禁用慢镜/升格，禁止“对峙 2 秒、蓄势待发、站立凝视”等静止段——情绪和蓄力都在运动中完成。',
    ],
    refs: ['tier-and-finisher-system.md', 'eight-sentence-masters.md'],
  },
  R3: {
    label: 'R3 玄幻大招',
    rules: [
      '切换法术语言：法宝媒介 + 五行术法 + 能量具象化 + 对军清场，不硬套武侠物理打斗。',
      '黄金颗粒度：2~3 秒整秒细切，一镜一动一反馈；双向攻防、力量互换，不把对手打成沙包。',
      '大招写足尺度四件套：人物与法相/法阵的体量对比、远景参照物、地形被破坏的范围、观战者反应。',
      '特效拉满但要有三层：核心能量、外围粒子、环境破坏；终结招收束到空间闭环（炸裂、塌陷、封印、吞没之一）。',
      '开局硬撞、近景对招、最高燃定格同 R2 必选；同样禁止静止对峙和慢镜。',
    ],
    refs: ['core-combat-laws.md', 'xuanhuan-elements-vfx.md'],
  },
}

const REF_BUDGET = 5000

/** 读取内置规则库节选，按预算截断。 */
export function loadCombatReference(tier, { budget = REF_BUDGET, docs = COMBAT_REFERENCE_DOCS } = {}) {
  const def = COMBAT_TIERS[tier]
  if (!def) return ''
  const parts = []
  let left = budget
  for (const file of def.refs) {
    if (left <= 200) break
    const raw = docs?.[file]
    if (typeof raw !== 'string' || !raw.trim()) continue
    const text = raw.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/\n{3,}/g, '\n\n').trim()
    const per = Math.min(left, Math.ceil(budget / def.refs.length))
    const cut = text.length > per ? `${text.slice(0, per)}…` : text
    parts.push(`《${file}》节选：\n${cut}`)
    left -= cut.length
  }
  return parts.join('\n\n')
}

/** 拆分镜 / 封装投喂稿时追加到系统提示的打戏规则；无打戏返回空串。 */
export function combatGuide(tier, options = {}) {
  if (tier === 'none') return ''
  if (tier === 'auto' || !COMBAT_TIERS[tier]) {
    const brief = Object.entries(COMBAT_TIERS)
      .map(([, def]) => `- ${def.label}：${def.rules.slice(0, 2).join('')}`)
      .join('\n')
    return `打戏规则：本集如有打斗，先按题材定档（写实/现代→R1，多数商业短剧→R2，仙侠玄幻→R3），同一场战斗只用一档，然后按该档写：\n${brief}\n通用：AI 视频没有静止表演能力，禁止对峙、蓄势、凝视类静止段，命中瞬间 1~2 帧微停顿是唯一允许的定格。没有打斗就忽略本段。`
  }
  const def = COMBAT_TIERS[tier]
  const ref = loadCombatReference(tier, options)
  return [
    `打戏规则（项目锁定 ${def.label}；本集所有打斗场面都按此档写，文戏不受影响）：`,
    ...def.rules.map((r, i) => `${i + 1}. ${r}`),
    ref ? `\n以下是内置打戏规则库细则，与上面要点冲突时以要点为准：\n${ref}` : '',
  ].filter(Boolean).join('\n')
}
