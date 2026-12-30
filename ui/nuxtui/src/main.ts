// App bootstrap: Pinia, vendor UI plugin (icons, head, router, overlays), theme stylesheet (Tailwind CSS v4 + Nuxt UI tokens), and the app
// router (base from import.meta.env.BASE_URL).
import { createApp } from 'vue';
import { createPinia } from 'pinia';
import ui from '@nuxt/ui/vue-plugin';
import '@/design/theme.css';
import App from '@/App.vue';
import { applyAppearance } from '@/app/appearance';
import { applyLook, startColorMode } from '@/app/color-mode';
import { installFullText } from '@/app/full-text';
import { makeRoomForKeyboard } from '@/app/keyboard-room';
import { keepIconsLocal } from '@/app/local-icons';
import { router } from '@/app/router';
import { installScrollbars } from '@/app/scrollbars';

makeRoomForKeyboard();
keepIconsLocal();
startColorMode();
applyLook();
applyAppearance();
installFullText();
installScrollbars();

const app = createApp(App);

app.use(createPinia());
app.use(ui);
app.use(router);

app.mount('#app');
