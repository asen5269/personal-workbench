<script setup>
import { ref, reactive, computed, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { IconLock, IconLockOpen, IconShieldCheck, IconShieldExclamation } from '@tabler/icons-vue'
import { vault, loadVault, setupVault, changeVaultPassword, unlock, lock, plainCount } from '../../state/vault.js'

const emit = defineEmits(['changed'])
const form = reactive({ current: '', password: '', confirm: '' })
const busy = ref(false), problem = ref(''), plain = ref(0), mode = ref('')
onMounted(async () => {
  try {
    await loadVault()
    plain.value = plainCount(await fetch('/api/entries').then(r => r.json()))
  } catch (error) { problem.value = error.message }
})

const weak = computed(() => form.password && form.password.length < 8)
const modeTitle = computed(() => mode.value === 'setup' ? '设置主密码' : mode.value === 'change' ? '更换主密码' : '解锁密码库')

function reset() { Object.assign(form, { current: '', password: '', confirm: '' }); problem.value = '' }
function start(next) { reset(); mode.value = next }

async function submit() {
  problem.value = ''
  if (mode.value !== 'unlock') {
    if (form.password.length < 8) { problem.value = '主密码至少 8 位'; return }
    if (form.password !== form.confirm) { problem.value = '两次输入的主密码不一致'; return }
  }
  busy.value = true
  try {
    if (mode.value === 'setup') {
      const count = await setupVault(form.password)
      plain.value = 0
      ElMessage.success(count ? `已加密 ${count} 条密码` : '主密码已设置')
    } else if (mode.value === 'change') {
      const count = await changeVaultPassword(form.current, form.password)
      ElMessage.success(`主密码已更换，重新加密了 ${count} 条`)
    } else {
      await unlock(form.current)
      ElMessage.success('已解锁，10 分钟无操作会自动锁定')
    }
    mode.value = ''
    reset()
    emit('changed')
  } catch (error) { problem.value = error.message }
  finally { busy.value = false }
}
</script>

<template>
  <div class="stg-stack">
    <div class="stg-banner is-column" :class="vault.meta ? 'is-safe' : 'is-risk'">
      <div class="stg-banner-top">
        <span class="stg-banner-icon" aria-hidden="true">
          <component :is="vault.meta ? IconShieldCheck : IconShieldExclamation" :size="22" />
        </span>
        <div class="stg-banner-text">
          <strong>{{ !vault.loaded ? '正在读取状态…' : vault.meta ? '密码已加密保存' : '密码当前以明文保存' }}</strong>
          <span v-if="vault.meta">账号与服务器的密码、密钥会使用主密码加密后写入数据库，备份文件里也是密文。{{ vault.unlocked ? '当前处于已解锁状态。' : '当前已锁定。' }}</span>
          <span v-else-if="vault.loaded">设置主密码后，信息管理里的密码字段会自动加密保存。{{ plain ? `当前检测到 ${plain} 条明文记录。` : '' }}</span>
        </div>
      </div>

      <div v-if="!mode && vault.loaded" class="stg-banner-actions">
        <template v-if="vault.meta">
          <el-button v-if="vault.unlocked" @click="lock(); emit('changed')"><IconLock :size="15" />立即锁定</el-button>
          <el-button v-else type="primary" @click="start('unlock')"><IconLockOpen :size="15" />解锁</el-button>
          <el-button text type="primary" @click="start('change')">更换主密码</el-button>
        </template>
        <el-button v-else type="primary" @click="start('setup')"><IconLock :size="15" />设置主密码</el-button>
      </div>
    </div>

    <div v-if="mode" class="stg-editor-card">
      <div class="stg-editor-head">
        <strong>{{ modeTitle }}</strong>
      </div>
      <el-form label-position="top" @submit.prevent="submit">
        <el-form-item v-if="mode !== 'setup'" :label="mode === 'unlock' ? '主密码' : '当前主密码'">
          <el-input v-model="form.current" type="password" show-password autocomplete="current-password" placeholder="输入主密码" />
        </el-form-item>
        <div v-if="mode !== 'unlock'" class="stg-form-grid">
          <el-form-item :label="mode === 'change' ? '新主密码' : '主密码'" :error="weak ? '至少 8 位' : ''">
            <el-input v-model="form.password" type="password" show-password autocomplete="new-password" placeholder="至少 8 位" />
          </el-form-item>
          <el-form-item label="再次确认">
            <el-input v-model="form.confirm" type="password" show-password autocomplete="new-password" placeholder="再次输入主密码" />
          </el-form-item>
        </div>
        <p v-if="mode !== 'unlock'" class="stg-vault-warn">
          主密码不会保存在任何地方，忘记后已加密的密码无法找回，请妥善保管。
        </p>
        <el-alert v-if="problem" :title="problem" type="error" :closable="false" show-icon style="margin-bottom: 12px" />
        <div class="stg-form-footer">
          <div class="stg-form-footer-actions">
            <el-button :disabled="busy" @click="mode = ''; reset()">取消</el-button>
            <el-button type="primary" native-type="submit" :loading="busy">{{ mode === 'setup' ? '加密现有密码' : mode === 'change' ? '更换并重新加密' : '解锁' }}</el-button>
          </div>
        </div>
      </el-form>
    </div>
  </div>
</template>
