import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.halabacityfc.app',
  appName: 'Halaba City FC',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  plugins: {
    CapacitorUpdater: {
      autoUpdate: 'onLaunch',
      // Self-hosted on Cloudflare Pages so OTA works with a private GitHub repository
      updateUrl: 'https://halabacitysc.com/update-check.json',
      statsUrl: '',
    },
  },
};

export default config;
