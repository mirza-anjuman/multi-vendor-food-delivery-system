import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const configuredPort = Number.parseInt(
  process.env.SMS_SIMULATOR_PORT || process.env.VITE_SMS_SIMULATOR_PORT || '5175',
  10,
);
const port = Number.isInteger(configuredPort) && configuredPort > 0 ? configuredPort : 5175;

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port,
    strictPort: true,
  },
  preview: {
    host: true,
    port,
  },
});
