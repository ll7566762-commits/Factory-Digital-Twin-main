import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    watch: {
      // 编辑器/Agent 的原子写入会生成临时目录，避免 chokidar 在 Windows 上锁死崩溃
      ignored: ['**/*.tmpdir/**', '**/.*.tmpdir/**', '**/*.tmp'],
    },
    proxy: {
      '/api': 'http://localhost:5174'
    }
  },
  // 接口测试用 Node 自带 test runner（node:sqlite 是实验模块，Vite 不认识）
  test: {
    environment: 'node',
    include: ['src/core/**/*.test.ts']
  }
})