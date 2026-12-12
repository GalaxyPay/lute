<template>
  <v-dialog :model-value="!!account" max-width="480" persistent>
    <v-card v-if="account">
      <v-card-title class="d-flex">
        Finish a signed request
        <v-spacer />
        <v-icon :icon="mdiClose" @click="close()" />
      </v-card-title>
      <v-card-text class="finish">
        <div>
          If Lute was closed or reloaded while a request was on your airgapped
          device, load the file the device signed, or scan the code the phone
          shows, to send it now.
        </div>
        <div v-if="open === 0">
          Lute has no open request on {{ store.networkName }}. Requests are kept
          until they are sent, canceled or expired, and only in the browser that
          made them.
        </div>
        <template v-else-if="open">
          <qr-scan v-if="scanning" @payload="scanned" />
          <div class="finish-actions">
            <v-btn
              variant="flat"
              :prepend-icon="mdiUpload"
              :loading="busy"
              text="Load signed file"
              @click="picker?.click()"
            />
            <v-btn
              v-if="!scanning"
              variant="outlined"
              :prepend-icon="mdiQrcodeScan"
              text="Scan the code"
              @click="startScan()"
            />
          </div>
          <input
            ref="picker"
            type="file"
            accept=".json,application/json"
            hidden
            @change="upload"
          />
        </template>
        <v-alert
          v-if="error"
          type="error"
          variant="tonal"
          density="compact"
          :text="error"
        />
      </v-card-text>
      <v-card-actions>
        <v-btn text="Close" color="text-body" @click="close()" />
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script lang="ts" setup>
// Sends an Airgap request Lute started itself and then lost, as when the
// popup closed while the user was at the device. The signed file is checked
// against the kept request (services/AirgapPending), then sent as any
// signed group is.
import QrScan from "@/components/airgap/QrScan.vue";
import { scanErrorMessage } from "@/services/Airgap";
import {
  checkSigned,
  forgetRequest,
  pendingRequests,
} from "@/services/AirgapPending";
import Algo from "@/services/Algo";
import type { AccountInfo } from "@/types";
import { send } from "@/utils/send";
import { FormatError } from "@galaxypay/lute-airgap/format";
import { readFileBytes } from "@galaxypay/lute-airgap/web";
import { mdiClose, mdiQrcodeScan, mdiUpload } from "@mdi/js";

const props = defineProps<{ account?: AccountInfo }>();
const emit = defineEmits(["close"]);

const store = useAppStore();
const picker = ref<HTMLInputElement>();
const scanning = ref(false);
const busy = ref(false);
const error = ref("");
// How many requests are open on this network; undefined while loading.
const open = ref<number>();

async function round() {
  try {
    return (await Algo.algod.status().do()).lastRound;
  } catch {
    // Without a round, only age expires a request; sending will tell.
    return undefined;
  }
}

watch(
  () => props.account,
  async (acct) => {
    error.value = "";
    scanning.value = false;
    open.value = undefined;
    if (!acct) return;
    try {
      const network = store.networkName;
      const live = await pendingRequests(network, await round());
      open.value = live.filter((r) => r.network === network).length;
    } catch (err: any) {
      console.error(err);
      error.value = err.message;
    }
  },
  { immediate: true }
);

function startScan() {
  error.value = "";
  scanning.value = true;
}

async function finish(contents: Uint8Array, scanned: boolean) {
  error.value = "";
  busy.value = true;
  try {
    let checked;
    try {
      checked = await checkSigned(contents, store.networkName, await round());
    } catch (err: any) {
      console.error(err);
      error.value =
        scanned && !(err instanceof FormatError && err.code === "wrong-request")
          ? scanErrorMessage(err, "signed")
          : err.message;
      return;
    }
    store.overlay = true;
    await send(checked.blobs);
    await forgetRequest(checked.stored.id);
    close();
  } catch (err: any) {
    console.error(err);
    error.value = `Could not send: ${err.message}`;
  } finally {
    busy.value = false;
  }
}

async function scanned(bytes: Uint8Array) {
  scanning.value = false;
  await finish(bytes, true);
}

async function upload(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  // Lets the same file be chosen again after an error.
  input.value = "";
  if (!file) return;
  scanning.value = false;
  try {
    // Refused before reading if larger than any file the device writes.
    await finish(await readFileBytes(file), false);
  } catch (err: any) {
    error.value = err.message;
  }
}

function close() {
  scanning.value = false;
  emit("close");
}
</script>

<style scoped>
.finish {
  display: flex;
  flex-direction: column;
  gap: 14px;
  font-size: 14px;
  line-height: 1.45;
}
.finish-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
