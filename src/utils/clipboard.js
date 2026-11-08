import { ElMessage } from 'element-plus'

/** 复制文本并记一次使用 */
export async function copySnippet(snippet) {
  try {
    await navigator.clipboard.writeText(snippet.content)
    ElMessage.success(`已复制「${snippet.title}」`)
    fetch(`/api/snippets/${encodeURIComponent(snippet.id)}/use`, { method: 'POST' }).catch(() => {})
    return true
  } catch { ElMessage.error('复制失败，请检查剪贴板权限'); return false }
}
