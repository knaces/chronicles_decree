// App bootstrap: Pinia, OpenVue config + service plugins, tooltip directive,
// router, and the local layout stylesheet. Vendor theme styles are injected at
// runtime by OpenVue once the config plugin is installed.
import { createApp } from 'vue';
import { createPinia } from 'pinia';
import OpenVueConfig from 'openvue/config';
import { openVueOptions, openVueServices, tooltipDirective } from '@/design';
import '@/design/app.css';
import App from '@/App.vue';
import { router } from '@/app/router';

const app = createApp(App);

app.use(createPinia());
app.use(OpenVueConfig, openVueOptions);
for (const service of openVueServices) app.use(service);
app.directive('tooltip', tooltipDirective);
app.use(router);

app.mount('#app');
