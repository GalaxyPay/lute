<!--
  Lute - An Algorand Wallet
  Copyright (C) 2025  Galaxy Pay, LLC

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as published by
  the Free Software Foundation, either version 3 of the License, or
  (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program.  If not, see <http://www.gnu.org/licenses/>.
-->

<template>
  <v-app>
    <AppBar v-if="showAppBar" />
    <AppNav />
    <v-main>
      <div v-show="!dappLinkProblem" style="display: contents">
        <router-view />
      </div>
      <DappLinkError v-if="dappLinkProblem" :problem="dappLinkProblem" />
      <SignDialog />
    </v-main>
    <v-overlay v-model="store.overlay" persistent />
    <Snackbar v-if="!store.showDialogSnack" />
  </v-app>
</template>

<script lang="ts" setup>
import type { AccountHD, MsgpackHD } from "@/types";
import { pruneRequests } from "@/services/AirgapPending";
import Algo from "@/services/Algo";
import Sync from "@/services/Sync";
import Unlock from "@/services/Unlock";
import { dappLinkProblem, fetchAsync, refresh } from "@/utils";
import { decodeMsgpack, modelsv2 } from "algosdk";
import { useRoute } from "vue-router";
import { useDisplay } from "vuetify";

const store = useAppStore();
const route = useRoute();
const { mdAndUp } = useDisplay();
// On wide web layouts the logo sits in the permanent drawer instead.
const showAppBar = computed(
  () => !(store.isWeb && mdAndUp.value && !route.meta.modal)
);

function optionsRefreshListener() {
  browser.runtime.onMessage.addListener(async (message: any) => {
    if (message?.action === "optionsRefresh") {
      await store.getCache();
      store.$patch({
        info: message.info.map((i: MsgpackHD) => {
          const ai: AccountHD = decodeMsgpack(
            Uint8Array.fromBase64(i.ai),
            modelsv2.Account
          );
          ai.addrIdx = i.hd.addrIdx;
          ai.sibling = i.hd.sibling;
          return ai;
        }),
        infoNetwork: message.infoNetwork,
      });
      store.nsObj = JSON.parse(message.nsObj);
      goldCheck();
    }
  });
}

onBeforeMount(async () => {
  store.loading++;
  if (!store.isWeb) {
    optionsRefreshListener();
    Sync.watch(store.getCache);
    Unlock.watch();
  }
  await store.getCache();
  await Unlock.isUnlocked();
  if (!route.meta.modal) {
    void pruneAirgapRequests();
    store.refresh++;
    store.tinyman = await fetchAsync(
      "https://asa-list.tinyman.org/assets.json"
    );
  }
  store.loading--;
});

/**
 * Deletes the Airgap requests kept for finishing later that have expired,
 * so one the user never came back for does not stay in the profile. The
 * node is asked for its round only if a request is kept on this network.
 */
async function pruneAirgapRequests() {
  try {
    await pruneRequests(store.networkName, async () => {
      try {
        return (await Algo.algod.status().do()).lastRound;
      } catch {
        // Without a round, age alone expires a request.
        return undefined;
      }
    });
  } catch (err) {
    console.error(err);
  }
}

async function goldCheck() {
  if (store.theme === "gold") {
    if (!store.isLutier && store.network.lutier) {
      await store.setTheme("dark");
    }
  }
}

watch(
  () => store.refresh,
  async () => {
    await refresh();
    goldCheck();
  }
);
</script>
