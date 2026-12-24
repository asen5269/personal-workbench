<script setup>
import { ref } from 'vue'
import { ElSwitch, ElTimeSelect, ElMessage } from 'element-plus'
import { IconBellRinging, IconBellCheck } from '@tabler/icons-vue'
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
  <div class="stg-stack">
    <div class="stg-banner">
      <span class="stg-banner-icon" aria-hidden="true"><IconBellRinging :size="20" /></span>
      <div class="stg-banner-text">
        <strong>到点提醒</strong>
        <span>工作台运行时，带时间的待办会按时提醒；每天到达「每日汇总」时间后，汇总今日待办、即将到期资源与纪念日。</span>
      </div>
      <ElSwitch v-model="reminderSettings.enabled" aria-label="开启提醒" />
    </div>

    <div class="stg-section">
      <div class="stg-section-head">
        <span class="stg-section-title">提醒规则</span>
        <el-button text type="primary" size="small" :disabled="!reminderSettings.enabled" @click="test">
          <IconBellCheck :size="14" />发送测试提醒
        </el-button>
      </div>

      <div class="stg-card" :class="{ 'is-disabled': !reminderSettings.enabled }">
        <div class="stg-row">
          <div class="stg-row-text">
            <strong>待办提醒时间</strong>
            <span>在带时间的待办开始前多久弹出提醒</span>
          </div>
          <div class="stg-row-control is-select">
            <el-select v-model="reminderSettings.lead" :disabled="!reminderSettings.enabled" aria-label="待办提醒时间">
              <el-option v-for="[value, label] in leads" :key="value" :value="value" :label="label" />
            </el-select>
          </div>
        </div>

        <div class="stg-row">
          <div class="stg-row-text">
            <strong>每日汇总时间</strong>
            <span>每天定时推送今日待办、到期资源与纪念日摘要</span>
          </div>
          <div class="stg-row-control is-select">
            <ElTimeSelect v-model="reminderSettings.morning" :disabled="!reminderSettings.enabled" start="06:00" step="00:30" end="12:00" :clearable="false" format="HH:mm" aria-label="每日汇总时间" />
          </div>
        </div>

        <div class="stg-row">
          <div class="stg-row-text">
            <strong>续费提前提醒</strong>
            <span>服务器、域名与订阅即将到期前的提醒窗口</span>
          </div>
          <div class="stg-row-control is-select">
            <el-select v-model="reminderSettings.renewalDays" :disabled="!reminderSettings.enabled" aria-label="续费提前提醒">
              <el-option v-for="[value, label] in renewalOptions" :key="value" :value="value" :label="label" />
            </el-select>
          </div>
        </div>

        <div class="stg-row">
          <div class="stg-row-text">
            <strong>系统通知</strong>
            <span>{{ permission === 'unsupported' ? '当前环境不支持系统通知，提醒会显示在页面右下角' : permission === 'denied' ? '系统通知已被拒绝，请在系统或浏览器设置中重新允许' : '工作台处于后台时通过系统原生通知提醒' }}</span>
          </div>
          <div class="stg-row-control">
            <ElSwitch :model-value="reminderSettings.system" :disabled="!reminderSettings.enabled || permission === 'unsupported'" aria-label="使用系统通知" @update:model-value="toggleSystem" />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
