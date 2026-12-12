<template>
  <div class="qr-loop">
    <canvas
      ref="canvas"
      class="qr-canvas"
      :style="{ width: `${size}px`, height: `${size}px` }"
      role="img"
      aria-label="Animated QR code for Lute Airgap"
    />
    <div v-if="error" class="qr-error">{{ error }}</div>
    <div v-else class="qr-controls">
      <v-btn
        size="small"
        variant="text"
        :disabled="speed === 0"
        text="Slower"
        @click="speed--"
      />
      <span class="qr-info">
        {{ blocks }} codes &middot; {{ SPEEDS[speed] }}/s
      </span>
      <v-btn
        size="small"
        variant="text"
        :disabled="speed === SPEEDS.length - 1"
        text="Faster"
        @click="speed++"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
// Shows a payload as an endless loop of QR codes, for the Lute Airgap phone
// app to scan. Drawing and encoding are @galaxypay/lute-airgap's; this adds
// the speed control, remembered with the other settings.
import {
  DEFAULT_QR_SPEED,
  type QrLoop,
  QR_SPEEDS,
  showQrLoop,
} from "@galaxypay/lute-airgap/qr-dom";
import { set } from "@/dbLute";
import { FormatError } from "@galaxypay/lute-airgap/format";

const props = withDefaults(
  defineProps<{ payload: Uint8Array; size?: number }>(),
  { size: 280 }
);

const SPEEDS = QR_SPEEDS;
const store = useAppStore();
const saved = SPEEDS.findIndex((s) => s === store.airgapQrSpeed);
const speed = ref(
  saved >= 0 ? saved : SPEEDS.findIndex((s) => s === DEFAULT_QR_SPEED)
);
const canvas = ref<HTMLCanvasElement>();
const blocks = ref(0);
const error = ref("");
let loop: QrLoop | undefined;
// Bumped on every start and stop. A start still awaiting showQrLoop when a
// newer start or the unmount comes along is stale: it stops what it started
// instead of drawing over the newer loop.
let generation = 0;

watch(speed, (i) => {
  const s = SPEEDS[i]!;
  loop?.setSpeed(s);
  store.airgapQrSpeed = s;
  // Not remembered if this fails; the loop still runs at this speed.
  set("app", "airgapQrSpeed", s).catch(() => {});
});

function stop() {
  generation++;
  loop?.stop();
  loop = undefined;
}

async function start(payload: Uint8Array) {
  stop();
  const mine = generation;
  error.value = "";
  if (!canvas.value) return;
  try {
    const next = await showQrLoop(canvas.value, payload, {
      speed: SPEEDS[speed.value],
      size: props.size,
    });
    if (mine !== generation) return next.stop();
    loop = next;
    blocks.value = next.blocks;
  } catch (err: any) {
    if (mine !== generation) return;
    console.error(err);
    error.value =
      err instanceof FormatError && err.code === "too-big-for-qr"
        ? "This request is too large to send as QR codes. Use the USB stick instead."
        : err.message;
  }
}

onMounted(() => start(props.payload));
watch(() => props.payload, start);
onBeforeUnmount(stop);
</script>

<style scoped>
.qr-loop {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
.qr-canvas {
  /* Always black on white, whatever the theme: phone cameras need it. */
  background: #fff;
  border-radius: 6px;
  image-rendering: pixelated;
}
.qr-controls {
  display: flex;
  align-items: center;
  gap: 4px;
}
.qr-info {
  font-size: 12px;
  color: rgb(var(--v-theme-text-muted));
}
.qr-error {
  font-size: 13px;
  color: rgb(var(--v-theme-error));
  text-align: center;
}
</style>
