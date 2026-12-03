import { createApp } from 'vue'
import './desktop-context-menu.js'
import './css/style.css'
import './css/design-tokens.css'
import './css/theme.css'
import DynamicIsland from './components/DynamicIsland.vue'

document.documentElement.dataset.island = ''
createApp(DynamicIsland).mount('#app')
