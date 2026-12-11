import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  // CSRF: SvelteKit rejects form POSTs whose Origin differs from ORIGIN (checkOrigin is on by default).
  plugins: [tailwindcss(), sveltekit({ adapter: adapter() })],
  // The workspace packages ship .ts sources; bundle them instead of loading them at runtime.
  ssr: { noExternal: ['@factory/app', '@factory/core'] },
});
