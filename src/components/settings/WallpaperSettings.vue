<script setup>
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { IconUpload, IconBan, IconPhoto, IconCheck, IconTrash, IconSparkles } from '@tabler/icons-vue'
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
  <div class="stg-stack">
    <div class="stg-section">
      <div class="stg-section-head">
        <span class="stg-section-title">选择壁纸</span>
        <div class="stg-row-control">
          <el-button text type="primary" size="small" :loading="uploading" @click="fileInput.click()">
            <IconUpload :size="14" />{{ wallpaper.version ? '更换图片' : '上传图片' }}
          </el-button>
          <el-button v-if="wallpaper.version" text size="small" type="danger" @click="removeWallpaperImage">
            <IconTrash :size="14" />移除图片
          </el-button>
          <input ref="fileInput" type="file" accept="image/jpeg,image/png,image/webp,image/avif" hidden @change="upload" />
        </div>
      </div>

      <div class="stg-wp-grid" role="radiogroup" aria-label="壁纸">
        <button type="button" role="radio" class="stg-wp-card" :aria-checked="wallpaper.source === 'none'" :class="{ selected: wallpaper.source === 'none' }" @click="wallpaper.source = 'none'">
          <span class="stg-wp-swatch">
            <IconBan :size="20" />
            <span v-if="wallpaper.source === 'none'" class="stg-wp-check" aria-hidden="true"><IconCheck :size="12" /></span>
          </span>
          不使用
        </button>

        <button type="button" role="radio" class="stg-wp-card" :aria-checked="wallpaper.source === 'bing'" :class="{ selected: wallpaper.source === 'bing' }" @click="wallpaper.source = 'bing'">
          <span class="stg-wp-swatch" :style="wallpaper.bing ? { backgroundImage: `url(${wallpaper.bing.url})` } : null">
            <IconPhoto v-if="!wallpaper.bing" :size="20" />
            <span v-if="wallpaper.source === 'bing'" class="stg-wp-check" aria-hidden="true"><IconCheck :size="12" /></span>
          </span>
          必应每日一图
        </button>

        <button v-for="g in GRADIENTS" :key="g.id" type="button" role="radio" class="stg-wp-card" :aria-checked="wallpaper.source === g.id" :class="{ selected: wallpaper.source === g.id }" @click="wallpaper.source = g.id">
          <span class="stg-wp-swatch" :data-wallpaper-preview="g.id">
            <span v-if="wallpaper.source === g.id" class="stg-wp-check" aria-hidden="true"><IconCheck :size="12" /></span>
          </span>
          {{ g.name }}
        </button>

        <button type="button" role="radio" class="stg-wp-card" :aria-checked="wallpaper.source === 'image'" :class="{ selected: wallpaper.source === 'image' }" :disabled="uploading" @click="wallpaper.version ? (wallpaper.source = 'image') : fileInput.click()">
          <span class="stg-wp-swatch" :style="wallpaper.version ? { backgroundImage: `url(/api/wallpaper?v=${wallpaper.version})` } : null">
            <IconUpload v-if="!wallpaper.version" :size="20" />
            <span v-if="wallpaper.source === 'image'" class="stg-wp-check" aria-hidden="true"><IconCheck :size="12" /></span>
          </span>
          {{ uploading ? '上传中…' : '我的图片' }}
        </button>
      </div>

      <p v-if="wallpaper.source === 'bing' && wallpaper.bing" class="stg-note">
        {{ wallpaper.bing.title }}{{ wallpaper.bing.copyright ? ' · ' + wallpaper.bing.copyright : '' }}
      </p>
    </div>

    <div v-if="isGlass()" class="stg-banner">
      <span class="stg-banner-icon" aria-hidden="true"><IconSparkles :size="19" /></span>
      <div class="stg-banner-text">
        <strong>晶透主题自适应</strong>
        <span>晶透主题会从壁纸中提取主色作为强调色，遮罩与模糊由主题自动控制；选择「不使用」时自动使用流光背景。</span>
      </div>
    </div>

    <div v-else class="stg-section">
      <div class="stg-section-head">
        <span class="stg-section-title">显示效果</span>
      </div>
      <div class="stg-card" :class="{ 'is-disabled': wallpaper.source === 'none' }">
        <div class="stg-row">
          <div class="stg-row-text">
            <strong>内容遮罩</strong>
            <span>遮罩越高，页面越接近主题底色、文字阅读更清晰</span>
          </div>
          <div class="stg-slider-wrap">
            <el-slider v-model="wallpaper.veil" :min="20" :max="95" :disabled="wallpaper.source === 'none'" :format-tooltip="v => v + '%'" />
            <span class="stg-slider-val">{{ wallpaper.veil }}%</span>
          </div>
        </div>
        <div class="stg-row">
          <div class="stg-row-text">
            <strong>背景模糊</strong>
            <span>柔化壁纸细节，减少对工作区内容的视觉干扰</span>
          </div>
          <div class="stg-slider-wrap">
            <el-slider v-model="wallpaper.blur" :min="0" :max="24" :disabled="wallpaper.source === 'none'" :format-tooltip="v => v + 'px'" />
            <span class="stg-slider-val">{{ wallpaper.blur }} px</span>
          </div>
        </div>
      </div>
      <p class="stg-note">自定义图片保存在本机数据库中，会随数据备份一起导出。</p>
    </div>
  </div>
</template>
