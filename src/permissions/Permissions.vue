<template>
  <v-app>
    <v-main>
      <ledger-allow v-if="kind === 'ledger'" />
      <camera-allow v-else />
    </v-main>
  </v-app>
</template>

<script lang="ts" setup>
// The extension's permissions page: `?for=camera` or `?for=ledger` picks
// what it asks for.
import { permissionKind } from "@/utils/permissionsPage";
import CameraAllow from "./CameraAllow.vue";
import LedgerAllow from "./LedgerAllow.vue";

const kind = permissionKind(location.search);
document.title =
  kind === "ledger" ? "Lute: connect a Ledger" : "Lute: allow the camera";
</script>

<style scoped>
:deep(.permission-card) {
  margin: 48px auto;
}
</style>
