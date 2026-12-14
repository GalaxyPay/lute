<template>
  <div class="ext-page airgap">
    <div class="airgap-title">Sign on your airgapped device</div>
    <!-- Chosen before the trip starts; changing it starts over. -->
    <div v-if="step === 1" class="airgap-via">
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
    <div class="airgap-steps">
      <template v-for="(label, i) in labels" :key="label">
        <div v-if="i" class="airgap-line" :class="{ done: i < step }" />
        <div
          class="airgap-num"
          :class="{ active: i + 1 === step, done: i + 1 < step }"
          :title="label"
        >
          <v-icon v-if="i + 1 < step" :icon="mdiCheck" size="14" />
          <template v-else>{{ i + 1 }}</template>
        </div>
      </template>
    </div>
    <div class="airgap-body">
      <div class="airgap-heading">
        Step {{ step }} of {{ labels.length }}: {{ labels[step - 1] }}
      </div>

      <template v-if="via === 'phone'">
        <template v-if="step === 1">
          <div>
            On the phone, open <b>Lute Airgap</b>, choose <b>Sign</b>, and point
            it at this code until it has read it.
          </div>
          <qr-loop :payload="requestBytes" />
        </template>
        <div v-else-if="step === 2">
          Check every detail on the phone: it is the screen to trust. Then slide
          to sign. The phone then shows its own code.
        </div>
        <template v-else>
          <div>Hold the phone's code up to this computer's camera.</div>
          <qr-scan v-if="scanning" @payload="scanned" />
          <div v-else>
            <v-btn
              variant="flat"
              :prepend-icon="mdiQrcodeScan"
              text="Scan again"
              @click="startScan()"
            />
          </div>
        </template>
      </template>

      <template v-else>
        <template v-if="step === 1">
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
            <span class="font-mono">{{ BRAVE_FLAG }}</span> and restart the
            browser.
          </div>
          <div>
            <v-btn
              :variant="downloaded ? 'outlined' : 'flat'"
              :prepend-icon="mdiDownload"
              :text="toFolder ? 'Save request' : 'Download request'"
              @click="save()"
            />
            <div v-if="downloaded" class="airgap-file font-mono">
              {{ savedWhere }}
            </div>
          </div>
        </template>
        <div v-else-if="step === 2">
          Start the computer from your Lute Airgap stick, plug in the transfer
          stick and choose <b>Sign a request</b>. Check every detail on that
          screen: it is the one to trust.
        </div>
        <template v-else>
          <div>
            Bring the transfer stick back, plug it in and click
            <b>Load signed file</b>. The device renamed the request to
            <span class="font-mono">{{ signedName }}</span>.
          </div>
          <div>
            <v-btn
              variant="flat"
              :prepend-icon="mdiUpload"
              :loading="loading"
              text="Load signed file"
              @click="load()"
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
      </template>

      <v-alert
        v-if="error"
        type="error"
        variant="tonal"
        density="compact"
        :text="error"
      />
      <div v-if="expiry" class="airgap-expiry">{{ expiry }}</div>
      <div v-if="isSignIn" class="airgap-expiry">
        Signing in needs Lute Airgap 0.16 or later on the device.
      </div>
    </div>
    <div class="ext-footer">
      <v-btn
        size="large"
        variant="text"
        text="Cancel"
        @click="Airgap.cancel()"
      />
      <v-spacer />
      <v-btn
        v-if="step > 1"
        size="large"
        variant="outlined"
        text="Back"
        @click="step--"
      />
      <v-btn
        v-if="step < labels.length"
        size="large"
        variant="flat"
        text="Next"
        :disabled="!canNext"
        @click="step++"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import Algo from "@/services/Algo";
import Airgap, { scanErrorMessage } from "@/services/Airgap";
import { set } from "@/dbLute";
import QrLoop from "@/components/airgap/QrLoop.vue";
import QrScan from "@/components/airgap/QrScan.vue";
import { TRANSFER_DIR } from "@galaxypay/lute-airgap/format";
import { SigningRequest } from "@galaxypay/lute-airgap/session";
import {
  BRAVE_FLAG,
  braveWithoutFolders,
  canSaveToFolder,
  download,
  loadFromFolder,
  pickFile,
  readFileBytes,
  saveToFolder,
} from "@galaxypay/lute-airgap/web";
import {
  mdiCellphone,
  mdiCheck,
  mdiDownload,
  mdiQrcodeScan,
  mdiUpload,
  mdiUsbFlashDrive,
} from "@mdi/js";

const store = useAppStore();
// Captured once: SignView and the sign-in page key this component by
// request id. It carries transactions or an ARC-60 sign-in; both travel and
// are answered alike.
const request = store.airgap!;
const isSignIn = !(request instanceof SigningRequest);
// `bytes` encodes the text afresh on every read: a new array on every
// render would restart the QR loop.
const requestBytes = request.bytes;
const requestName = request.fileName;
const signedName = request.signedFileName;
const toFolder = canSaveToFolder();
const braveTip = braveWithoutFolders();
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

// One step on screen at a time, so nothing the user needs (the scan's
// progress, the load button) sits below the fold.
const STEPS = {
  phone: ["Show the request", "Sign on the phone", "Scan the signed code"],
  stick: ["Save the request", "Sign on the device", "Load the signed file"],
} as const;
const step = ref(1);
const labels = computed(() => STEPS[via.value]);
// The stick's trip cannot go on until the request is saved.
const canNext = computed(
  () => !(via.value === "stick" && step.value === 1 && !downloaded.value)
);

watch(via, (v) => {
  step.value = 1;
  store.airgapVia = v;
  // Not remembered if this fails; nothing else depends on it.
  set("app", "airgapVia", v).catch(() => {});
});

// Each step starts clean. The camera runs only on the phone's last step,
// and starts by itself there.
watch(
  [via, step],
  () => {
    error.value = "";
    scanning.value = via.value === "phone" && step.value === 3;
  },
  { immediate: true }
);

function startScan() {
  error.value = "";
  scanning.value = true;
}

// The phone's code carries the signed file, checked exactly as the file
// from the stick would be; only the wording of a refusal differs.
async function scanned(bytes: Uint8Array) {
  scanning.value = false;
  try {
    // A sign-in's submit is async: it verifies the signature.
    await request.submit(bytes);
  } catch (err: any) {
    console.error(err);
    error.value = scanErrorMessage(err, "signed");
  }
}

// Transactions are only good until their last valid round. Tell the user
// roughly how long the trip to the device may take. A sign-in has no round.
const SECONDS_PER_ROUND = 2.8;
onMounted(async () => {
  if (!(request instanceof SigningRequest)) return;
  try {
    const status = await Algo.algod.status().do();
    const rounds = Number(request.lastValid - BigInt(status.lastRound));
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
    download(request);
    downloaded.value = true;
    savedWhere.value = requestName;
    return;
  }
  try {
    const saved = await saveToFolder(request);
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
      const done = await loadFromFolder(request, folder);
      loading.value = false;
      if (done) return;
    }
    const text = await pickFile();
    if (text === null) picker.value?.click();
    else if (text !== undefined) await request.submit(text);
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
    // Refused before reading if larger than any file the device writes.
    await request.submit(await readFileBytes(file));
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
.airgap-steps {
  display: flex;
  align-items: center;
  padding: 14px 18px 0;
}
.airgap-line {
  flex: 1;
  height: 1px;
  margin: 0 6px;
  background: rgb(var(--v-theme-border-strong));
}
.airgap-line.done {
  background: rgb(var(--v-theme-primary-fill));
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
  color: rgb(var(--v-theme-text-muted));
}
.airgap-num.active {
  border-color: rgb(var(--v-theme-primary));
  color: rgb(var(--v-theme-primary));
}
.airgap-num.done {
  border-color: rgb(var(--v-theme-primary-fill));
  background: rgb(var(--v-theme-primary-fill));
  color: #fff;
}
.airgap-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 14px 18px 18px;
  color: rgb(var(--v-theme-text-body));
  font-size: 14px;
  line-height: 1.45;
}
.airgap-heading {
  font-weight: 500;
}
.airgap-file {
  margin-top: 8px;
  font-size: 12px;
  color: rgb(var(--v-theme-text-muted));
  word-break: break-all;
}
.airgap-tip {
  font-size: 12.5px;
  color: rgb(var(--v-theme-text-muted));
  word-break: break-word;
}
.airgap-expiry {
  font-size: 12.5px;
  color: rgb(var(--v-theme-text-muted));
}
</style>
