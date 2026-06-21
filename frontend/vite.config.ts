import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const backend = process.env.VITE_BACKEND_PROXY || "http://127.0.0.1:5177";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": backend
    }
  }
});
