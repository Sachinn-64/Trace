import type { NextConfig } from 'next'
import { resolve } from 'node:path'

const config: NextConfig = {
  poweredByHeader: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
  transpilePackages: ['@trace/shared'],
  turbopack: { root: resolve(import.meta.dirname, '../..') },
}
export default config
