<script setup>
import { ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { IconFeather, IconBook } from '@tabler/icons-vue'
import NovelShelfView from '../components/novel/NovelShelfView.vue'
import NovelWorkspace from '../components/novel/NovelWorkspace.vue'
import LocalReaderView from '../components/novel/LocalReaderView.vue'
import '../css/novel-studio.css'

const route = useRoute()
// 如果是从总览「书架」点击本地电子书带 ?book=xxx 进来，自动切到「本地阅读」子标签
const mode = ref(route.query.book ? 'reader' : 'studio')
const activeNovelId = ref('')

watch(() => route.query.book, id => {
  if (id) mode.value = 'reader'
})
</script>

<template>
  <section class="novel-hub">
    <div v-if="!activeNovelId" class="novel-hub-switch" role="tablist" aria-label="书架模式切换">
      <button type="button" role="tab" :aria-selected="mode === 'studio'" :class="{ active: mode === 'studio' }" @click="mode = 'studio'">
        <IconFeather :size="15" />小说创作
      </button>
      <button type="button" role="tab" :aria-selected="mode === 'reader'" :class="{ active: mode === 'reader' }" @click="mode = 'reader'">
        <IconBook :size="15" />本地阅读
      </button>
    </div>

    <template v-if="mode === 'studio'">
      <NovelWorkspace v-if="activeNovelId" :novel-id="activeNovelId" @back="activeNovelId = ''" />
      <NovelShelfView v-else @open="id => activeNovelId = id" />
    </template>
    <LocalReaderView v-else />
  </section>
</template>
