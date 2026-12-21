<template>
  <v-form v-if="!reviewTxns" ref="form" @submit.prevent="propose()">
    <v-container class="send-form">
      <v-row justify="center">
        <v-col cols="12" sm="6">
          <v-autocomplete
            v-model="senderAsset"
            :items="senderAssets"
            :item-props="assetProps"
            label="Your asset"
            :rules="[required]"
            persistent-hint
            autocomplete="off"
            variant="outlined"
          />
        </v-col>
        <v-col cols="12" sm="6">
          <v-text-field
            v-model="sendAmount"
            type="number"
            label="Your amount"
            autocomplete="off"
            :rules="[required]"
          />
        </v-col>
        <v-col cols="12">
          <v-combobox
            :class="theirClass"
            v-model="receiver"
            :items="nsLookups"
            :item-props="receiverProps"
            :return-object="false"
            :label="`Their address${ns}`"
            persistent-placeholder
            spellcheck="false"
            @keyup="lookupNs(receiver)"
            :rules="[required, validAddress]"
          />
        </v-col>
        <v-col cols="12" sm="6">
          <v-autocomplete
            :class="theirClass"
            v-model="receiverAsset"
            :items="receiverAssets"
            :item-props="assetProps"
            label="Their asset"
            :rules="[required]"
            persistent-hint
            variant="outlined"
            autocomplete="off"
          />
        </v-col>
        <v-col cols="12" sm="6">
          <v-text-field
            :class="theirClass"
            v-model="receiveAmount"
            type="number"
            label="Their amount"
            :rules="[required]"
            autocomplete="off"
          />
        </v-col>
      </v-row>
    </v-container>
    <v-container class="text-center">
      <div class="text-caption text-muted">
        To propose a swap you'll sign the first transaction - this transaction
        will not be valid unless the second transaction is signed by the
        receiver
      </div>
    </v-container>
    <v-card-actions class="card-footer">
      <v-btn variant="flat" text="Propose swap" type="submit" />
    </v-card-actions>
  </v-form>
</template>

<script lang="ts" setup>
import router from "@/router";
import Algo from "@/services/Algo";
import NameService from "@/services/NameService";
import type { AccountInfo, NsLookup } from "@/types";
import { b64url, getAssetInfo, probeFee, stringToBigint } from "@/utils";
import { luteSigner, reportSignError } from "@/utils/signers";
import {
  assignGroupID,
  isValidAddress,
  makeAssetTransferTxnWithSuggestedParamsFromObject,
  makePaymentTxnWithSuggestedParamsFromObject,
  modelsv2,
  Transaction,
} from "algosdk";

const props = defineProps<{ sender: AccountInfo }>();

const store = useAppStore();
const ns = computed(() =>
  !store.nsSend
    ? ""
    : store.network.nfdUrl
      ? " or NFD"
      : store.network.envoiUrl
        ? " or EnVoi"
        : ""
);

const theirClass = "text-info";

const form = ref();
const required = (v: any) => !!v || v === 0 || "Required";
const validAddress = (v: string) => isValidAddress(v) || "Invalid address";

const receiver = ref<string>();
const nsLookups = ref<NsLookup[]>();
const senderAssets = ref<modelsv2.Asset[]>([store.nativeAsset]);
const senderAsset = ref<modelsv2.Asset>();
const receiverAssets = ref<modelsv2.Asset[]>([store.nativeAsset]);
const receiverAsset = ref<modelsv2.Asset>();
const sendAmount = ref();
const receiveAmount = ref();

defineExpose({
  senderAsset,
  sendAmount,
  receiver,
  receiverAsset,
  receiveAmount,
});

watch(
  () => props.sender,
  async (val) => {
    senderAssets.value = [store.nativeAsset];
    senderAsset.value = undefined;
    sendAmount.value = undefined;
    if (!val?.info?.assets) return;
    await Promise.all(
      val.info.assets.map(async (a) => {
        if (a.amount > 0) {
          const asset = await getAssetInfo(a.assetId, true);
          if (asset) senderAssets.value.push(asset);
        }
      })
    );
  },
  { immediate: true }
);

watch(receiver, async (val) => {
  if (!val || !isValidAddress(val)) return;
  receiverAssets.value = [store.nativeAsset];
  receiverAsset.value = undefined;
  receiveAmount.value = undefined;
  const info = await Algo.algod.accountInformation(val).do();
  if (!info.assets) return;
  await Promise.all(
    info.assets.map(async (a) => {
      if (a.amount > 0) {
        const asset = await getAssetInfo(a.assetId, true);
        if (asset) receiverAssets.value.push(asset);
      }
    })
  );
});

function receiverProps(item: any) {
  return {
    subtitle: !isValidAddress(item?.title) ? item?.value : undefined,
  };
}
function assetProps(item: modelsv2.Asset) {
  return {
    title: item.params?.name,
    subtitle: item.index ? Number(item.index) : "",
  };
}

const reviewTxns = ref<Transaction[]>();

let nsTimeout: number;
async function lookupNs(q: string | undefined) {
  window.clearTimeout(nsTimeout);
  nsTimeout = window.setTimeout(async () => {
    nsLookups.value = q && store.nsSend ? await NameService.search(q) : [];
  }, 500);
}

async function propose() {
  const { valid } = await form.value.validate();
  if (!valid) return;
  try {
    if (!senderAsset.value?.params || !receiverAsset.value?.params)
      throw Error("Invalid Assets");
    const suggestedParams = await Algo.algod.getTransactionParams().do();

    let txn1: Transaction;
    if (!senderAsset.value.index) {
      txn1 = makePaymentTxnWithSuggestedParamsFromObject({
        sender: props.sender.addr,
        receiver: receiver.value!,
        suggestedParams,
        amount: stringToBigint(sendAmount.value, 6),
      });
    } else {
      txn1 = makeAssetTransferTxnWithSuggestedParamsFromObject({
        assetIndex: senderAsset.value.index,
        sender: props.sender.addr,
        receiver: receiver.value!,
        suggestedParams,
        amount: stringToBigint(
          sendAmount.value,
          senderAsset.value.params.decimals
        ),
      });
    }
    let txn2: Transaction;
    if (!receiverAsset.value.index) {
      txn2 = makePaymentTxnWithSuggestedParamsFromObject({
        sender: receiver.value!,
        receiver: props.sender.addr,
        suggestedParams,
        amount: stringToBigint(receiveAmount.value, 6),
      });
    } else {
      txn2 = makeAssetTransferTxnWithSuggestedParamsFromObject({
        assetIndex: receiverAsset.value.index,
        sender: receiver.value!,
        receiver: props.sender.addr,
        suggestedParams,
        amount: stringToBigint(
          receiveAmount.value,
          receiverAsset.value.params.decimals
        ),
      });
    }
    txn1.fee = await probeFee(props.sender);
    assignGroupID([txn1, txn2]);
    const resp = await luteSigner([txn1, txn2], [0]);
    store.snackbar.display = false;
    const query = {
      tx1: [b64url(resp[0]!.toBase64())],
      tx2: [b64url(txn2.toByte().toBase64())],
    };
    form.value?.reset();
    await router.push({ path: "/swap", query });
  } catch (err: any) {
    reportSignError(err);
  }
  store.overlay = false;
}
</script>

<style scoped>
.send-form {
  padding: 8px 18px 12px;
}
</style>
