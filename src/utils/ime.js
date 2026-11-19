// 中文 / 日文输入法里按回车是“上屏”（把拼音变成文字），不是提交。
// 组字中 isComposing 为 true；WebKit（Safari、桌面端）里上屏那一下回车 isComposing 已经是 false，但 keyCode 还是 229。
export const isImeEnter = event => Boolean(event?.isComposing || event?.keyCode === 229)
