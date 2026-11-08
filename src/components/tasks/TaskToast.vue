<script setup>
import { taskStore, runToast } from '../../state/tasks.js'
</script>

<template>
  <Teleport to="body">
    <Transition name="task-toast">
      <div v-if="taskStore.toast" :key="taskStore.toast.id" class="task-toast" role="status">
        <span>{{ taskStore.toast.text }}</span>
        <button v-if="taskStore.toast.action" type="button" @click="runToast">{{ taskStore.toast.actionText }}</button>
      </div>
    </Transition>
  </Teleport>
</template>
