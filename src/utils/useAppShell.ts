import { computed } from "vue";
import { useRoute } from "vue-router";
import { useDisplay } from "vuetify";
import { useAppStore } from "@/stores/app";
import { appShell } from "./appShell";

/** The app shell for the current page, window size and drawer toggle. */
export function useAppShell() {
  const route = useRoute();
  const store = useAppStore();
  const { xs, mdAndUp } = useDisplay();
  return computed(() =>
    appShell({
      modal: route.meta.modal,
      isWeb: store.isWeb,
      xs: xs.value,
      mdAndUp: mdAndUp.value,
      drawerToggled: store.drawer,
    })
  );
}
