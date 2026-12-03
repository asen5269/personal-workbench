import { reactive } from 'vue'
export const DEFAULT_BRAND_NAME = '磨坊工作台'
export const DEFAULT_BRAND_LOGO = '/logo.png'
export const branding = reactive({ name: DEFAULT_BRAND_NAME, logo: DEFAULT_BRAND_LOGO })
try {
  const saved = JSON.parse(localStorage.getItem('workbench-branding')) || {}
  if (saved.name && saved.name !== '个人工作台') branding.name = saved.name
  if (saved.logo) branding.logo = saved.logo
} catch {}
