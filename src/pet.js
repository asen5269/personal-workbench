import { createApp } from 'vue'
import './desktop-context-menu.js'
import DesktopPet from './components/DesktopPet.vue'

document.documentElement.dataset.pet = ''
createApp(DesktopPet).mount('#app')
