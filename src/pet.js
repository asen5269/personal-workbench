import { createApp } from 'vue'
import DesktopPet from './components/DesktopPet.vue'

document.documentElement.dataset.pet = ''
createApp(DesktopPet).mount('#app')
