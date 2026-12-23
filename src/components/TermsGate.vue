<template>
  <v-dialog :model-value="show" max-width="520" persistent scrollable>
    <v-card>
      <v-card-title>Terms of use</v-card-title>
      <v-card-subtitle>
        {{ store.termsVersion ? "Updated" : "Version " + TERMS_VERSION }} ·
        {{ TERMS_DATE }}
      </v-card-subtitle>
      <v-card-text>
        <TermsText />
        <v-checkbox
          v-model="checked"
          label="I have read and agree to these terms"
          density="comfortable"
          hide-details
        />
      </v-card-text>
      <v-card-actions>
        <v-btn
          variant="flat"
          text="Continue"
          :disabled="!checked"
          :loading="saving"
          @click="agree()"
        />
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script lang="ts" setup>
// Blocks every page, dApp windows included, until the current terms are
// agreed to. The terms and privacy pages stay readable without agreeing.
import { TERMS_DATE, TERMS_VERSION } from "@/data/terms";
import { useRoute } from "vue-router";

const store = useAppStore();
const route = useRoute();
const checked = ref(false);
const saving = ref(false);

const show = computed(
  () =>
    store.cacheLoaded &&
    store.termsVersion < TERMS_VERSION &&
    route.path !== "/terms" &&
    route.path !== "/privacy"
);

async function agree() {
  saving.value = true;
  try {
    await store.agreeTerms();
  } catch (err: any) {
    store.setSnackbar(err?.message || "Couldn't save. Try again.", "error");
  } finally {
    saving.value = false;
  }
}
</script>
