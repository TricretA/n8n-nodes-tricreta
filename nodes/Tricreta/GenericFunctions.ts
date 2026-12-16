/**
 * Pure /api/v1 request-building, polling, Standard Webhooks verification, and multipart helpers.
 * Zero runtime dependencies (uses Node built-in `crypto` + standard JS).
 */
import { createHmac, timingSafeEqual } from 'crypto';
import type { IDataObject, ResourceMapperField } from 'n8n-workflow';

export type V1RenderKind = 'poster' | 'pdf' | 'video';

export interface V1FieldOption {
  value: string;
  label: string;
}

export interface V1Field {
  key: string;
  label: string;
  layer: string;
  property: string;
  layer_type: string;
  kind: string;
  required: boolean;
  max_length: number | null;
  pattern: string | null;
  options: V1FieldOption[] | null;
  default: unknown;
  description: string | null;
  accepts: string;
}

export interface V1Template {
  object?: 'template';
  id: string;
  kind: V1RenderKind;
  title: string;
  tags?: string[];
  width?: number;
  height?: number;
  revision?: number;
  field_count?: number;
  fields?: V1Field[];
}

export interface V1RenderOutput {
  format: string;
  url: string;
  expires_at: string;
  bytes: number | null;
  width: number | null;
  height: number | null;
  duration_ms?: number | null;
  pages?: number | null;
  content_type: string | null;
  thumbnail_url?: string | null;
}

export interface V1Render extends IDataObject {
  object?: 'render';
  id: string;
  kind: V1RenderKind;
  status: 'queued' | 'processing' | 'succeeded' | 'failed' | 'cancelled';
  template_id: string | null;
  output_mode: 'preview' | 'final';
  progress: number | null;
  outputs: V1RenderOutput[];
  error: {
    code: string;
    detail: string;
    retryable: boolean;
    layers: Array<{ field: string | null; detail: string }>;
  } | null;
  polling_url: string;
}

export function apiBase(baseUrl: string): string {
  const b = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(b)) {
    throw new Error('The credential Base URL must start with http:// or https://');
  }
  return b.endsWith('/api/v1') ? b : `${b}/api/v1`;
}

/** Build n8n resource-mapper fields directly from /api/v1 template `fields`. */
export function templateFieldsToMapper(fields: V1Field[]): ResourceMapperField[] {
  return fields.map((f, idx) => {
    const type: ResourceMapperField['type'] =
      f.kind === 'number' ? 'number' : f.options && f.options.length > 0 ? 'options' : 'string';
    const field: ResourceMapperField = {
      id: f.key,
      displayName: `${f.label || f.key} (${f.kind}${f.required ? ', required' : ''})`,
      required: f.required,
      defaultMatch: false,
      display: true,
      canBeUsedToMatch: false,
      type,
      // Show required fields + first 8 fields by default; others are one click in "Add Field"
      removed: !f.required && idx >= 8,
    };
    if (f.options && f.options.length > 0) {
      field.options = f.options.map((o) => ({ name: o.label || o.value, value: o.value }));
    }
    return field;
  });
}

function coerceFieldValue(raw: unknown, def?: V1Field): unknown {
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (def?.kind === 'number' && s !== '' && Number.isFinite(Number(s))) {
      return Number(s);
    }
    if (def?.accepts === 'url_or_media') {
      if (s.startsWith('{')) {
        try {
          const parsed = JSON.parse(s) as Record<string, unknown>;
          if (parsed && typeof parsed.media_id === 'string') return { media_id: parsed.media_id };
        } catch {
          /* pass raw */
        }
      }
      if (/^m_[0-9a-f]{16,}$/i.test(s)) {
        return { media_id: s };
      }
    }
  }
  return raw;
}

/** Map n8n resourceMapper value map to `/api/v1/renders` `fields` object. */
export function mapperToFieldValues(
  value: IDataObject | null | undefined,
  defs: V1Field[] = [],
): Record<string, unknown> {
  const byKey = new Map(defs.map((d) => [d.key, d]));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value ?? {})) {
    if (v === undefined || v === null || v === '') continue;
    out[k] = coerceFieldValue(v, byKey.get(k));
  }
  return out;
}

export function parseJson<T = unknown>(value: unknown, what: string): T {
  if (typeof value !== 'string') return value as T;
  let failure = '';
  try {
    return JSON.parse(value) as T;
  } catch (e) {
    failure = (e as Error).message;
  }
  throw new Error(`${what} is not valid JSON: ${failure}`);
}

export interface V1CreateOptions {
  output_mode?: 'final' | 'preview';
  webhook_url?: string;
  metadata?: string | Record<string, string>;
  format?: string;
  width?: number;
  height?: number;
  filename?: string;
  color_mode?: string;
  dpi?: number;
  fps?: number;
  canvas_background?: string;
  download?: boolean;
}

export interface V1CreateInput {
  kind: V1RenderKind;
  mode: 'simple' | 'advanced';
  templateId?: string;
  fields?: Record<string, unknown>;
  json?: unknown;
  options?: V1CreateOptions;
}

function clean<T extends IDataObject>(o: T): T {
  for (const k of Object.keys(o)) {
    if (o[k] === undefined || o[k] === '' || o[k] === null) delete o[k];
  }
  return o;
}

/** Build a /api/v1/renders request body discriminated by `kind`. */
export function buildV1RenderBody(input: V1CreateInput): IDataObject {
  const o = input.options ?? {};
  const body: IDataObject = { kind: input.kind };
  const tpl = input.templateId?.trim();

  if (input.kind === 'poster') {
    if (!tpl) throw new Error('Choose a template');
    body.template_id = tpl;
    if (input.mode === 'advanced') {
      const f = parseJson<unknown>(input.json ?? '{}', 'Fields (JSON)');
      if (!f || typeof f !== 'object' || Array.isArray(f)) {
        throw new Error('Fields (JSON) must be a JSON object mapping field keys to values');
      }
      body.fields = f as IDataObject;
    } else if (input.fields && Object.keys(input.fields).length > 0) {
      body.fields = input.fields as IDataObject;
    }
    const opts = clean({
      format: o.format && o.format !== 'auto' ? o.format : o.format === 'auto' ? 'auto' : undefined,
      width: o.width || undefined,
      height: o.height || undefined,
      filename: o.filename || undefined,
      color_mode: o.color_mode || undefined,
    });
    if (Object.keys(opts).length) body.options = opts;
  } else if (input.kind === 'pdf') {
    if (input.mode === 'advanced') {
      const parsed = parseJson<unknown>(input.json ?? '[]', 'Pages (JSON)');
      const pages = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as IDataObject).pages)
          ? (parsed as IDataObject).pages
          : null;
      if (!pages || (pages as unknown[]).length === 0) {
        throw new Error('Pages (JSON) must be a non-empty array of { "template_id", "fields" }');
      }
      body.pages = pages as IDataObject[];
    } else {
      if (!tpl) throw new Error('Choose a template');
      body.pages = [{ template_id: tpl, ...(input.fields && Object.keys(input.fields).length ? { fields: input.fields } : {}) }];
    }
    const opts = clean({
      filename: o.filename || undefined,
      dpi: o.dpi || undefined,
      color_mode: o.color_mode || undefined,
    });
    if (Object.keys(opts).length) body.options = opts;
  } else {
    if (input.mode === 'advanced') {
      const parsed = parseJson<unknown>(input.json ?? '[]', 'Clips (JSON)');
      const clips = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as IDataObject).clips)
          ? (parsed as IDataObject).clips
          : null;
      if (!clips || (clips as unknown[]).length === 0) {
        throw new Error('Clips (JSON) must be a non-empty array of { "template_id", "fields" }');
      }
      body.clips = clips as IDataObject[];
    } else {
      if (!tpl) throw new Error('Choose a template');
      body.clips = [{ template_id: tpl, ...(input.fields && Object.keys(input.fields).length ? { fields: input.fields } : {}) }];
    }
    const opts = clean({
      width: o.width || undefined,
      height: o.height || undefined,
      fps: o.fps || undefined,
      canvas_background: o.canvas_background || undefined,
    });
    if (Object.keys(opts).length) body.options = opts;
  }

  if (o.output_mode) body.output_mode = o.output_mode;
  if (o.webhook_url) body.webhook_url = o.webhook_url;
  if (o.metadata) {
    const m = typeof o.metadata === 'string' ? parseJson<Record<string, string>>(o.metadata, 'Metadata (JSON)') : o.metadata;
    if (m && typeof m === 'object' && !Array.isArray(m) && Object.keys(m).length) body.metadata = m;
  }
  return body;
}

const csv = (v: unknown): string[] =>
  String(v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

/** POST /api/v1/templates body. */
export function buildV1TemplateCreateBody(
  title: string,
  kind: V1RenderKind,
  width: number,
  height: number,
  extra: IDataObject = {},
): IDataObject {
  if (!title.trim()) throw new Error('Title is required');
  const body: IDataObject = {
    title: title.trim(),
    kind,
    width,
    height,
  };
  const tags = csv(extra.tags);
  if (tags.length) body.tags = tags;
  if (extra.description) body.description = String(extra.description);
  if (typeof extra.listed === 'boolean') body.listed = extra.listed;
  if (extra.library_id) body.library_id = String(extra.library_id).trim();
  return body;
}

/** PATCH /api/v1/templates/{id} body. */
export function buildV1TemplateUpdateBody(fields: IDataObject = {}): IDataObject {
  const body: IDataObject = {};
  if (fields.title !== undefined && String(fields.title).trim() !== '') body.title = String(fields.title).trim();
  if (fields.tags !== undefined) body.tags = csv(fields.tags);
  if (fields.description !== undefined) body.description = fields.description === '' ? null : String(fields.description);
  if (typeof fields.listed === 'boolean') body.listed = fields.listed;
  if (!Object.keys(body).length) throw new Error('Choose at least one field to update');
  return body;
}

/** Poll `get` until the render leaves `queued` / `processing`, or timeout passes. */
export async function pollRender(
  first: V1Render,
  get: (id: string) => Promise<V1Render>,
  opts: {
    timeoutMs: number;
    intervalMs: number;
    maxIntervalMs?: number;
    sleep: (ms: number) => Promise<void>;
    now?: () => number;
  },
): Promise<{ render: V1Render; timedOut: boolean }> {
  const now = opts.now ?? Date.now;
  const start = now();
  let render = first;
  let delay = opts.intervalMs;
  while (render.status === 'queued' || render.status === 'processing') {
    if (now() - start >= opts.timeoutMs) return { render, timedOut: true };
    await opts.sleep(delay);
    delay = Math.min(opts.maxIntervalMs ?? delay * 4, Math.round(delay * 1.5));
    render = await get(render.id);
  }
  return { render, timedOut: false };
}

/** Build a multipart/form-data body without dependencies. */
export function multipartBody(
  files: Array<{ field: string; filename: string; contentType: string; data: Buffer }>,
  boundary = `----render${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`,
): { body: Buffer; contentType: string } {
  const parts: Buffer[] = [];
  for (const f of files) {
    const name = f.field.replace(/["\r\n]/g, '_');
    const filename = f.filename.replace(/["\\\r\n]/g, '_');
    const type = /^[\w.+-]+\/[\w.+-]+$/.test(f.contentType) ? f.contentType : 'application/octet-stream';
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`,
        'utf8',
      ),
      f.data,
      Buffer.from('\r\n'),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

export function renderOutputUrl(r: Pick<V1Render, 'outputs'>): string | null {
  return r.outputs?.[0]?.url ?? null;
}

function headerLookup(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return Array.isArray(v) ? v[0] : v;
  }
  return undefined;
}

function decodeWebhookSecret(secret: string): Buffer | null {
  if (!secret) return null;
  if (secret.startsWith('whsec_')) {
    const b64 = secret.slice(6).trim();
    if (!b64 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null;
    return Buffer.from(b64, 'base64');
  }
  return Buffer.from(secret, 'utf8');
}

/**
 * Verify Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`).
 * Signature format: `v1,<base64 HMAC-SHA256(secretKey, "${id}.${timestamp}.${rawBody}")>`.
 * Returns null when valid, else a descriptive failure string.
 */
export function checkStandardWebhookSignature(
  rawBody: string | Buffer,
  headers: Record<string, string | string[] | undefined>,
  secret: string,
  toleranceSec = 300,
  nowSec = Math.floor(Date.now() / 1000),
): string | null {
  const id = headerLookup(headers, 'webhook-id')?.trim();
  const tsRaw = headerLookup(headers, 'webhook-timestamp')?.trim();
  const sigHeader = headerLookup(headers, 'webhook-signature')?.trim();
  if (!id || !tsRaw || !sigHeader) {
    return 'missing webhook-id, webhook-timestamp or webhook-signature header';
  }
  if (!/^\d{1,12}$/.test(tsRaw)) {
    return 'malformed webhook-timestamp header';
  }
  const ts = Number(tsRaw);
  const candidates: string[] = [];
  for (const part of sigHeader.split(/\s+/)) {
    const idx = part.indexOf(',');
    if (idx === -1) continue;
    if (part.slice(0, idx) === 'v1' && part.slice(idx + 1)) {
      candidates.push(part.slice(idx + 1));
    }
  }
  if (candidates.length === 0) {
    return 'webhook-signature contains no v1 signatures';
  }
  const key = decodeWebhookSecret(secret);
  if (!key) return 'malformed webhook secret (invalid base64 after whsec_)';

  const body = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  const expected = Buffer.from(createHmac('sha256', key).update(`${id}.${tsRaw}.${body}`).digest('base64'), 'utf8');
  const ok = candidates.some((cand) => {
    const candBuf = Buffer.from(cand, 'utf8');
    return candBuf.length === expected.length && timingSafeEqual(candBuf, expected);
  });
  if (!ok) return 'signature mismatch';
  if (toleranceSec > 0 && Math.abs(nowSec - ts) > toleranceSec) {
    return 'signature timestamp outside tolerance';
  }
  return null;
}
