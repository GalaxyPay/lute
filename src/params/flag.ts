import { defineParamParserRaw } from "vue-router/experimental";

/** A query key without a meaningful value: present (`?panel=1`, `?panel`) is true. */
export const parser = defineParamParserRaw<boolean>({
  get: (value) => (Array.isArray(value) ? value.length > 0 : value != null),
  set: (value) => (value ? ["1"] : []),
});
