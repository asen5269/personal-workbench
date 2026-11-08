<script setup>
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { IconUpload, IconBan, IconPhoto } from '@tabler/icons-vue'
import { wallpaper, GRADIENTS, uploadWallpaper, removeWallpaperImage, isGlass } from '../../state/wallpaper.js'

const fileInput = ref(null), uploading = ref(false)
async function upload(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  uploading.value = true
  try { await uploadWallpaper(file); ElMessage.success('壁纸已更换') }
  catch (error) { ElMessage.error(error.message) }
  finally { uploading.value = false }
}
</script>

<template>
  <div class="wallpaper-settings">
    <div class="wallpaper-options" role="radiogroup" aria-label="壁纸">
      <button type="button" role="radio" class="wallpaper-option is-none" :aria-checked="wallpaper.source === 'none'" :class="{ selected: wallpaper.source === 'none' }" @click="wallpaper.source = 'none'"><span class="wallpaper-swatch"><IconBan :size="20" /></span>不使用</button>
      <button type="button" role="radio" class="wallpaper-option" :aria-checked="wallpaper.source === 'bing'" :class="{ selected: wallpaper.source === 'bing' }" @click="wallpaper.source = 'bing'"><span class="wallpaper-swatch is-bing" :style="wallpaper.bing ? { backgroundImage: `url(${wallpaper.bing.url})` } : null"><IconPhoto v-if="!wallpaper.bing" :size="20" /></span>必应每日一图</button>
      <button v-for="g in GRADIENTS" :key="g.id" type="button" role="radio" class="wallpaper-option" :aria-checked="wallpaper.source === g.id" :class="{ selected: wallpaper.source === g.id }" @click="wallpaper.source = g.id"><span class="wallpaper-swatch" :data-wallpaper-preview="g.id" />{{ g.name }}</button>
      <button type="button" role="radio" class="wallpaper-option" :aria-checked="wallpaper.source === 'image'" :class="{ selected: wallpaper.source === 'image' }" :disabled="uploading" @click="wallpaper.version ? (wallpaper.source = 'image') : fileInput.click()"><span class="wallpaper-swatch" :style="wallpaper.version ? { backgroundImage: `url(/api/wallpaper?v=${wallpaper.version})` } : null"><IconUpload v-if="!wallpaper.version" :size="20" /></span>{{ uploading ? '上传中…' : '我的图片' }}</button>
    </div>
    <div class="wallpaper-image-actions">
      <el-button text type="primary" :loading="uploading" @click="fileInput.click()"><IconUpload :size="15" />{{ wallpaper.version ? '换一张图片' : '上传图片' }}</el-button>
      <el-button v-if="wallpaper.version" text @click="removeWallpaperImage">移除我的图片</el-button>
      <input ref="fileInput" type="file" accept="image/jpeg,image/png,image/webp,image/avif" hidden @change="upload" />
    </div>
    <p v-if="wallpaper.source === 'bing' && wallpaper.bing" class="config-hint">{{ wallpaper.bing.title }}{{ wallpaper.bing.copyright ? ' · ' + wallpaper.bing.copyright : '' }}</p>
    <p v-if="isGlass()" class="config-hint">晶透主题会从壁纸里取主色作为强调色，遮罩和模糊由主题控制；选「不使用」时自动用流光。</p>
    <el-form v-else label-position="left" label-width="96px" class="wallpaper-form" :disabled="wallpaper.source === 'none'">
      <el-form-item label="内容遮罩"><el-slider v-model="wallpaper.veil" :min="20" :max="95" :format-tooltip="v => v + '%'" /></el-form-item>
      <el-form-item label="模糊"><el-slider v-model="wallpaper.blur" :min="0" :max="24" :format-tooltip="v => v + 'px'" /></el-form-item>
    </el-form>
    <p v-if="!isGlass()" class="config-hint">遮罩越高，页面越接近主题底色、文字越清楚。图片保存在本机数据库里，会随备份一起导出。</p>
  </div>
</template>
