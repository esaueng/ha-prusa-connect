import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

// The tests do not read `vite.config.ts`: that file is the library build, and
// merging a `build.lib` into a test run would ask Vitest to bundle the module
// rather than run it.
//
// Every test here touches runes or the DOM, so every one runs in a real
// Chromium (svelte-testing.md).
//
// Tailwind is in this config and the setup file loads the theme. One of these
// tests measures where the header and the list sit at two widths, and a
// measurement on an unstyled page measures nothing: the card layout below
// `@md` and the table above it are both container queries, and a container
// query needs the compiled stylesheet to apply at all.
const TOUCH = 'src/**/*.touch.svelte.test.ts';

// A test of what a finger gets has a `.touch.` infix and runs in a page of
// its own with a touch screen, as in the component library. Touch emulation
// switched on and off again over CDP leaves headless Chromium on Linux with
// no hover and no pointer for every file that page runs after it.
const browser = (name: string, include: string[], hasTouch: boolean) => ({
  extends: true,
  test: {
    name,
    include,
    // The live lane has a config of its own, because it needs a server this
    // package does not start.
    exclude: hasTouch ? ['src/live/**'] : ['src/live/**', TOUCH],
    setupFiles: ['./src/test/setup.ts'],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({ contextOptions: { hasTouch } }),
      instances: [{ browser: 'chromium' as const }],
      screenshotFailures: false,
      // The page marks its parts with `data-part`, the same attribute the
      // library's own components carry, so a test scopes a query to one part
      // of the page without a second set of attributes put there for it.
      locators: { testIdAttribute: 'data-part' },
    },
  },
});

export default defineConfig({
  plugins: [tailwindcss(), svelte()],
  test: {
    projects: [
      browser('browser', ['src/**/*.svelte.test.ts'], false),
      browser('browser-touch', [TOUCH], true),
    ],
  },
});
