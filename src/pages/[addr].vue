<template>
  <Account :addr="addr" />
</template>

<script lang="ts" setup>
import Account from "@/components/account/Account.vue";

definePage({ props: true });

defineProps<{ addr: string }>();
</script>
