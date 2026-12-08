/**
 * 进度本地缓存 + Cloudflare Worker 同步。
 * 文档形态：{ updatedAt, items }；合并时旧文档补缺、新文档盖冲突。
 */

export type Status = 'unlearned' | 'mastered' | 'review';

export interface ProgressDoc {
  updatedAt: number;
  items: Record<string, Status>;
}

const PROGRESS_KEY = 'practice_progress';
const META_KEY = 'practice_progress_meta';
const AUTH_KEY = 'practice_sync_auth';

/**
 * 线上默认直连已部署的 Worker。
 * PUBLIC_* 会在构建时写死进包：本地靠 .env，CI 若没配 Variables 就会变成空串，
 * 所以这里保留站点默认地址，避免 Pages 构建漏配后静默退回纯 localStorage。
 */
const DEFAULT_SYNC_URL = 'https://practice-progress.zisi941117.workers.dev';

export function syncBaseUrl(): string {
  const raw = import.meta.env.PUBLIC_PRACTICE_SYNC_URL;
  const fromEnv = typeof raw === 'string' ? raw.trim() : '';
  return (fromEnv || DEFAULT_SYNC_URL).replace(/\/$/, '');
}

export function syncEnabled(): boolean {
  return syncBaseUrl() !== '';
}

function emptyDoc(): ProgressDoc {
  return { updatedAt: 0, items: {} };
}

function isStatus(value: unknown): value is Status {
  return value === 'mastered' || value === 'review' || value === 'unlearned';
}

/** 把任意历史形态（纯 map 或带 items）收成 ProgressDoc */
export function normalizeDoc(raw: unknown): ProgressDoc {
  if (!raw || typeof raw !== 'object') return emptyDoc();
  const obj = raw as Record<string, unknown>;
  const items: Record<string, Status> = {};

  if (obj.items && typeof obj.items === 'object') {
    for (const [key, value] of Object.entries(obj.items as Record<string, unknown>)) {
      if (isStatus(value)) items[key] = value;
    }
  } else {
    for (const [key, value] of Object.entries(obj)) {
      if (key === 'updatedAt' || key === 'items') continue;
      if (isStatus(value)) items[key] = value;
    }
  }

  const updatedAt = typeof obj.updatedAt === 'number' ? obj.updatedAt : 0;
  return { updatedAt, items };
}

/** 较新一侧覆盖冲突 key，较旧一侧独有的 key 保留 */
export function mergeDocs(a: ProgressDoc, b: ProgressDoc): ProgressDoc {
  const [older, newer] = a.updatedAt <= b.updatedAt ? [a, b] : [b, a];
  return {
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
    items: { ...older.items, ...newer.items },
  };
}

export function loadLocalDoc(): ProgressDoc {
  if (typeof localStorage === 'undefined') return emptyDoc();
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    if (!raw) return emptyDoc();
    const parsed = JSON.parse(raw) as unknown;
    // 兼容旧版：直接存 Record<string, Status>，时间戳另存 meta
    if (parsed && typeof parsed === 'object' && !('items' in (parsed as object))) {
      const items: Record<string, Status> = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (isStatus(value)) items[key] = value;
      }
      let updatedAt = 0;
      try {
        const meta = localStorage.getItem(META_KEY);
        if (meta) updatedAt = Number(JSON.parse(meta).updatedAt) || 0;
      } catch {
        /* meta 坏了就当 0，合并时会偏向远端 */
      }
      return { updatedAt, items };
    }
    return normalizeDoc(parsed);
  } catch {
    return emptyDoc();
  }
}

export function saveLocalDoc(doc: ProgressDoc): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(doc));
    localStorage.setItem(META_KEY, JSON.stringify({ updatedAt: doc.updatedAt }));
  } catch {
    /* 配额满等：会话内仍靠 React state */
  }
}

/** 解锁成功后把明文口令放进 session，供同标签页刷新后继续 PUT/GET */
export function rememberAuthPassword(password: string): void {
  try {
    sessionStorage.setItem(AUTH_KEY, password);
  } catch {
    /* 记不住就只能本会话内存里同步，刷新后需再输密码 */
  }
}

export function readAuthPassword(): string {
  try {
    return sessionStorage.getItem(AUTH_KEY) || '';
  } catch {
    return '';
  }
}

async function requestDoc(
  method: 'GET' | 'PUT',
  password: string,
  body?: ProgressDoc,
  signal?: AbortSignal,
): Promise<ProgressDoc | null> {
  const base = syncBaseUrl();
  if (!base || !password) return null;

  const response = await fetch(`${base}/progress`, {
    method,
    headers: {
      Authorization: `Bearer ${password}`,
      ...(method === 'PUT' ? { 'Content-Type': 'application/json' } : {}),
    },
    body: method === 'PUT' ? JSON.stringify(body) : undefined,
    signal,
  });

  if (!response.ok) {
    throw new Error(`sync_${response.status}`);
  }
  return normalizeDoc(await response.json());
}

export async function pullRemote(password: string, signal?: AbortSignal): Promise<ProgressDoc | null> {
  return requestDoc('GET', password, undefined, signal);
}

export async function pushRemote(
  password: string,
  doc: ProgressDoc,
  signal?: AbortSignal,
): Promise<ProgressDoc | null> {
  return requestDoc('PUT', password, doc, signal);
}

/**
 * 拉远端并与本地合并；若合并结果新于远端则回写。
 * 返回最终应展示的文档。
 */
export async function syncNow(password: string, local: ProgressDoc, signal?: AbortSignal): Promise<ProgressDoc> {
  if (!syncEnabled() || !password) return local;

  const remote = await pullRemote(password, signal);
  if (!remote) return local;

  const merged = mergeDocs(local, remote);
  saveLocalDoc(merged);

  // 本地或合并结果比远端新，推上去，避免另一台还停在旧快照
  if (merged.updatedAt > remote.updatedAt || JSON.stringify(merged.items) !== JSON.stringify(remote.items)) {
    try {
      await pushRemote(password, merged, signal);
    } catch {
      /* 推失败仍返回合并结果，下次 online / 可见时再试 */
    }
  }

  return merged;
}

/** 状态变更防抖推送，避免连点「已背熟」打爆 Worker */
export function createDebouncedPusher(delayMs = 400) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let latest: ProgressDoc | null = null;
  let password = '';

  return {
    schedule(nextPassword: string, doc: ProgressDoc) {
      password = nextPassword;
      latest = doc;
      if (!syncEnabled() || !password) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const payload = latest;
        if (!payload) return;
        void pushRemote(password, payload).catch(() => {
          /* 静默失败，visibility/online 时会再 sync */
        });
      }, delayMs);
    },
    flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (!latest || !password || !syncEnabled()) return;
      void pushRemote(password, latest).catch(() => {});
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
