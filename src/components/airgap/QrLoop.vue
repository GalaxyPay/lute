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
// Shows a payload as an endless loop of QR codes (see utils/qrstream), for
// the Lute Airgap phone app to scan. Drawn on a canvas: the extension's
// content security policy blocks blob: images.
import encodeQR from "qr";
import { QrEncoder } from "@/utils/qrstream";
import { set } from "@/dbLute";

const props = withDefaults(
  defineProps<{ payload: Uint8Array; size?: number }>(),
  { size: 280 }
);

/** Codes per second. Slower suits poor light and older phones. */
const SPEEDS = [2, 4, 6, 8, 12];
// The last speed chosen is remembered with the other settings.
const store = useAppStore();
const saved = SPEEDS.indexOf(store.airgapQrSpeed);
const speed = ref(saved >= 0 ? saved : SPEEDS.length - 1);
const canvas = ref<HTMLCanvasElement>();
const blocks = ref(0);
const error = ref("");
let encoder: QrEncoder | undefined;
let timer: ReturnType<typeof setInterval> | undefined;

function draw(text: string) {
  const el = canvas.value;
  const ctx = el?.getContext("2d");
  if (!el || !ctx) return;
  const modules = encodeQR(text, "raw", { ecc: "low", border: 2 });
  const px = Math.round(props.size * (window.devicePixelRatio || 1));
  if (el.width !== px) el.width = el.height = px;
  const cell = px / modules.length;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = "#000";
  modules.forEach((row, y) =>
    row.forEach((dark, x) => {
      // Rounding outwards leaves no hairline gaps between neighboring modules.
      if (dark)
        ctx.fillRect(
          Math.floor(x * cell),
          Math.floor(y * cell),
          Math.ceil(cell),
          Math.ceil(cell)
        );
    })
  );
}

function start() {
  clearInterval(timer);
  if (!encoder) return;
  const enc = encoder;
  draw(enc.next());
  timer = setInterval(() => draw(enc.next()), 1000 / SPEEDS[speed.value]!);
}

watch(speed, (i) => {
  start();
  const s = SPEEDS[i]!;
  store.airgapQrSpeed = s;
  // Not remembered if this fails; the loop still runs at this speed.
  set("app", "airgapQrSpeed", s).catch(() => {});
});

watch(
  () => props.payload,
  async (payload) => {
    clearInterval(timer);
    error.value = "";
    try {
      encoder = await QrEncoder.create(payload);
      blocks.value = encoder.blocks;
      start();
    } catch (err: any) {
      console.error(err);
      encoder = undefined;
      error.value = err.message;
    }
  },
  { immediate: true }
);

onBeforeUnmount(() => clearInterval(timer));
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
