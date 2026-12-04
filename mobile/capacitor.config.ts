import type { CapacitorConfig } from '@capacitor/cli';
const config: CapacitorConfig = {
  appId: 'ai.fed.mobile',
  appName: 'Fed AI',
  webDir: 'dist',
  server: { androidScheme: 'https' },
  plugins: {
    CapacitorHttp: { enabled: true },
    Preferences: { group: 'fed-ai' }
  }
};
export default config;
