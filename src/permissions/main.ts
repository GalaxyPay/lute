// The extension's permissions page. A side panel or popup cannot show the
// browser's camera prompt or its device chooser, so Lute opens this page in a
// tab for the user to allow the camera or pick a Ledger once; access then
// holds for all of Lute's extension pages.
import { createApp } from "vue";
import App from "./Permissions.vue";
import { setupApp } from "@/ext/logic/common-setup";
import "@/styles";

const app = createApp(App);
setupApp(app);

app.mount("#app");
