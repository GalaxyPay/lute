<template>
  <v-card class="permission-card" max-width="480">
    <v-card-title>Connect a Ledger</v-card-title>
    <v-card-text v-if="!transport">
      This browser does not support Ledger devices.
    </v-card-text>
    <v-card-text v-else-if="state === 'allowed'">
      Ledger connected. You can close this tab.
    </v-card-text>
    <template v-else>
      <v-card-text>
        Plug in your Ledger and unlock it. The browser can show its device list
        only in a tab like this one: pick your Ledger there once, and Lute can
        reach it from the side panel from then on.
      </v-card-text>
      <v-card-actions>
        <v-btn
          variant="flat"
          text="Choose a Ledger"
          :loading="state === 'asking'"
          @click="allow()"
        />
      </v-card-actions>
    </template>
    <v-card-text v-if="error" class="text-error pt-0">{{ error }}</v-card-text>
  </v-card>
</template>

<script lang="ts" setup>
// The permissions page's Ledger card. Shows the browser's device chooser on a
// click, tells Lute's other pages a device was granted, and closes the tab:
// only the grant is wanted here, the device is opened where it is used.
import { LEDGER_ALLOWED, requestLedger } from "@/utils/ledgerAccess";

const store = useAppStore();
const transport = store.device.transport;
const state = ref<"ask" | "asking" | "allowed">("ask");
const error = ref("");

async function allow() {
  if (!transport) return;
  state.value = "asking";
  error.value = "";
  try {
    const device = await requestLedger(transport);
    if (!device) {
      state.value = "ask";
      error.value = "No device was chosen.";
      return;
    }
    state.value = "allowed";
    // No page may be listening: the side panel may have been closed.
    browser.runtime.sendMessage(LEDGER_ALLOWED).catch(() => {});
    setTimeout(() => window.close(), 1500);
  } catch (err: any) {
    console.error(err);
    state.value = "ask";
    error.value = err?.message ?? String(err);
  }
}
</script>
