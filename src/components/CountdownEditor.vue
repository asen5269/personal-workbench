<script setup>
import { ref, reactive, watch, computed } from 'vue'
import { ElSwitch, ElMessage, ElMessageBox } from 'element-plus'
import AppDialog from './AppDialog.vue'
import { saveCountdown, removeCountdown } from '../state/countdowns.js'
import { COUNTDOWN_REPEATS, describe } from '../utils/countdown.js'
import { localDay } from '../utils/task-rules.js'

// 新建或编辑倒数日。item 为 null 时关闭；传入 { date } 之类的部分字段即新建。
const props = defineProps({ item: Object })
const emit = defineEmits(['close'])
const form = reactive({ title: '', date: '', repeat: 'none', pinned: false, remind: true })
const saving = ref(false), problem = ref('')
const open = computed(() => !!props.item)
watch(() => props.item, item => {
  if (!item) return
  Object.assign(form, { title: '', date: localDay(), repeat: 'none', pinned: false, remind: true }, item)
  problem.value = ''
})
const preview = computed(() => (form.date ? describe(form) : null))
const presets = [['生日', 'yearly'], ['纪念日', 'yearly'], ['发工资', 'monthly'], ['考试', 'none'], ['旅行出发', 'none']]

async function save() {
  if (!form.title.trim()) { problem.value = '请填写名称'; return }
  saving.value = true
  try { await saveCountdown({ ...form, id: props.item.id }); emit('close'); ElMessage.success('已保存') }
  catch (error) { problem.value = error.message }
  finally { saving.value = false }
}
async function remove() {
  try {
    await ElMessageBox.confirm(`删除「${props.item.title}」？`, '删除倒数日', { confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning', confirmButtonClass: 'el-button--danger' })
    await removeCountdown(props.item.id)
    emit('close')
  } catch (error) { if (error !== 'cancel' && error !== 'close') ElMessage.error(error.message) }
}
</script>

<template>
  <AppDialog :model-value="open" :title="item?.id ? '编辑倒数日' : '新建倒数日'" :width="460" @update:model-value="!$event && emit('close')">
    <el-form label-position="top" @submit.prevent="save">
      <el-form-item label="名称">
        <el-input v-model="form.title" maxlength="40" placeholder="例如：妈妈生日、结婚纪念日、发工资" />
        <div v-if="!item?.id" class="countdown-presets">
          <button v-for="[name, repeat] in presets" :key="name" type="button" @click="form.title = form.title || name; form.repeat = repeat">{{ name }}</button>
        </div>
      </el-form-item>
      <div class="countdown-form-row">
        <el-form-item label="日期">
          <el-date-picker v-model="form.date" type="date" value-format="YYYY-MM-DD" format="YYYY年M月D日" :clearable="false" />
        </el-form-item>
        <el-form-item label="重复">
          <el-select v-model="form.repeat">
            <el-option v-for="r in COUNTDOWN_REPEATS" :key="r.id" :label="r.label" :value="r.id" />
          </el-select>
        </el-form-item>
      </div>
      <div class="countdown-switches">
        <label><ElSwitch v-model="form.pinned" size="small" />置顶显示</label>
        <label><ElSwitch v-model="form.remind" size="small" />当天提醒</label>
      </div>
      <p v-if="preview" class="countdown-preview">{{ preview.text }} <strong>{{ preview.number }}</strong> {{ preview.unit }}</p>
      <el-alert v-if="problem" :title="problem" type="error" :closable="false" show-icon />
    </el-form>
    <template #footer>
      <el-button v-if="item?.id" text type="danger" class="countdown-delete" @click="remove">删除</el-button>
      <el-button @click="emit('close')">取消</el-button>
      <el-button type="primary" :loading="saving" @click="save">保存</el-button>
    </template>
  </AppDialog>
</template>
