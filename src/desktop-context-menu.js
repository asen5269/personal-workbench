// 桌面端（Tauri）去掉 WebView 自带的右键菜单（查询、翻译、检查元素……），看起来更像原生应用。
// 输入框、文本框和可编辑区域保留系统菜单，方便粘贴、拼写检查；页面自己做的右键菜单（书签、桌宠）不受影响。
if (typeof window !== 'undefined' && window.__TAURI__) {
  document.addEventListener('contextmenu', event => {
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')) return
    event.preventDefault()
  })
}
