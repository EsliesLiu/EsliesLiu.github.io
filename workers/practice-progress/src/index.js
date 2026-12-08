/**
 * 案例分析进度同步：整份 JSON 存 KV，按口令 SHA-256 鉴权。
 * GET/PUT /progress，CORS 放行站点与本地开发。
 */

const KV_KEY = 'practice_progress';
const ALLOWED_ORIGINS = new Set([
  'https://esliesliu.github.io',
  'http://localhost:4321',
  'http://127.0.0.1:4321',
]);

/** @param {string} text */
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** @param {string | null} origin */
function corsHeaders(origin) {
  const allow = origin && ALLOWED_ORIGINS.has(origin) ? origin : 'https://esliesliu.github.io';
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

/** @param {number} status @param {unknown} body @param {string | null} origin */
function json(status, body, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(origin),
    },
  });
}

/**
 * 要求 Authorization: Bearer <练习口令>，口令摘要须等于 Worker Secret PASS_DIGEST。
 * 故意不接受前端源码里的摘要当 token，避免只读 JS 就能改进度。
 * @param {Request} request
 * @param {{ PASS_DIGEST: string }} env
 */
async function authorize(request, env) {
  const header = request.headers.get('Authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return false;
  const digest = await sha256Hex(match[1].trim());
  return digest === env.PASS_DIGEST;
}

/** @param {unknown} raw */
function normalizeDoc(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const doc = /** @type {Record<string, unknown>} */ (raw);
  const updatedAt = typeof doc.updatedAt === 'number' ? doc.updatedAt : 0;
  const items = {};
  const source = doc.items && typeof doc.items === 'object' ? doc.items : doc;
  // 兼容误传「只有 items 映射」的旧形态
  for (const [key, value] of Object.entries(/** @type {Record<string, unknown>} */ (source))) {
    if (key === 'updatedAt' || key === 'items') continue;
    if (value === 'mastered' || value === 'review' || value === 'unlearned') {
      items[key] = value;
    }
  }
  if (doc.items && typeof doc.items === 'object') {
    for (const [key, value] of Object.entries(/** @type {Record<string, unknown>} */ (doc.items))) {
      if (value === 'mastered' || value === 'review' || value === 'unlearned') {
        items[key] = value;
      }
    }
  }
  return { updatedAt, items };
}

export default {
  /**
   * @param {Request} request
   * @param {{ PASS_DIGEST: string, PROGRESS: KVNamespace }} env
   */
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (url.pathname !== '/progress' && url.pathname !== '/progress/') {
      return json(404, { error: 'not_found' }, origin);
    }

    if (!(await authorize(request, env))) {
      return json(401, { error: 'unauthorized' }, origin);
    }

    if (request.method === 'GET') {
      const stored = await env.PROGRESS.get(KV_KEY, 'json');
      const doc = normalizeDoc(stored) || { updatedAt: 0, items: {} };
      return json(200, doc, origin);
    }

    if (request.method === 'PUT') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json(400, { error: 'invalid_json' }, origin);
      }
      const doc = normalizeDoc(body);
      if (!doc) return json(400, { error: 'invalid_body' }, origin);
      // 写入方未带时间戳时由服务端补上，避免合并逻辑永远当成更旧
      if (!doc.updatedAt) doc.updatedAt = Date.now();
      await env.PROGRESS.put(KV_KEY, JSON.stringify(doc));
      return json(200, doc, origin);
    }

    return json(405, { error: 'method_not_allowed' }, origin);
  },
};
