import { bootStandaloneApp } from "./js/standalone-host.js?v=20261120-photo-resume-01";

document.documentElement.dataset.appModule = "standalone";
await bootStandaloneApp();
