import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';

const staticOutDir = path.resolve(__dirname, '../im-server/src/main/resources/static');
const targetClassesDir = path.resolve(__dirname, '../im-server/target/classes');
const targetStaticDir = path.resolve(targetClassesDir, 'static');
const desktopOutDir = path.resolve(__dirname, 'dist');

function syncTargetStaticPlugin() {
  return {
    name: 'sync-im-server-target-static',
    closeBundle() {
      // 同步输出到 im-server/target/classes/static，确保 IDEA 运行中的 ServerApplication 无需重启即可强刷生效
      if (fs.existsSync(targetClassesDir)) {
        fs.rmSync(targetStaticDir, { recursive: true, force: true });
        fs.cpSync(staticOutDir, targetStaticDir, { recursive: true });
      }
    }
  };
}

export default defineConfig(({ mode }) => {
  const isDesktop = mode === 'desktop' || Boolean(process.env.TAURI_ENV_PLATFORM);

  return {
    clearScreen: false,
    envPrefix: ['VITE_', 'TAURI_ENV_'],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src')
      }
    },
    plugins: isDesktop ? [react(), tailwindcss()] : [react(), tailwindcss(), syncTargetStaticPlugin()],
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:8080',
          changeOrigin: true
        },
        '/uploads': {
          target: 'http://127.0.0.1:8080',
          changeOrigin: true
        }
      }
    },
    build: {
      // 桌面客户端模式输出到 im-web/dist 供 Tauri 2 打包；Web 模式保持输出到 im-server 静态目录
      outDir: isDesktop ? desktopOutDir : staticOutDir,
      emptyOutDir: true,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return;
            if (id.includes('react-dom') || id.includes('/react/') || id.includes('scheduler')) {
              return 'vendor-react';
            }
            if (id.includes('@radix-ui') || id.includes('lucide-react') || id.includes('@ttqtt/liquid-glass-react')) {
              return 'vendor-ui';
            }
            if (id.includes('highlight.js') || id.includes('marked')) {
              return 'vendor-markdown';
            }
            if (id.includes('@tauri-apps')) {
              return 'vendor-tauri';
            }
            if (id.includes('zustand')) {
              return 'vendor-state';
            }
          }
        }
      }
    }
  };
});
