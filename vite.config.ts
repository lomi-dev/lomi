import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

const canonicalPackage = (path: string) =>
  fileURLToPath(new URL(`../lomi-remote/packages/${path}`, import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    // Shared Remote Web source runs inside this application's React renderer.
    // Resolve its hooks through the same React instance, even when the sibling
    // checkout has a different installed React version.
    dedupe: ["react", "react-dom", "@xterm/xterm"],
    // Directory dependencies can retain stale package-manager cache contents.
    // Runtime code and WASM must resolve from the exact canonical build output.
    alias: [
      {
        find: /^@lomi\/remote-contracts\/rpc-client$/,
        replacement: canonicalPackage("remote-contracts/src/rpc-client.ts"),
      },
      {
        find: /^@lomi\/remote-contracts$/,
        replacement: canonicalPackage("remote-contracts/src/index.mjs"),
      },
      {
        find: /^@lomi\/terminal-renderer-experimental\/stream$/,
        replacement: canonicalPackage(
          "terminal-renderer/src/stream-assembler.ts",
        ),
      },
      {
        find: /^@lomi\/terminal-renderer-experimental\/workspace-stream$/,
        replacement: canonicalPackage(
          "terminal-renderer/src/workspace-stream.ts",
        ),
      },
      {
        find: /^@lomi\/terminal-renderer-experimental$/,
        replacement: canonicalPackage("terminal-renderer/src/index.mjs"),
      },
    ],
  },
  optimizeDeps: { include: ["react-slot-fill", "dockview"] },
  // Keep Rust diagnostics visible when Vite reloads the frontend.
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 1420,
    // Tauri's devUrl must point to this exact port.
    strictPort: true,
    // Desktop imports sources from the sibling Remote checkouts.
    fs: { allow: [".", "../remote-web", "../lomi-remote"] },
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
