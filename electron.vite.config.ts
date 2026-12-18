import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";
import { compression, defineAlgorithm } from "vite-plugin-compression2";
import { resolve } from "path";
import { fileURLToPath } from "url";
import { readFileSync } from "fs";
import { constants as zlibConstants } from "zlib";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const pkg = JSON.parse(readFileSync(resolve(__dirname, "package.json"), "utf-8"));

const rendererPort = 6234;
// 与 electron-vite 注入的 ELECTRON_RENDERER_URL 前缀保持一致，供 backend 的 dev 鉴权匹配。
const rendererOrigin = "http://localhost:" + rendererPort;

// dev 下 WebUI 的 backend 固定监听这个端口，Vite 只负责把 /ws 与文件路由转发过去，
// 隧道只需要暴露 Vite 一个入口。默认值刻意避开 3000/8080/9090 这类高频端口，
// 与 renderer 的 6234 相邻，不易和本机其他服务撞车。
const webuiPort = Number(process.env.FELLO_WEBUI_PORT) || 6235;
// 归一化写回 env：Electron 子进程会继承它，backend 直接读 process.env。
// 不用 define 注入：headless server 构建不经过这份配置，会留下悬空标识符。
process.env.FELLO_WEBUI_PORT = String(webuiPort);
const webuiOrigin = "http://127.0.0.1:" + webuiPort;
const webuiWsOrigin = "ws://127.0.0.1:" + webuiPort;

export default defineConfig({
  main: {
    build: {
      lib: {
        entry: resolve(__dirname, "src/electron/main.ts"),
      },
      outDir: "out/electron",
    },
  },
  preload: {
    build: {
      lib: {
        entry: {
          "electron-preload/preload": resolve(__dirname, "src/scripts/electron-preload/preload.ts"),
          "mcp-skills/server": resolve(__dirname, "src/scripts/mcp-skills/server.ts"),
          "mcp-ask-user/server": resolve(__dirname, "src/scripts/mcp-ask-user/server.ts"),
          "mcp-share-to-user/server": resolve(__dirname, "src/scripts/mcp-share-to-user/server.ts"),
          "mcp-search/server": resolve(__dirname, "src/scripts/mcp-search/server.ts"),
          "mcp-memory/server": resolve(__dirname, "src/scripts/mcp-memory/server.ts"),
          "mcp-memo/server": resolve(__dirname, "src/scripts/mcp-memo/server.ts"),
          "mcp-image-generation/server": resolve(__dirname, "src/scripts/mcp-image-generation/server.ts"),
          "mcp-toolbox/server": resolve(__dirname, "src/scripts/mcp-toolbox/server.ts"),
          "worker-file-outline/worker": resolve(__dirname, "src/scripts/worker-file-outline/worker.ts"),
          "worker-ripgrep/worker": resolve(__dirname, "src/scripts/worker-ripgrep/worker.ts"),
        },
      },
      outDir: "out/scripts",
    },
  },
  renderer: {
    root: "src/mainview",
    plugins: [
      react(),
      compression({
        // index.html is not precompressed: the WebUI server rewrites it per request (see webui.ts).
        include: /\.(js|mjs|json|css)$/i,
        threshold: 1024,
        algorithms: [
          defineAlgorithm("brotliCompress", {
            params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
          }),
          defineAlgorithm("gzip", { level: 9 }),
        ],
      }),
    ],
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    resolve: {
      alias: {
        "@": resolve(__dirname, "src/mainview"),
      },
    },
    build: {
      rolldownOptions: {
        input: resolve(__dirname, "src/mainview/index.html"),
      },
      outDir: "out/renderer",
      emptyOutDir: true,
    },
    optimizeDeps: {
      exclude: ["@silurus/ooxml"],
    },
    server: {
      port: rendererPort,
      strictPort: true,
      // 隧道域名（*.devtunnels.ms / *.ngrok-free.app 等）不是 localhost/IP，
      // Vite 默认会 403 "Blocked request"，dev server 里全部放行。
      allowedHosts: true,
      proxy: {
        // WebUI 的 WS：同源 /ws，转发到固定端口的 backend。
        "/ws": { target: webuiWsOrigin, ws: true },
        // WebUI 的文件路由（图片 / 附件 / 视频）。以 ^ 开头会被当作正则，
        // /project/... 与 /share/... 共用一份配置。dev 下 backend 靠 referer
        // 判定来源（见 webui.ts 的 isAuthenticated），隧道域名不匹配，故改写成
        // 本机 dev server 地址，复用已有的 dev 放行分支。
        "^/(project|share)/": { target: webuiOrigin, headers: { referer: rendererOrigin } },
      },
    },
  },
});
