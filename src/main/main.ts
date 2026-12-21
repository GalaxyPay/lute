import { createApp } from "vue";
import router, { installRouter } from "@/router";
import App from "@/App.vue";
import { setupApp } from "@/ext/logic/common-setup";
import "@/styles";

const app = createApp(App);
setupApp(app);
installRouter(app);

// Mount once the first navigation (and its ?action= redirect) is done, so
// App.vue sees the real page and its modal flag.
router.isReady().then(() => app.mount("#app"));
