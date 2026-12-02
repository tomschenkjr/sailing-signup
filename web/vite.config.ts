import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// BASE_PATH is "/sailing-signup/" on GitHub Pages; "/" for a custom domain or local dev.
export default defineConfig({
  base: process.env.BASE_PATH ?? '/',
  plugins: [react()],
});
