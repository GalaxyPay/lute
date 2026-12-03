<template>
  <div class="qr-scan">
    <div class="qr-view">
      <video ref="video" class="qr-video" autoplay muted playsinline />
      <div v-if="!running && !error" class="qr-overlay">
        Starting the camera…
      </div>
    </div>
    <v-progress-linear
      :model-value="percent"
      :indeterminate="running && !blocks"
      color="primary"
      height="6"
      rounded
    />
    <div class="qr-status">{{ status }}</div>
    <v-alert
      v-if="error"
      type="error"
      variant="tonal"
      density="compact"
      :text="error"
    />
  </div>
</template>

<script setup lang="ts">
// Reads an animated QR loop from the webcam and emits the file it carries,
// as bytes. Reading is @galaxypay/lute-airgap's; what this emits is checked
// by the caller, exactly as a file read from the stick would be.
import { type QrScan, scanQrLoop } from "@galaxypay/lute-airgap/qr-dom";

const emit = defineEmits<{ payload: [bytes: Uint8Array] }>();

const video = ref<HTMLVideoElement>();
const running = ref(false);
const error = ref("");
const known = ref(0);
const blocks = ref(0);
const foreign = ref(false);
const percent = computed(() =>
  blocks.value ? (100 * known.value) / blocks.value : 0
);
const status = computed(() => {
  if (error.value) return "";
  if (blocks.value)
    return `${known.value} of ${blocks.value} read. Hold steady.`;
  if (foreign.value) return "That QR code is not from Lute Airgap.";
  return "Point the camera at the code on the phone.";
});

let scan: QrScan | undefined;
let clearRetry: ReturnType<typeof setTimeout> | undefined;

onMounted(async () => {
  const el = video.value!;
  el.addEventListener("playing", () => (running.value = true));
  scan = scanQrLoop(el, {
    onProgress(p) {
      known.value = p.known;
      blocks.value = p.blocks;
      foreign.value = p.foreign;
      if (p.retry) {
        // The codes read did not make a file; the scan has started over.
        error.value = p.retry;
        clearTimeout(clearRetry);
        clearRetry = setTimeout(() => (error.value = ""), 4000);
      }
    },
  });
  try {
    emit("payload", await scan.result);
  } catch (err: any) {
    if (err?.name === "AbortError") return; // closed
    console.error(err);
    error.value = err.message;
  } finally {
    running.value = false;
  }
});

onBeforeUnmount(() => {
  clearTimeout(clearRetry);
  scan?.stop();
});
</script>

<style scoped>
.qr-scan {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.qr-view {
  position: relative;
  width: 100%;
  aspect-ratio: 4 / 3;
  border-radius: 6px;
  overflow: hidden;
  background: #000;
}
.qr-video {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.qr-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  font-size: 13px;
}
.qr-status {
  font-size: 12.5px;
  color: rgb(var(--v-theme-text-muted));
}
</style>
