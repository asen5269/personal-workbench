import { ElMessageBox } from 'element-plus'
import { vault, unlock } from '../state/vault.js'

/** 需要密码时弹出主密码输入框；已解锁直接返回。用户取消时抛出 'cancel'。 */
export async function promptUnlock(message = '输入主密码，查看或修改加密保存的密码') {
  if (vault.unlocked) return
  await ElMessageBox.prompt(message, '解锁密码', {
    inputType: 'password',
    inputPlaceholder: '主密码',
    confirmButtonText: '解锁',
    cancelButtonText: '取消',
    inputValidator: value => !!value || '请输入主密码',
    async beforeClose(action, instance, done) {
      if (action !== 'confirm') return done()
      instance.confirmButtonLoading = true
      try { await unlock(instance.inputValue); done() }
      catch (error) { instance.editorErrorMessage = error.message }
      finally { instance.confirmButtonLoading = false }
    },
  })
}
