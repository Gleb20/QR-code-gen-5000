import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "qr-directory-index",
      configureServer(server) {
        server.middlewares.use((request, _response, next) => {
          // Pages serves this directory's index; Vite's SPA fallback serves the editor.
          if (request.url?.split("?")[0] === "/qr/") {
            request.url = "/qr/index.html";
          }
          next();
        });
      },
    },
  ],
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
