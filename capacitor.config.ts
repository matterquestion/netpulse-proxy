import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.netpulse.proxy',
  appName: 'NetPulse Proxy',
  webDir: 'dist',
  android: {
    allowMixedContent: true,
    backgroundColor: '#090d16'
  },
  server: {
    androidScheme: 'https'
  }
};

export default config;
