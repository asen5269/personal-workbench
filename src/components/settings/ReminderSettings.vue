<script setup>
import { ref } from 'vue'
import { ElSwitch, ElTimeSelect, ElMessage } from 'element-plus'
import { IconBellRinging } from '@tabler/icons-vue'
import { reminderSettings, requestSystemPermission, notificationSupported, notify } from '../../state/reminders.js'

const permission = ref(notificationSupported ? Notification.permission : 'unsupported')
const leads = [[0, '准时'], [5, '提前 5 分钟'], [10, '提前 10 分钟'], [15, '提前 15 分钟'], [30, '提前 30 分钟'], [60, '提前 1 小时']]
const renewalOptions = [[3, '3 天内'], [7, '7 天内'], [15, '15 天内'], [30, '30 天内']]

async function toggleSystem(value) {
  if (!value) { reminderSettings.system = false; return }
  permission.value = await requestSystemPermission()
  if (permission.value === 'denied') ElMessage.warning('系统通知被拒绝了，可以在浏览器的网站设置里重新允许')
  else if (permission.value === 'unsupported') ElMessage.warning('当前环境不支持系统通知，提醒会显示在页面右下角')
}
function test() {
  notify('提醒测试', '提醒能正常显示。工作台开着时才会提醒，关闭后不会。')
}
</script>

<template>
  <div class="reminder-settings">
    <div class="settings-panel">
      <IconBellRinging :size="24" class="vault-state-icon" aria-hidden="true" />
      <div class="settings-panel-text">
        <strong>到点提醒</strong>
        <span>工作台开着的时候，带时间的待办会按时提醒；每天到「每日汇总」时间后，汇总今天的待办、即将到期的资源和今天的纪念日。</span>
      </div>
      <ElSwitch v-model="reminderSettings.enabled" aria-label="开启提醒" />
    </div>

    <el-form label-position="left" label-width="132px" class="reminder-form" :disabled="!reminderSettings.enabled">
      <el-form-item label="待办提醒时间">
        <el-select v-model="reminderSettings.lead" aria-label="待办提醒时间">
          <el-option v-for="[value, label] in leads" :key="value" :value="value" :label="label" />
        </el-select>
      </el-form-item>
      <el-form-item label="每日汇总">
        <ElTimeSelect v-model="reminderSettings.morning" start="06:00" step="00:30" end="12:00" :clearable="false" format="HH:mm" aria-label="每日汇总时间" />
      </el-form-item>
      <el-form-item label="续费提前提醒">
        <el-select v-model="reminderSettings.renewalDays" aria-label="续费提前提醒">
          <el-option v-for="[value, label] in renewalOptions" :key="value" :value="value" :label="label" />
        </el-select>
      </el-form-item>
      <el-form-item label="系统通知">
        <div class="reminder-system">
          <ElSwitch :model-value="reminderSettings.system" :disabled="permission === 'unsupported'" aria-label="使用系统通知" @update:model-value="toggleSystem" />
          <span>{{ permission === 'unsupported' ? '当前环境不支持，提醒会显示在页面右下角' : permission === 'denied' ? '已被浏览器拒绝' : '页面在后台时用系统通知提醒' }}</span>
        </div>
      </el-form-item>
    </el-form>
    <el-button text type="primary" :disabled="!reminderSettings.enabled" @click="test">发送一条测试提醒</el-button>
  </div>
</template>
