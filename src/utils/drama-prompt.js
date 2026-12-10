// 清洗生图提示词中的内部工程/方案设定词，只保留图像生成模型可直接理解的视觉描述。

const META_PAREN_RE = /[（(][^（）()\n]*(?:二合一方案|双图方案|方案\s*C\+{0,2}|同时承担场景母版|初始站位参考|参考场景锁定模式|降级条款)[^（）()\n]*[）)]/g
const META_LINE_RE = /^[ \t]*(?:[-*•]\s*)?【(?:参考场景锁定模式[^】]*|五宫格内容分配|降级条款[^】]*)】[：:]?[^\n]*$/gm

const SECTION_REPLACEMENTS = [
  [/(?:^|\n)\s*[①②③④⑤]?\s*【四面墙\/边界空间坐标锚点】[：:]?\s*/g, '\n空间布局：'],
  [/(?:^|\n)\s*[①②③④⑤]?\s*【彩棋站位替换坐标】[：:]?\s*/g, '\n人物初始站位：'],
  [/(?:^|\n)\s*[①②③④⑤]?\s*【材质与有源光影】[：:]?\s*/g, '\n材质与光影：'],
  [/(?:^|\n)\s*[①②③④⑤]?\s*【(?:场景定位|场景画面描写与中文固定锚点)】[：:]?\s*/g, '\n场景描述：'],
  [/(?:^|\n)\s*【五宫格摄影机矩阵】[：:]?\s*/g, '\n五格视角：'],
  [/(?:^|\n)\s*【(?:摄影机参数|光照与曝光控制|光照与质感|画面标注要求|画面纯净要求|风格分支|外观与材质|质感与棚拍布光)】[：:]?\s*/g, m => {
    const label = m.replace(/^\s*(?:[①②③④⑤]\s*)?【|】[：:]?\s*$/g, '')
    return `\n${label}：`
  }],
  [/(?:^|\n)\s*【负向约束】[：:]?\s*(?:禁止\s*)?/g, '\n禁止：'],
]

export function sanitizeDramaImagePrompt(raw) {
  let out = String(raw || '').replace(/\r\n/g, '\n').trim()
  if (!out) return ''
  out = out
    .replace(META_PAREN_RE, '')
    .replace(META_LINE_RE, '')
    .replace(/实景空间站位图/g, '实景空间图')
    .replace(/纯净单体静物\s*道具设定图/g, '纯净单体静物图')
  for (const [pattern, replacement] of SECTION_REPLACEMENTS) {
    out = out.replace(pattern, replacement)
  }
  out = out
    .replace(/[ \t]+([，。；：、])/g, '$1')
    .replace(/([，。；：])[，、]+/g, '$1')
    .replace(/^[ \t]*[，、]+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return out
}
