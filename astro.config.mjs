// @ts-check
import { defineConfig, fontProviders } from "astro/config";
import sitemap from "@astrojs/sitemap";

// https://astro.build/config
export default defineConfig({
  site: "https://photos.vedeeshbali.com",
  integrations: [sitemap()],
  fonts: [
    {
      provider: fontProviders.fontsource(),
      name: "Manrope",
      cssVariable: "--font-sans-serif",
      weights: [400, 600],
      // Wait for Manrope rather than flash a heavier Arial first.
      display: "block",
    },
  ],
});
