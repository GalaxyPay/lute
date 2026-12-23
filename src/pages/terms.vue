<template>
  <v-container class="page">
    <v-card>
      <v-card-title class="title-page pt-6">Terms of use</v-card-title>
      <v-card-subtitle
        >Version {{ TERMS_VERSION }} · {{ TERMS_DATE }}</v-card-subtitle
      >
      <v-card-text>
        <TermsText />
      </v-card-text>
    </v-card>
  </v-container>
</template>

<script lang="ts" setup>
import { TERMS_DATE, TERMS_VERSION } from "@/data/terms";
</script>
