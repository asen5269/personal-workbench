<script setup>
import { ref, reactive, watch } from 'vue'
import { ElPopover } from 'element-plus'
import { IconWand, IconRefresh } from '@tabler/icons-vue'
import { generatePassword } from '../../utils/record-fields.js'

// 密码生成器：点开后预览一个随机密码，调整长度和字符类型，点「使用」填进字段。
const emit = defineEmits(['use'])
const KEY = 'workbench-password-generator'
const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {} } catch { return {} } }
const options = reactive({ length: 20, upper: true, lower: true, digits: true, symbols: true, ...read() })
const value = ref(''), open = ref(false)
const refresh = () => { value.value = generatePassword(options) }
watch(options, () => { refresh(); try { localStorage.setItem(KEY, JSON.stringify(options)) } catch {} }, { deep: true })
watch(open, v => { if (v) refresh() })
function use() { emit('use', value.value); open.value = false }
</script>

<template>
  <ElPopover v-model:visible="open" placement="bottom-end" :width="300" trigger="click">
    <template #reference>
      <el-button class="pw-gen-trigger" aria-label="生成随机密码" title="生成随机密码"><IconWand :size="16" /></el-button>
    </template>
    <div class="pw-gen">
      <div class="pw-gen-preview">
        <code>{{ value }}</code>
        <el-button text size="small" aria-label="换一个" @click="refresh"><IconRefresh :size="15" /></el-button>
      </div>
      <label class="pw-gen-length"><span>长度 {{ options.length }}</span><el-slider v-model="options.length" :min="8" :max="64" :show-tooltip="false" aria-label="密码长度" /></label>
      <div class="pw-gen-sets">
        <el-checkbox v-model="options.upper">大写</el-checkbox>
        <el-checkbox v-model="options.lower">小写</el-checkbox>
        <el-checkbox v-model="options.digits">数字</el-checkbox>
        <el-checkbox v-model="options.symbols">符号</el-checkbox>
      </div>
      <el-button type="primary" class="pw-gen-use" @click="use">使用这个密码</el-button>
    </div>
  </ElPopover>
</template>
