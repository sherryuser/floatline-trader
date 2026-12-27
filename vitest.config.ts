import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: {
    FLOATLINE_BUILD: JSON.stringify({
      apiOrigin: 'https://api.floatline.test',
      siteOrigins: ['https://floatline.test'],
      steamCommunityOrigin: 'https://steamcommunity.com',
      steamApiOrigin: 'https://api.steampowered.com',
    }),
    // As in a build with an addition (`src/background/worker.ts`): what one would hear is told.
    FLOATLINE_RECORDER: 'true',
  },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'jsdom',
  },
});
