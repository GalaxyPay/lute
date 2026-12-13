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
        <template v-else-if="matched">
          <div>
            {{
              matched.stored.signed
                ? "Lute has this request, signed and not yet sent. It was made"
                : "The file answers this request, made"
            }}
            {{ new Date(matched.stored.created).toLocaleString() }} on
            {{ matched.stored.network }}. Check it is the one you mean to send:
          </div>
          <v-list density="compact" class="finish-txns">
            <v-list-item v-for="(t, i) in matched.txns" :key="i">
              <v-list-item-title>
                {{ t.type }}
                <template v-if="t.amount"
                  >: {{ t.amount }} {{ t.unit }}</template
                >
              </v-list-item-title>
              <v-list-item-subtitle>
                from {{ t.from }}
                <template v-if="t.to"> to {{ t.to }}</template>
              </v-list-item-subtitle>
              <v-list-item-subtitle v-if="t.rekeyTo" class="text-error">
                rekeys the account to {{ t.rekeyTo }}
              </v-list-item-subtitle>
              <v-list-item-subtitle
                v-if="t.closeRemainderTo"
                class="text-error"
              >
                closes the balance to {{ t.closeRemainderTo }}
              </v-list-item-subtitle>
            </v-list-item>
          </v-list>
          <div class="finish-actions">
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
        <template v-else-if="open">
          <template v-if="ready.length">
            <div>Signed and not yet sent. Pick one to review and send it:</div>
            <v-list density="compact" class="finish-txns">
              <v-list-item
                v-for="r in ready"
                :key="r.stored.id"
                :disabled="busy"
                @click="pick(r.stored)"
              >
                <v-list-item-title>{{ r.summary }}</v-list-item-title>
                <v-list-item-subtitle>
                  made {{ new Date(r.stored.created).toLocaleString() }}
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
            <div v-if="open > ready.length">
              Or load the signed file of another request:
            </div>
          </template>
          <qr-scan v-if="scanning && open > ready.length" @payload="scanned" />
          <div v-if="open > ready.length" class="finish-actions">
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
// against the kept request (services/AirgapPending) and what it holds is
// shown; once the user confirms, it is sent as any signed group is. A
// request signed in a window whose send did not go through needs no file:
// Lute kept the signed group, and lists it here to send or discard.
import QrScan from "@/components/airgap/QrScan.vue";
import { scanErrorMessage } from "@/services/Airgap";
import {
  checkSigned,
  forgetRequest,
  pendingRequests,
} from "@/services/AirgapPending";
import Algo from "@/services/Algo";
import type { AccountInfo, StoredAirgapRequest } from "@/types";
import { formatTxn } from "@/utils/formatTxn";
import { send } from "@/utils/send";
import { FormatError } from "@galaxypay/lute-airgap/format";
import { readFileBytes } from "@galaxypay/lute-airgap/web";
import {
  mdiClose,
  mdiDeleteOutline,
  mdiQrcodeScan,
  mdiSend,
  mdiUpload,
} from "@mdi/js";
import { decodeSignedTransaction, type modelsv2 } from "algosdk";

const props = defineProps<{ account?: AccountInfo }>();
const emit = defineEmits(["close"]);

const store = useAppStore();
const picker = ref<HTMLInputElement>();
const scanning = ref(false);
const busy = ref(false);
const error = ref("");
// How many requests are open on this network; undefined while loading.
const open = ref<number>();
// The kept request a loaded file answers, checked and waiting for the
// user's go-ahead, with its transactions as the list shows them.
const matched = ref<{
  stored: StoredAirgapRequest;
  blobs: Uint8Array[];
  txns: (ReturnType<typeof formatTxn> & { unit: string })[];
}>();
// The requests signed already, in a window whose send did not go through:
// Lute still has each signed group, checked when it arrived.
const ready = ref<{ stored: StoredAirgapRequest; summary: string }[]>([]);
// The listed request whose Discard is waiting for a second click.
const discarding = ref<string>();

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
    matched.value = undefined;
    ready.value = [];
    discarding.value = undefined;
    if (!acct) return;
    try {
      const network = store.networkName;
      const live = await pendingRequests(network, await round());
      const here = live.filter((r) => r.network === network);
      open.value = here.length;
      ready.value = here
        .filter((r) => r.signed)
        .map((stored) => ({ stored, summary: summarize(stored.signed!) }));
    } catch (err: any) {
      console.error(err);
      error.value = err.message;
    }
  },
  { immediate: true }
);

/** One line naming a signed group in the list; show() gives the detail. */
function summarize(blobs: Uint8Array[]) {
  try {
    const first = formatTxn(
      decodeSignedTransaction(blobs[0]!).txn,
      undefined,
      ""
    );
    const more = blobs.length > 1 ? ` and ${blobs.length - 1} more` : "";
    return `${first.type} from ${first.from}${more}`;
  } catch {
    return "Signed request";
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
  try {
    await forgetRequest(id);
    gone(id);
  } catch (err: any) {
    console.error(err);
    error.value = err.message;
  }
}

/** A request that is no longer kept leaves the list and the count. */
function gone(id: string) {
  ready.value = ready.value.filter((r) => r.stored.id !== id);
  open.value = Math.max(0, (open.value ?? 1) - 1);
  discarding.value = undefined;
  matched.value = undefined;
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
    error.value =
      scanned && !(err instanceof FormatError && err.code === "wrong-request")
        ? scanErrorMessage(err, "signed")
        : err.message;
  } finally {
    busy.value = false;
  }
}

/** Shows what a checked, signed request would send, for the user to confirm. */
async function show(checked: {
  stored: StoredAirgapRequest;
  blobs: Uint8Array[];
}) {
  const unit = store.isVoi ? "VOI" : "ALGO";
  const txns = await Promise.all(
    checked.blobs.map(async (blob) => {
      const txn = decodeSignedTransaction(blob).txn;
      const id = txn.assetTransfer?.assetIndex;
      let asset: modelsv2.Asset | undefined;
      if (id != null) {
        try {
          asset = await Algo.algod.getAssetByID(id).do();
        } catch {
          // Shown by id below, with the raw amount.
        }
      }
      const f = formatTxn(txn, asset, unit);
      return {
        ...f,
        amount:
          id != null && !asset ? String(txn.assetTransfer!.amount) : f.amount,
        unit: id == null ? unit : (f.asset ?? `base units of asset ${id}`),
      };
    })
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
    await send(m.blobs);
    await forgetRequest(m.stored.id);
    gone(m.stored.id);
    // Stays open while other requests are still waiting.
    if (!open.value) close();
  } catch (err: any) {
    console.error(err);
    if (/already in ledger/i.test(String(err?.message))) {
      // Sent before, from the window that made it or from here.
      await forgetRequest(m.stored.id).catch(() => {});
      gone(m.stored.id);
      error.value = "This request has already been sent.";
    } else {
      // Still kept: the same file can be tried again.
      error.value = `Could not send: ${err.message}`;
    }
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
  matched.value = undefined;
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
.finish-txns {
  padding: 0;
  background: transparent;
}
.finish-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
