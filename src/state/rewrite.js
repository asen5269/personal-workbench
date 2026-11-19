import { ref } from 'vue'

// 从别处（比如提取字幕的结果）带一段稿子到“稿子转写”页面；页面取走后清空。
export const rewriteHandoff = ref(null) // { text, title }

export function takeRewriteHandoff() {
  const value = rewriteHandoff.value
  rewriteHandoff.value = null
  return value
}
