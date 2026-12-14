<template>
  <template v-if="step === 'connect'">
    <div class="ledger-connect">
      Plug in your Ledger, unlock it, and open the Algorand app. The browser
      lets Lute pick a device only in a tab: choose your Ledger there once, and
      its accounts show here.
    </div>
    <v-card-actions>
      <v-btn
        variant="flat"
        text="Connect a Ledger"
        @click="openPermissionsPage('ledger')"
      />
    </v-card-actions>
  </template>
  <device-selector v-else-if="step === 'select'" />
  <account-table
    v-else
    :accounts="accounts"
    :loading="loading"
    @get-addrs="getLedgerAddresses"
    @add-accounts="addAccounts"
  />
</template>

<script lang="ts" setup>
// Lists a Ledger's accounts to add. The web app asks for the device in place.
// The extension, which may run in a side panel where the browser cannot show
// its device chooser, opens a device already granted to it, and if there is
// none sends the user to the permissions page to grant one.
import { set } from "@/dbLute";
import Algo, { getAuthAccts } from "@/services/Algo";
import type { AccountSubs } from "@/types";
import { deepClone, selectDevice } from "@/utils";
import { AlgorandApp } from "@/services/LedgerApp";
import { openLedger } from "@/services/LedgerTransport";
import { LEDGER_ALLOWED, requestLedger } from "@/utils/ledgerAccess";
import { openPermissionsPage } from "@/utils/permissionsPage";

const store = useAppStore();
const loading = ref(false);
const accounts = ref<AccountSubs[]>([]);
// `connect`: no device granted yet; `select`: picking among granted ones.
const step = ref<"connect" | "select" | "accounts">("accounts");
// The device picked, kept to read further accounts from it.
let device: HIDDevice | USBDevice | undefined;
let unmounted = false;

const emit = defineEmits(["close"]);

onMounted(() => {
  if (!store.isWeb) {
    browser.runtime.onMessage.addListener(onMessage);
    const t = store.device.transport;
    // A granted Ledger reconnects, as it does on opening the Algorand app.
    if (t) navigator[t].addEventListener("connect", retry);
  }
  getLedgerAddresses(0);
});

onBeforeUnmount(() => {
  unmounted = true;
  if (!store.isWeb) {
    browser.runtime.onMessage.removeListener(onMessage);
    const t = store.device.transport;
    if (t) navigator[t].removeEventListener("connect", retry);
  }
});

function onMessage(message: any) {
  if (message === LEDGER_ALLOWED) retry();
}

/** Tries again once a device may have become available. */
function retry() {
  if (step.value === "connect" && !loading.value) getLedgerAddresses(0);
}

/**
 * Opens the transport to read accounts with, or resolves to undefined when
 * the extension has no device granted (and shows how to grant one).
 */
async function openTransport(t: "hid" | "usb") {
  if (!device && store.isWeb) {
    // The first granted device, unless the user always picks; the browser's
    // chooser when there is none.
    if (!store.ledgerSelect) {
      await store.getDevices();
      device = store.device.list[0];
    }
    device ??= await requestLedger(t);
    if (!device) throw Error("No Ledger was chosen.");
  }
  if (!device) {
    await store.getDevices();
    const list = store.device.list as (HIDDevice & USBDevice)[];
    if (!list.length) {
      step.value = "connect";
      return;
    }
    if (list.length === 1 && !store.ledgerSelect) device = list[0];
    else {
      step.value = "select";
      const picked = await selectDevice();
      // The selector may answer after the dialog closed, for another flow.
      if (unmounted) return;
      device = picked;
    }
  }
  step.value = "accounts";
  return openLedger(device);
}

async function getLedgerAddresses(startIndex: number) {
  try {
    loading.value = true;
    const t = store.device.transport;
    if (!t) {
      store.setSnackbar("This browser does not support Ledger", "error");
      emit("close");
      return;
    }
    const transport = await openTransport(t);
    if (!transport) return;
    const algoApp = new AlgorandApp(transport);
    // Each account shows as soon as it is read: a device read takes a moment.
    for (let i = startIndex; i < 4 + startIndex; i++) {
      await algoApp.getAddressAndPubKey(i).then(async (resp) => {
        const addr = resp.address.toString();
        const ai: AccountSubs = await Algo.algod.accountInformation(addr).do();
        const aa = await getAuthAccts(addr);
        ai.subs = aa;
        accounts.value.push(ai);
      });
    }
    await transport.close();
  } catch (err: any) {
    if (store.device.transport) {
      const devices = await navigator[store.device.transport].getDevices();
      const openDevices = devices.filter((d: any) => d.opened);
      if (openDevices.length) await openDevices[0]?.close();
    }
    console.error(err);
    store.setSnackbar(err.message, "error");
    emit("close");
  } finally {
    loading.value = false;
  }
}

async function addAccounts(selected: AccountSubs[]) {
  const add = selected
    .filter((a) => !store.accounts.some((acct) => acct.addr === a.address))
    .map((a) => ({
      addr: a.address,
      slot: accounts.value.findIndex((acct) => acct.address === a.address),
    }));
  const newVal = deepClone(store.accounts.concat(add));
  await set("app", "accounts", newVal);
  await store.getCache();
  store.refresh++;
  emit("close");
}
</script>

<style scoped>
.ledger-connect {
  padding: 16px 20px 4px;
  font-size: 14px;
  line-height: 1.5;
}
</style>
