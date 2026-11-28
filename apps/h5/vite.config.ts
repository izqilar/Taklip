import { defineConfig } from 'vite';
import uni from '@dcloudio/vite-plugin-uni';

/**
 * H5 dev server：5175，避开桌面端 5173 / 运营端 5174。
 * /api 代理到本地后端 3000，H5 本地调试不依赖公网域名、不受 CORS 限制。
 */
export default defineConfig({
  plugins: [uni()],
  server: {
    port: 5175,
    host: true,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
});
