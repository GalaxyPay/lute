<template>
  <div class="tab-pane pending">
    <template v-if="matched">
      <div>
        {{
          matched.stored.signed
            ? "Lute has this request, signed and not yet sent. It was made"
            : "What you loaded answers this request, made"
        }}
        {{ new Date(matched.stored.created).toLocaleString() }} on
        {{ matched.stored.network }}. Check it is the one you mean to send:
      </div>
      <v-list density="compact" class="pending-txns">
        <v-list-item v-for="(t, i) in matched.txns" :key="i">
          <v-list-item-title>
            {{ t.type }}
            <template v-if="t.amount">: {{ t.amount }} {{ t.unit }}</template>
          </v-list-item-title>
          <v-list-item-subtitle>
            from {{ t.from }}
            <template v-if="t.to"> to {{ t.to }}</template>
          </v-list-item-subtitle>
          <v-list-item-subtitle v-if="t.rekeyTo" class="text-error">
            rekeys the account to {{ t.rekeyTo }}
          </v-list-item-subtitle>
          <v-list-item-subtitle v-if="t.closeRemainderTo" class="text-error">
            closes the balance to {{ t.closeRemainderTo }}
          </v-list-item-subtitle>
        </v-list-item>
      </v-list>
      <div class="pending-actions">
        <v-btn
          variant="flat"
          :prepend-icon="mdiSend"
          :loading="busy"
          text="Send"
          @click="sendMatched()"
        />
        <v-btn
          variant="outlined"
          :disabled="busy"
          :text="matched.stored.signed ? 'Back' : 'Not this one'"
          @click="matched = undefined"
        />
      </div>
    </template>
    <template v-else>
      <div class="text-medium-emphasis">
        Requests that were on your airgapped device when Lute closed or
        reloaded. They are kept until they are sent, discarded or expired, and
        only in this browser.
      </div>
      <v-list density="compact" class="pending-txns">
        <v-list-item
          v-for="r in rows"
          :key="r.stored.id"
          :disabled="busy"
          :link="!!r.stored.signed"
          @click="r.stored.signed && pick(r.stored)"
        >
          <v-list-item-title>{{ r.summary }}</v-list-item-title>
          <v-list-item-subtitle>
            {{
              r.stored.signed
                ? "Signed, not yet sent"
                : "Waiting for the signed file or code"
            }}
            · made {{ new Date(r.stored.created).toLocaleString() }}
          </v-list-item-subtitle>
          <template #append>
            <v-btn
              v-if="discarding === r.stored.id"
              variant="text"
              color="error"
              size="small"
              text="Discard"
              @click.stop="discard(r.stored.id)"
            />
            <v-btn
              v-else
              variant="text"
              size="small"
              :icon="mdiDeleteOutline"
              title="Discard this request"
              @click.stop="discarding = r.stored.id"
            />
          </template>
        </v-list-item>
      </v-list>
      <template v-if="waiting">
        <div>
          When your device has signed, load the file it wrote, or scan the code
          the phone shows, to send it.
        </div>
        <qr-scan v-if="scanning" @payload="scanned" />
        <div class="pending-actions">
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

<script lang="ts" setup>
// Sends an Airgap request Lute started itself and then lost, as when the
// popup closed while the user was at the device. The signed file is checked
// against the kept request (services/AirgapPending) and what it holds is
// shown; once the user confirms, it is sent as any signed group is. A
// request signed in a window whose send did not go through needs no file:
// Lute kept the signed group, and it can be sent from the list.
//
// The account page reads the kept requests and passes this account's in;
// when one is sent or discarded it reads them again (pendingRevision), and
// the tab goes once none is left.
import QrScan from "@/components/airgap/QrScan.vue";
import { checkSigned, forgetRequest } from "@/services/AirgapPending";
import Algo from "@/services/Algo";
import type { StoredAirgapRequest } from "@/types";
import {
  describeSigned,
  finishErrorMessage,
  sendKept,
  summarizeKept,
  type ShownTxn,
} from "@/utils/finishAirgap";
import { send } from "@/utils/send";
import { readFileBytes } from "@galaxypay/lute-airgap/web";
import { mdiDeleteOutline, mdiQrcodeScan, mdiSend, mdiUpload } from "@mdi/js";

const props = defineProps<{ requests: StoredAirgapRequest[] }>();

const store = useAppStore();
const picker = ref<HTMLInputElement>();
const scanning = ref(false);
const busy = ref(false);
const error = ref("");
// The kept request a loaded file answers, or a signed one picked from the
// list, checked and waiting for the user's go-ahead, with its transactions
// as the list shows them.
const matched = ref<{
  stored: StoredAirgapRequest;
  blobs: Uint8Array[];
  txns: ShownTxn[];
}>();
// The listed request whose Discard is waiting for a second click.
const discarding = ref<string>();

const rows = computed(() =>
  props.requests.map((stored) => ({ stored, summary: summarizeKept(stored) }))
);
// Whether any request still needs the device's file.
const waiting = computed(() => props.requests.some((r) => !r.signed));

async function round() {
  try {
    return (await Algo.algod.status().do()).lastRound;
  } catch {
    // Without a round, only age expires a request; sending will tell.
    return undefined;
  }
}

/** Opens a listed request for review. Nothing is sent until confirmed. */
async function pick(stored: StoredAirgapRequest) {
  error.value = "";
  discarding.value = undefined;
  busy.value = true;
  try {
    await show({ stored, blobs: stored.signed! });
  } catch (err: any) {
    console.error(err);
    error.value = err.message;
  } finally {
    busy.value = false;
  }
}

/** Deletes a listed request and its signed group: the user will not send it. */
async function discard(id: string) {
  error.value = "";
  discarding.value = undefined;
  try {
    await forgetRequest(id);
  } catch (err: any) {
    console.error(err);
    error.value = err.message;
  }
}

function startScan() {
  error.value = "";
  scanning.value = true;
}

/**
 * Checks the signed file against the kept request it answers and shows what
 * it would send. Nothing is sent until the user confirms (sendMatched).
 */
async function finish(contents: Uint8Array, scanned: boolean) {
  error.value = "";
  busy.value = true;
  try {
    await show(await checkSigned(contents, store.networkName, await round()));
  } catch (err: any) {
    console.error(err);
    error.value = finishErrorMessage(err, scanned);
  } finally {
    busy.value = false;
  }
}

/** Shows what a checked, signed request would send, for the user to confirm. */
async function show(checked: {
  stored: StoredAirgapRequest;
  blobs: Uint8Array[];
}) {
  const txns = await describeSigned(
    checked.blobs,
    store.isVoi ? "VOI" : "ALGO",
    (id) => Algo.algod.getAssetByID(id).do()
  );
  matched.value = { ...checked, txns };
}

async function sendMatched() {
  const m = matched.value;
  if (!m) return;
  error.value = "";
  busy.value = true;
  try {
    store.overlay = true;
    const outcome = await sendKept(m.stored.id, m.blobs, send, forgetRequest);
    if (outcome.kind === "failed") {
      // Still kept: the same file can be tried again.
      error.value = outcome.message;
      return;
    }
    matched.value = undefined;
    if (outcome.kind === "already-sent") error.value = outcome.message;
  } catch (err: any) {
    // The request was sent, but forgetting it failed.
    console.error(err);
    error.value = err.message;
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
</script>

<style scoped>
.tab-pane {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 10px 18px 18px;
  font-size: 14px;
  line-height: 1.45;
}
.pending-txns {
  padding: 0;
  background: transparent;
}
.pending-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
