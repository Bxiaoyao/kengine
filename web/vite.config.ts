import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    proxy: {
      "/api": { target: process.env.KENGINE_DEV_API_ORIGIN ?? "http://127.0.0.1:3456", changeOrigin: false },
    },
  },
});
