import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "./",
  server: {
    proxy: {
      "/qr-api": {
        target: "http://127.0.0.1:8000",
        rewrite: (path) => path.replace(/^\/qr-api/, ""),
      },
    },
  },
  build: { target: ["es2020", "safari15"] },
});
