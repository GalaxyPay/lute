<template>
  <span :class="plain ? 'acct-type' : 'tag'">{{ label }}</span>
</template>

<script setup lang="ts">
import type { AccountInfo } from "@/types";
import { accountLabel } from "@/utils/accountLabel";

// The account kind as a type tag, or as plain text in a row's address line.
const props = defineProps<{ item: AccountInfo; plain?: boolean }>();

const label = computed(() => accountLabel(props.item));
</script>
