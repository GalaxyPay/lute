<template>
  <div class="qr-scan">
    <template v-if="access === 'allow'">
      <div class="qr-help">
        Lute needs the camera to read the codes your phone shows. The browser
        asks for it only in a tab: allow it there once, and the camera starts
        here.
      </div>
      <div>
        <v-btn
          variant="flat"
          :prepend-icon="mdiCamera"
          text="Allow the camera"
          @click="openCameraPage()"
        />
      </div>
    </template>
    <template v-else-if="access === 'blocked'">
      <div class="qr-help">
        The camera is blocked for Lute.
        <template v-if="isFirefox">
          To allow it, open Firefox's Settings, then Privacy &amp; Security,
          then Permissions: Camera, and remove Lute's entry. Or use the USB
          stick instead.
        </template>
        <template v-else>
          To allow it, open Lute's site settings, set Camera to Allow, and come
          back. Or use the USB stick instead.
        </template>
      </div>
      <div v-if="!isFirefox">
        <v-btn
          variant="flat"
          :prepend-icon="mdiCog"
          text="Open site settings"
          @click="openSettings()"
        />
      </div>
    </template>
    <template v-else>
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
    </template>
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
//
// In the extension, the camera is first checked for permission: a side
// panel or popup cannot show the browser's prompt, so the user allows the
// camera in a tab of Lute's own instead (see utils/cameraAccess).
import { isFirefox } from "@/ext/env";
import {
  type CameraAccess,
  cameraAccess,
  cameraPermission,
  cameraSettingsUrl,
} from "@/utils/cameraAccess";
import { openPermissionsPage } from "@/utils/permissionsPage";
import {
  CameraError,
  type QrScan,
  scanQrLoop,
} from "@galaxypay/lute-airgap/qr-dom";
import { mdiCamera, mdiCog } from "@mdi/js";

const emit = defineEmits<{ payload: [bytes: Uint8Array] }>();

const store = useAppStore();
const video = ref<HTMLVideoElement>();
const running = ref(false);
const error = ref("");
const known = ref(0);
const blocks = ref(0);
const foreign = ref(false);
// Undecided until the permission has been read; the web app always scans.
const access = ref<CameraAccess | undefined>(store.isWeb ? "scan" : undefined);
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
let permission: PermissionStatus | undefined;
let unmounted = false;

async function begin() {
  access.value = "scan";
  error.value = "";
  // The video element is drawn once access is "scan".
  await nextTick();
  const el = video.value;
  if (!el || unmounted || scan) return;
  el.addEventListener("playing", () => (running.value = true));
  const mine = scanQrLoop(el, {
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
  scan = mine;
  try {
    emit("payload", await mine.result);
  } catch (err: any) {
    if (err?.name === "AbortError") return; // closed
    if (!store.isWeb && err instanceof CameraError && err.reason === "denied") {
      // Refused without a prompt, or blocked: send the user to allow it.
      access.value = cameraAccess(permission?.state, "denied");
      return;
    }
    console.error(err);
    error.value = err.message;
  } finally {
    running.value = false;
    if (scan === mine) scan = undefined;
  }
}

/**
 * Acts on the permission as it is now: once the permissions page has allowed it,
 * the scan starts by itself.
 */
function recheck() {
  if (unmounted || access.value === "scan") return;
  // Without a status (Firefox), only trying the camera tells.
  if (!permission) return void begin();
  const next = cameraAccess(permission.state);
  if (next === "scan") begin();
  else access.value = next;
}

function openCameraPage() {
  openPermissionsPage("camera");
}

function openSettings() {
  browser.tabs.create({ url: cameraSettingsUrl(browser.runtime.id) });
}

onMounted(async () => {
  if (store.isWeb) return begin();
  permission = await cameraPermission();
  if (unmounted) return;
  permission?.addEventListener("change", recheck);
  // A fallback for browsers that do not report the change.
  window.addEventListener("focus", recheck);
  const first = cameraAccess(permission?.state);
  if (first === "scan") begin();
  else access.value = first;
});

onBeforeUnmount(() => {
  unmounted = true;
  clearTimeout(clearRetry);
  permission?.removeEventListener("change", recheck);
  window.removeEventListener("focus", recheck);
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
.qr-help {
  font-size: 14px;
  line-height: 1.45;
  color: rgb(var(--v-theme-text-body));
}
.qr-status {
  font-size: 12.5px;
  color: rgb(var(--v-theme-text-muted));
}
</style>
