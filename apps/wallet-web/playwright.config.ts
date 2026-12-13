import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'./e2e',outputDir:'./test-artifacts/notifications',workers:1,use:{baseURL:'http://127.0.0.1:3214',headless:true},
  webServer:{command:'npm run dev -- --webpack --hostname 127.0.0.1 --port 3214',url:'http://127.0.0.1:3214/login',reuseExistingServer:false,timeout:120000}});
