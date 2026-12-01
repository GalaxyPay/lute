<template>
  <div class="ext-page airgap">
    <div class="airgap-title">Sign on your airgapped device</div>
    <div class="airgap-via">
      <v-btn-toggle
        v-model="via"
        mandatory
        density="compact"
        variant="outlined"
        divided
      >
        <v-btn
          value="stick"
          :prepend-icon="mdiUsbFlashDrive"
          text="USB stick"
        />
        <v-btn value="phone" :prepend-icon="mdiCellphone" text="Phone" />
      </v-btn-toggle>
    </div>
    <div v-if="via === 'phone'" class="airgap-body">
      <div class="airgap-step">
        <div class="airgap-num">1</div>
        <div class="airgap-text">
          <div>
            On the phone, open <b>Lute Airgap</b>, choose <b>Sign</b>, and point
            it at this code until it has read it.
          </div>
          <!-- Hidden while scanning, so the camera reads only the phone. -->
          <v-btn
            v-if="scanning"
            class="mt-2 px-0"
            variant="text"
            density="compact"
            text="Show this code again"
            @click="scanning = false"
          />
          <qr-loop v-else class="mt-3" :payload="requestBytes" />
        </div>
      </div>
      <div class="airgap-step">
        <div class="airgap-num">2</div>
        <div class="airgap-text">
          Check every detail on the phone: it is the screen to trust. Then slide
          to sign.
        </div>
      </div>
      <div class="airgap-step">
        <div class="airgap-num">3</div>
        <div class="airgap-text">
          <div>
            The phone then shows its own code. Click
            <b>Scan signed code</b> and hold the phone up to this computer's
            camera.
          </div>
          <qr-scan v-if="scanning" class="mt-3" @payload="scanned" />
          <v-btn
            v-else
            class="mt-3"
            variant="flat"
            :prepend-icon="mdiQrcodeScan"
            text="Scan signed code"
            @click="startScan()"
          />
        </div>
      </div>
      <v-alert
        v-if="error"
        type="error"
        variant="tonal"
        density="compact"
        :text="error"
      />
      <div v-if="expiry" class="airgap-expiry">{{ expiry }}</div>
    </div>
    <div v-else class="airgap-body">
      <div class="airgap-step">
        <div class="airgap-num">1</div>
        <div class="airgap-text">
          <div v-if="toFolder">
            Plug in your transfer USB stick, click
            <b>Save request</b> and choose the
            <span class="font-mono">{{ TRANSFER_DIR }}</span> folder on it.
          </div>
          <div v-else>
            Download the request and save it into the
            <span class="font-mono">{{ TRANSFER_DIR }}</span> folder on your
            transfer USB stick.
          </div>
          <div v-if="braveTip" class="airgap-tip">
            In Brave, Lute can save to the stick and clean up after itself once
            you turn on
            <span class="font-mono">{{ Airgap.BRAVE_FLAG }}</span> and restart
            the browser.
          </div>
          <v-btn
            class="mt-3"
            variant="flat"
            :prepend-icon="mdiDownload"
            :text="toFolder ? 'Save request' : 'Download request'"
            @click="save()"
          />
          <div v-if="downloaded" class="airgap-file font-mono">
            {{ savedWhere }}
          </div>
        </div>
      </div>
      <div class="airgap-step">
        <div class="airgap-num">2</div>
        <div class="airgap-text">
          Start the computer from your Lute Airgap stick, plug in the transfer
          stick and choose <b>Sign transactions</b>. Check every detail on that
          screen: it is the one to trust.
        </div>
      </div>
      <div class="airgap-step">
        <div class="airgap-num">3</div>
        <div class="airgap-text">
          <div>
            Bring the transfer stick back, plug it in and click
            <b>Load signed file</b>. The device renamed the request to
            <span class="font-mono">{{ signedName }}</span>.
          </div>
          <v-btn
            class="mt-3"
            :variant="downloaded ? 'flat' : 'outlined'"
            :prepend-icon="mdiUpload"
            :loading="loading"
            text="Load signed file"
            @click="load()"
          />
          <input
            ref="picker"
            type="file"
            accept=".json,application/json"
            hidden
            @change="upload"
          />
        </div>
      </div>
      <v-alert
        v-if="error"
        type="error"
        variant="tonal"
        density="compact"
        :text="error"
      />
      <div v-if="expiry" class="airgap-expiry">{{ expiry }}</div>
    </div>
    <div class="ext-footer">
      <v-btn
        block
        size="large"
        variant="outlined"
        text="Cancel"
        @click="Airgap.cancel()"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import Algo from "@/services/Algo";
import Airgap from "@/services/Airgap";
import { set } from "@/dbLute";
import QrLoop from "@/components/airgap/QrLoop.vue";
import QrScan from "@/components/airgap/QrScan.vue";
import { serialize, TRANSFER_DIR } from "@/utils/airgapFormat";
import {
  mdiCellphone,
  mdiDownload,
  mdiQrcodeScan,
  mdiUpload,
  mdiUsbFlashDrive,
} from "@mdi/js";

const store = useAppStore();
// Captured once: SignView keys this component by request id.
const exchange = store.airgap!;
const requestName = Airgap.requestFileName(exchange);
const signedName = Airgap.signedFileName(exchange);
const toFolder = Airgap.canSaveToFolder();
const braveTip = Airgap.braveWithoutFolders();
const picker = ref<HTMLInputElement>();
const downloaded = ref(false);
const savedWhere = ref("");
const loading = ref(false);
const error = ref("");
const expiry = ref("");
// Where the request was saved; the signed file is looked for there.
let folder: FileSystemDirectoryHandle | undefined;

// The stick or the phone app. The last choice is remembered with the other
// settings, as a convenience only.
const via = ref(store.airgapVia);
const scanning = ref(false);
// The request exactly as it would be saved to the stick.
const requestBytes = new TextEncoder().encode(serialize(exchange.request));

watch(via, (v) => {
  error.value = "";
  scanning.value = false;
  store.airgapVia = v;
  // Not remembered if this fails; nothing else depends on it.
  set("app", "airgapVia", v).catch(() => {});
});

function startScan() {
  error.value = "";
  scanning.value = true;
}

// The phone's code carries the signed file, checked here exactly as the
// file from the stick would be.
function scanned(bytes: Uint8Array) {
  scanning.value = false;
  try {
    Airgap.submit(
      exchange,
      new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    );
  } catch (err: any) {
    console.error(err);
    error.value = err.message;
  }
}

// A request is only good until its last valid round. Tell the user roughly
// how long the trip to the device may take.
const SECONDS_PER_ROUND = 2.8;
onMounted(async () => {
  try {
    const status = await Algo.algod.status().do();
    const rounds = Number(exchange.lastValid - BigInt(status.lastRound));
    if (rounds <= 0) {
      expiry.value = "This request has expired. Cancel and start again.";
      return;
    }
    const minutes = Math.floor((rounds * SECONDS_PER_ROUND) / 60);
    expiry.value =
      minutes >= 2
        ? `This request can be sent for about ${minutes} more minutes. After that, start again.`
        : "This request is about to expire. Cancel and start again.";
  } catch {
    // Without a round to compare against there is nothing useful to say.
  }
});

async function save() {
  error.value = "";
  if (!toFolder) {
    Airgap.download(exchange);
    downloaded.value = true;
    savedWhere.value = requestName;
    return;
  }
  try {
    const saved = await Airgap.saveToFolder(exchange);
    if (!saved) return;
    folder = saved;
    downloaded.value = true;
    savedWhere.value = `${saved.name}/${requestName}`;
  } catch (err: any) {
    console.error(err);
    error.value = `Could not save the request: ${err.message}`;
  }
}

// Reads the signed file from where the request was saved, without asking.
// When it is not there, the user picks it, starting in that same place.
async function load() {
  error.value = "";
  try {
    if (folder) {
      loading.value = true;
      const done = await Airgap.loadFromFolder(exchange, folder);
      loading.value = false;
      if (done) return;
    }
    const text = await Airgap.pickFile();
    if (text === null) picker.value?.click();
    else if (text !== undefined) Airgap.submit(exchange, text);
  } catch (err: any) {
    console.error(err);
    error.value = err.message;
  } finally {
    loading.value = false;
  }
}

async function upload(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  // Lets the same file be chosen again after an error.
  input.value = "";
  if (!file) return;
  error.value = "";
  try {
    Airgap.submit(exchange, await file.text());
  } catch (err: any) {
    console.error(err);
    error.value = err.message;
  }
}
</script>

<style scoped>
.airgap {
  display: flex;
  flex-direction: column;
}
.airgap-title {
  padding: 18px 18px 6px;
  font-size: 17px;
  font-weight: 500;
  line-height: 1.35;
}
.airgap-via {
  padding: 6px 18px 0;
}
.airgap-body {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 12px 18px 18px;
  color: rgb(var(--v-theme-text-body));
  font-size: 14px;
  line-height: 1.45;
}
.airgap-step {
  display: flex;
  gap: 14px;
}
.airgap-num {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 1px solid rgb(var(--v-theme-border-strong));
  font-size: 13px;
  font-weight: 500;
}
.airgap-text {
  min-width: 0;
}
.airgap-file {
  margin-top: 8px;
  font-size: 12px;
  color: rgb(var(--v-theme-text-muted));
  word-break: break-all;
}
.airgap-tip {
  margin-top: 8px;
  font-size: 12.5px;
  color: rgb(var(--v-theme-text-muted));
  word-break: break-word;
}
.airgap-expiry {
  font-size: 12.5px;
  color: rgb(var(--v-theme-text-muted));
}
</style>
