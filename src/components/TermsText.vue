<template>
  <ol class="terms">
    <li v-for="t in TERMS" :key="t.title" class="mb-2">
      <strong>{{ t.title }}.</strong> {{ t.body }}
    </li>
  </ol>
</template>

<script lang="ts" setup>
import { TERMS } from "@/data/terms";
</script>

<style scoped>
.terms {
  padding-left: 1.25rem;
}
</style>
