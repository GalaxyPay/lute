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
// Reads an animated QR loop (see utils/qrstream) from the webcam and emits
// the file it carries, as bytes. What it emits is checked by the caller,
// exactly as a file read from the stick would be.
import { decodeQR } from "qr/decode.js";
import { MAX_FILE_BYTES } from "@/utils/airgapFormat";
import { QrDecoder } from "@/utils/qrstream";

const emit = defineEmits<{ payload: [bytes: Uint8Array] }>();

/** Frames are scaled down to this width before decoding, to keep up. */
const MAX_WIDTH = 960;
/** Least time between two decodes, in milliseconds. */
const INTERVAL = 50;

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

let stream: MediaStream | undefined;
let frame = 0;
let last = 0;
let done = false;
const decoder = new QrDecoder(MAX_FILE_BYTES);
const work = document.createElement("canvas");

function cameraError(err: any): string {
  switch (err?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Camera access was refused. Allow it in the browser's settings for this site, or use the USB stick instead.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "No camera was found. Use the USB stick instead.";
    case "NotReadableError":
      return "The camera is in use by another app. Close it and try again.";
  }
  return `The camera could not be started: ${err?.message ?? err}`;
}

async function startCamera() {
  try {
    if (!navigator.mediaDevices?.getUserMedia)
      throw new DOMException("", "NotFoundError");
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: "environment",
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    });
    if (!video.value) return stop();
    video.value.srcObject = stream;
    await video.value.play();
    running.value = true;
    frame = requestAnimationFrame(tick);
  } catch (err) {
    console.error(err);
    error.value = cameraError(err);
    stop();
  }
}

function stop() {
  cancelAnimationFrame(frame);
  stream?.getTracks().forEach((t) => t.stop());
  stream = undefined;
  running.value = false;
}

function tick(now: number) {
  if (done) return;
  frame = requestAnimationFrame(tick);
  const v = video.value;
  if (!v || now - last < INTERVAL || v.readyState < 2 || !v.videoWidth) return;
  last = now;
  const scale = Math.min(1, MAX_WIDTH / v.videoWidth);
  const w = Math.round(v.videoWidth * scale);
  const h = Math.round(v.videoHeight * scale);
  if (work.width !== w || work.height !== h) {
    work.width = w;
    work.height = h;
  }
  const ctx = work.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  ctx.drawImage(v, 0, 0, w, h);
  let text: string;
  try {
    text = decodeQR(ctx.getImageData(0, 0, w, h));
  } catch {
    return; // no code in this frame
  }
  const added = decoder.add(text);
  foreign.value = added === "notOurs";
  known.value = decoder.progress.known;
  blocks.value = decoder.progress.blocks;
  if (decoder.progress.complete) finish();
}

async function finish() {
  done = true;
  try {
    const bytes = await decoder.payload();
    stop();
    emit("payload", bytes);
  } catch (err: any) {
    // The decoder has started over; keep scanning.
    error.value = err.message;
    known.value = 0;
    blocks.value = 0;
    done = false;
    frame = requestAnimationFrame(tick);
    setTimeout(() => (error.value = ""), 4000);
  }
}

onMounted(startCamera);
onBeforeUnmount(() => {
  done = true;
  stop();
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
