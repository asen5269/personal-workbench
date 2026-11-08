<script setup>
import { IconClock } from '@tabler/icons-vue'
import FocusPanel from './FocusPanel.vue'
</script>

<template>
  <section class="ov-card focus-card" aria-labelledby="ov-focus-title">
    <div class="ov-card-head">
      <h2 id="ov-focus-title" class="ov-card-title"><IconClock :size="17" aria-hidden="true" />番茄专注</h2>
    </div>
    <FocusPanel compact />
  </section>
</template>
