/// <reference types="astro/client" />

interface ImportMetaEnv {
  /** Cloudflare Worker 根地址，例如 https://practice-progress.xxx.workers.dev */
  readonly PUBLIC_PRACTICE_SYNC_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
