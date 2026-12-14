import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: "com.narsil.museum",
  appName: "Narsil",
  webDir: "dist",
  server: {
    androidScheme: "https",
  },
  ios: {
    // The app's dark background (same as the launch image), so the WebView
    // never flashes white at launch or when the page bounces on overscroll.
    backgroundColor: "#14100e",
  },
};

export default config;
