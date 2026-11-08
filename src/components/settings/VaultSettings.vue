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
  <div class="vault-settings">
    <div class="settings-panel" :class="vault.meta ? 'is-safe' : 'is-risk'">
      <component :is="vault.meta ? IconShieldCheck : IconShieldExclamation" :size="26" class="vault-state-icon" aria-hidden="true" />
      <div class="settings-panel-text">
        <strong>{{ !vault.loaded ? '正在读取…' : vault.meta ? '密码已加密保存' : '密码以明文保存' }}</strong>
        <span v-if="vault.meta">账号与服务器的密码、密钥用主密码加密后才写入数据库，备份文件里也是密文。{{ vault.unlocked ? '当前已解锁。' : '当前已锁定。' }}</span>
        <span v-else-if="vault.loaded">设置主密码后，信息管理里的密码字段会加密保存。{{ plain ? `现在有 ${plain} 条是明文。` : '' }}</span>
      </div>
    </div>

    <div v-if="!mode" class="vault-actions">
      <template v-if="vault.meta">
        <el-button v-if="vault.unlocked" @click="lock(); emit('changed')"><IconLock :size="15" />立即锁定</el-button>
        <el-button v-else type="primary" @click="start('unlock')"><IconLockOpen :size="15" />解锁</el-button>
        <el-button text type="primary" @click="start('change')">更换主密码</el-button>
      </template>
      <el-button v-else-if="vault.loaded" type="primary" @click="start('setup')"><IconLock :size="15" />设置主密码</el-button>
    </div>

    <el-form v-else label-position="top" class="vault-form" @submit.prevent="submit">
      <el-form-item v-if="mode !== 'setup'" :label="mode === 'unlock' ? '主密码' : '当前主密码'">
        <el-input v-model="form.current" type="password" show-password autocomplete="current-password" placeholder="输入主密码" />
      </el-form-item>
      <template v-if="mode !== 'unlock'">
        <el-form-item :label="mode === 'change' ? '新主密码' : '主密码'" :error="weak ? '至少 8 位' : ''">
          <el-input v-model="form.password" type="password" show-password autocomplete="new-password" placeholder="至少 8 位" />
        </el-form-item>
        <el-form-item label="再输入一次">
          <el-input v-model="form.confirm" type="password" show-password autocomplete="new-password" placeholder="确认主密码" />
        </el-form-item>
        <p class="vault-warning">主密码不会保存在任何地方，忘记后已加密的密码无法找回。请把它记在可靠的地方。</p>
      </template>
      <el-alert v-if="problem" :title="problem" type="error" :closable="false" show-icon />
      <div class="vault-form-actions">
        <el-button :disabled="busy" @click="mode = ''; reset()">取消</el-button>
        <el-button type="primary" native-type="submit" :loading="busy">{{ mode === 'setup' ? '加密现有密码' : mode === 'change' ? '更换并重新加密' : '解锁' }}</el-button>
      </div>
    </el-form>
  </div>
</template>
