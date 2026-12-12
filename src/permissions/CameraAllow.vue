<template>
  <v-card class="permission-card" max-width="480">
    <v-card-title>Allow the camera</v-card-title>
    <v-card-text v-if="state === 'allowed'">
      Camera allowed. You can close this tab.
    </v-card-text>
    <template v-else-if="state === 'denied'">
      <v-card-text>
        The camera was not allowed. To allow it, click the camera icon or
        the icon left of the address bar, set Camera to Allow, and try again
        here.
        <template v-if="isFirefox">
          If Firefox no longer asks, open its Settings, then Privacy &amp;
          Security, then Permissions: Camera, and remove Lute's entry.
        </template>
        Or use the USB stick instead.
      </v-card-text>
      <v-card-actions>
        <v-btn variant="flat" text="Try again" @click="allow()" />
      </v-card-actions>
    </template>
    <template v-else>
      <v-card-text>
        Lute needs the camera to read the codes your phone shows. The
        browser can ask for it only in a tab like this one. Once allowed,
        Lute uses it only while it is reading a code.
      </v-card-text>
      <v-card-actions>
        <v-btn
          variant="flat"
          text="Allow the camera"
          :loading="state === 'asking'"
          @click="allow()"
        />
      </v-card-actions>
    </template>
    <v-card-text v-if="error" class="text-error pt-0">{{
      error
    }}</v-card-text>
  </v-card>
</template>

<script lang="ts" setup>
// The permissions page's camera card. Asks for the camera on a click, lets
// it go at once, and closes the tab: only the permission is wanted here.
import { isFirefox } from "@/ext/env";
import { requestCamera } from "@/utils/cameraAccess";
import {
  cameraErrorMessage,
  cameraFailure,
} from "@galaxypay/lute-airgap/qr-dom";

const state = ref<"ask" | "asking" | "allowed" | "denied">("ask");
const error = ref("");

async function allow() {
  state.value = "asking";
  error.value = "";
  try {
    await requestCamera();
    state.value = "allowed";
    setTimeout(() => window.close(), 1500);
  } catch (err) {
    if (cameraFailure(err) === "denied") {
      state.value = "denied";
      return;
    }
    // Allowed, but no camera to use, or it is busy: say so here.
    state.value = "ask";
    error.value = cameraErrorMessage(err);
  }
}
</script>
