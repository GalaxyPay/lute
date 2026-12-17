<template>
  <device-selector v-if="store.device.showSelector" />
  <airgap-exchange v-else-if="store.airgap" :key="store.airgap.id" />
  <v-container v-else class="pt-0">
    <v-card :loading="loading" :disabled="loading">
      <template v-if="!loading && luteData?.siwa">
        <v-container>
          <div class="text-h5">
            {{ luteData.stdSignData.domain }} wants you to sign in with your
            Algorand account:
          </div>
          <div class="font-mono text-caption">
            {{ luteData.siwa.account_address }}
          </div>
          <v-chip
            size="x-small"
            @click="viewRaw = !viewRaw"
            :text="viewRaw ? 'View summary' : 'View raw'"
          />
          <v-container v-show="viewRaw" class="px-0">
            <pre>{{ luteData.siwa }}</pre>
          </v-container>
          <v-container v-show="!viewRaw" class="px-0">
            <v-row v-if="luteData.siwa.statement">
              <v-col>
                {{ luteData.siwa.statement }}
              </v-col>
            </v-row>
            <v-row>
              <v-col>
                <pre>{{ msg }}</pre>
              </v-col>
            </v-row>
          </v-container>
          <v-alert
            v-if="luteData.signerError"
            type="error"
            variant="tonal"
            density="compact"
            class="mb-4"
            title="Lute cannot sign this request"
            :text="luteData.signerError.message"
          />
          <v-row class="text-center">
            <v-col>
              <v-btn
                v-if="luteData.signerError"
                variant="flat"
                size="large"
                text="Close"
                @click="luteData.rejectUnsignable()"
              />
              <v-btn
                v-else
                variant="flat"
                size="large"
                text="Sign"
                @click="passwordCheck()"
                :disabled="signing"
              />
            </v-col>
          </v-row>
        </v-container>
      </template>
    </v-card>
  </v-container>
  <password-confirm :visible="showPass" @close="handlePass" />
</template>

<script lang="ts" setup>
definePage({ meta: { modal: true } });

import LuteData from "@/classes/LuteData";
import LuteDataOld from "@/classes/LuteData.old";
import Airgap from "@/services/Airgap";
import Signer from "@/services/Signer";
import {
  requestGate,
  postReady,
  resetSidePanel,
  sendOrPostMessage,
  signDataUnsafe,
  whenLoaded,
} from "@/utils";

const store = useAppStore();
const loading = ref(true);
const signing = ref(false);
const showPass = ref(false);
const viewRaw = ref(false);
const luteData = ref<LuteData>();

let referrer: string;
let tabId: number | undefined;
let msg = "";

onMounted(() => whenLoaded(ready));

async function ready() {
  store.networkName = "MainNet";
  const message = { action: "ready", debug: store.debug };
  if (store.isWeb) {
    window.addEventListener("message", messageHandler);
    postReady(message);
  } else {
    browser.runtime.connect({ name: "luteSidepanel" });
    const params = new URLSearchParams(document.location.search);
    const name = params.get("name");
    if (!name) throw Error("Invalid Referrer");
    else referrer = name;
    tabId = Number(params.get("tabId"));
    browser.runtime.onMessage.addListener(messageHandler);
    try {
      await browser.tabs.sendMessage(tabId, message, { frameId: 0 });
    } catch {
      await resetSidePanel();
    }
  }
}

// The first "data" from the requesting dapp is the request; see requestGate.
const accept = requestGate("data");

async function messageHandler(event: any, sender?: any) {
  if (!accept(event, { isWeb: store.isWeb, sender, tabId })) return;
  if (store.isWeb) referrer = new URL(event.origin).host;
  store.signingData = true;
  if (event.data.data) {
    luteData.value = new LuteDataOld(
      event.data.data,
      event.data.metadata,
      referrer,
      tabId
    );
  } else {
    const stdSignData = !store.isWeb
      ? signDataUnsafe(event.data.stdSignData)
      : event.data.stdSignData;
    luteData.value = new LuteData(
      stdSignData,
      event.data.metadata,
      referrer,
      tabId
    );
  }
  if (store.debug) {
    console.log("[Lute Debug]", {
      signData: luteData.value.stdSignData,
      metadata: luteData.value.metadata,
    });
  }
  await luteData.value.validate();
  luteData.value.setNetwork();
  msg = luteData.value.getMessage();
  loading.value = false;
}

async function trySign(pass?: string) {
  // sign() returns false when the password failed to decrypt or
  // the unlock cache could not cover the seed;
  // fall back to the password prompt instead of failing the request.
  if ((await luteData.value!.sign(pass)) === false) showPass.value = true;
}

async function passwordCheck() {
  try {
    signing.value = true;
    // Includes HD sibling rows, which carry their parent's seed.
    const acct = store.acctInfo.find(
      (a) =>
        a.addr === luteData.value!.siwa!.account_address &&
        a.subType !== "rekey"
    );
    if ((await Signer.gate(acct ? [acct] : [])) === "password")
      showPass.value = true;
    else await trySign();
  } catch (err: any) {
    luteData.value?.handleError(err);
  }
  signing.value = false;
}

async function handlePass(success: boolean, pass: string) {
  showPass.value = false;
  if (!success) return;
  await trySign(pass);
}

window.onbeforeunload = () => {
  // A sign-in out on an airgapped device is abandoned with the window.
  Airgap.unload();
  // Closed by the window's own X: still give the dapp the reason.
  if (luteData.value?.signerError && !luteData.value.finished)
    return luteData.value.rejectUnsignable();
  const message = { action: "close", debug: store.debug };
  sendOrPostMessage(message, tabId);
};
</script>
