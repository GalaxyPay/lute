<template>
  <div class="dialog-body airgap">
    <template v-if="!found">
      <div class="airgap-text">
        Keys for an Airgap account stay on a
        <b>Lute Airgap</b> USB stick, in a computer with no network. Lute only
        learns the address, and signs by passing files on a second stick.
        <a :href="AIRGAP_DOCS_URL" target="_blank" rel="noopener">
          Learn how Lute Airgap works
        </a>
      </div>
      <div v-if="scanning" class="airgap-text">
        On the phone, choose <b>Send accounts to Lute</b>, and hold it up to
        this computer's camera.
      </div>
      <qr-scan v-if="scanning" @payload="scanned" />
      <div v-else class="airgap-text">
        On the device, choose <b>Send accounts to Lute</b>, then pick the file
        it wrote:
        <span class="font-mono">{{ TRANSFER_DIR }}/{{ ACCOUNTS_FILE }}</span
        >. With the phone app, scan its code instead.
      </div>
      <input
        ref="picker"
        type="file"
        accept=".json,application/json"
        hidden
        @change="upload"
      />
    </template>
    <template v-else>
      <div class="airgap-text">
        Check each address against the one shown on the device before adding it.
      </div>
      <v-list class="pa-0" density="compact">
        <v-list-item
          v-for="a in found"
          :key="a.addr"
          class="airgap-item"
          :disabled="a.exists"
          @click="a.selected = !a.selected"
        >
          <template #prepend>
            <v-checkbox-btn
              :model-value="a.selected && !a.exists"
              :disabled="a.exists"
              tabindex="-1"
            />
          </template>
          <v-list-item-title>
            {{ a.name || formatAddr(a.addr) }}
            <span class="tag ml-1">
              {{ a.type === "falcon25" ? "Falcon25" : "Algo25" }}
            </span>
          </v-list-item-title>
          <v-list-item-subtitle class="font-mono airgap-addr">
            {{ a.addr }}
          </v-list-item-subtitle>
          <v-list-item-subtitle v-if="a.exists">
            Already in wallet
          </v-list-item-subtitle>
        </v-list-item>
      </v-list>
    </template>
    <v-alert
      v-if="error"
      type="error"
      variant="tonal"
      density="compact"
      :text="error"
    />
  </div>
  <v-card-actions>
    <template v-if="!found">
      <v-btn
        v-if="scanning"
        variant="text"
        text="Back"
        @click="scanning = false"
      />
      <v-btn
        v-else
        variant="text"
        :prepend-icon="mdiQrcodeScan"
        text="Scan from phone"
        @click="startScan()"
      />
      <v-btn
        variant="flat"
        text="Choose accounts file"
        @click="picker?.click()"
      />
    </template>
    <v-btn
      v-else
      variant="flat"
      :text="`Add ${count || ''}`"
      :disabled="!count"
      @click="add()"
    />
  </v-card-actions>
</template>

<script lang="ts" setup>
import QrScan from "@/components/airgap/QrScan.vue";
import { set } from "@/dbLute";
import { mdiQrcodeScan } from "@mdi/js";
import Airgap, { AIRGAP_DOCS_URL } from "@/services/Airgap";
import type { LuteAccount } from "@/types";
import { deepClone, formatAddr } from "@/utils";
import {
  ACCOUNTS_FILE,
  type AirgapAccount,
  TRANSFER_DIR,
} from "@/utils/airgapFormat";

const emit = defineEmits(["close"]);
const store = useAppStore();
const picker = ref<HTMLInputElement>();
const error = ref("");

interface Row extends AirgapAccount {
  selected: boolean;
  /** Already here with a signing key or as an Airgap account: nothing to add. */
  exists: boolean;
}
const found = ref<Row[]>();
const count = computed(
  () => found.value?.filter((a) => a.selected && !a.exists).length ?? 0
);

/** A plain watch entry can be turned into an Airgap account; others stay. */
function isWatch(a: LuteAccount) {
  return !a.airgap && !a.appId && !a.seedId && a.slot == null && !a.xpub;
}

/**
 * Whether Lute holds a key for `addr`. Read from the key stores, not
 * acctInfo, which leaves out hot accounts while the hot wallet is off and
 * accounts limited to another network.
 */
function holdsKey(addr: string) {
  return (
    store.keys.includes(addr) ||
    store.falcon25Seeds.some((s) => s.id === addr) ||
    store.keystore.some(
      (k) => k.id === `algo25:${addr}` || k.id === `falcon25:${addr}`
    )
  );
}

const scanning = ref(false);

function startScan() {
  error.value = "";
  scanning.value = true;
}

// The phone's code carries the accounts file, checked exactly as the file
// from the stick would be.
function scanned(bytes: Uint8Array) {
  scanning.value = false;
  error.value = "";
  try {
    useText(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (err: any) {
    console.error(err);
    error.value = err.message;
  }
}

async function upload(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  error.value = "";
  scanning.value = false;
  try {
    useText(await file.text());
  } catch (err: any) {
    console.error(err);
    error.value = err.message;
  }
}

/** Lists the accounts an accounts file holds, from the stick or the phone. */
function useText(text: string) {
  const accounts = Airgap.readAccounts(text);
  if (!accounts.length) throw Error("That file lists no accounts");
  found.value = accounts.map((a) => {
    const current = store.accounts.find((c) => c.addr === a.addr);
    const exists = !!current && (!isWatch(current) || holdsKey(a.addr));
    return { ...a, selected: !exists, exists };
  });
}

async function add() {
  try {
    const picked = found.value!.filter((a) => a.selected && !a.exists);
    const accts: LuteAccount[] = deepClone(store.accounts);
    for (const a of picked) {
      const fresh = Airgap.toLuteAccount(a);
      const ix = accts.findIndex((c) => c.addr === a.addr);
      // A watch entry keeps the nickname the user gave it here.
      if (ix >= 0)
        accts[ix] = {
          ...accts[ix],
          ...fresh,
          name: accts[ix]!.name ?? fresh.name,
        };
      else accts.push(fresh);
    }
    await set("app", "accounts", accts);
    await store.getCache();
    store.refresh++;
    store.setSnackbar(
      `${picked.length} Airgap account${picked.length > 1 ? "s" : ""} added`,
      "success"
    );
    emit("close");
  } catch (err: any) {
    console.error(err);
    store.setSnackbar(err.message, "error");
  }
}
</script>

<style scoped>
.airgap {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.airgap-text {
  font-size: 14px;
  line-height: 1.45;
  color: rgb(var(--v-theme-text-body));
}
.airgap-item {
  padding-inline: 4px !important;
}
.airgap-addr {
  font-size: 11px;
  word-break: break-all;
  white-space: normal;
  line-clamp: unset;
  -webkit-line-clamp: unset;
}
</style>
