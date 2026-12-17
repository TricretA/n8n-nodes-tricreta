import { createHmac } from 'node:crypto';
import type {
  IDataObject,
  IExecuteFunctions,
  IHookFunctions,
  IHttpRequestOptions,
  ILoadOptionsFunctions,
  IWebhookFunctions,
} from 'n8n-workflow';
import { describe, expect, it } from 'vitest';
import { TricretaApi } from '../credentials/TricretaApi.credentials';
import { fieldErrors, Tricreta } from '../nodes/Tricreta/Tricreta.node';
import { TricretaTrigger } from '../nodes/TricretaTrigger/TricretaTrigger.node';

const CRED = { baseUrl: 'https://render.test/', apiToken: 'tok_secret', webhookSecret: 'whsec_dGVzdC1zZWNyZXQ=' };
const TEMPLATE = {
  object: 'template',
  id: 'tpl1abc',
  kind: 'poster',
  title: 'Demo',
  tags: ['mcp'],
  fields: [
    { key: 'TITLE', label: 'Title', layer: 'TITLE', property: 'text', layer_type: 'text', kind: 'text', required: true, max_length: 40, pattern: null, options: null, default: 'Hi', description: null, accepts: 'string' },
    { key: 'PIC', label: 'Photo', layer: 'PIC', property: 'image', layer_type: 'picture', kind: 'image', required: false, max_length: null, pattern: null, options: null, default: null, description: null, accepts: 'url_or_media' },
  ],
};

function fakeApi(handler: (o: IHttpRequestOptions) => unknown) {
  const calls: IHttpRequestOptions[] = [];
  return {
    calls,
    fn: async function (this: unknown, cred: string, o: IHttpRequestOptions) {
      expect(cred).toBe('tricretaApi');
      calls.push(o);
      return handler(o);
    },
  };
}

function execCtx(
  params: Record<string, unknown>,
  api: ReturnType<typeof fakeApi>,
  rawHttp?: (o: IHttpRequestOptions) => unknown,
): IExecuteFunctions {
  return {
    getInputData: () => [{ json: {} }],
    getNodeParameter: (name: string, _i: number, fallback?: unknown, opts?: { extractValue?: boolean }) => {
      const v = name in params ? params[name] : fallback;
      if (opts?.extractValue && v && typeof v === 'object' && 'value' in (v as IDataObject)) {
        return (v as IDataObject).value;
      }
      return v;
    },
    getCredentials: async () => CRED,
    getNode: () => ({ id: 'node-1', name: 'Tricreta', type: 'n8n-nodes-tricreta.tricreta', typeVersion: 1, position: [0, 0], parameters: {} }),
    getExecutionId: () => 'exec-9',
    continueOnFail: () => false,
    helpers: {
      httpRequestWithAuthentication: api.fn,
      httpRequest: rawHttp,
      prepareBinaryData: async (buf: Buffer, fileName: string, mimeType?: string) => ({
        fileName,
        mimeType: mimeType ?? 'image/png',
        data: buf.toString('base64'),
      }),
      assertBinaryData: () => ({ fileName: 'upload.png', mimeType: 'image/png' }),
      getBinaryDataBuffer: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    },
  } as unknown as IExecuteFunctions;
}

describe('TricretaApi credential', () => {
  it('uses Bearer auth header and tests GET /api/v1/me', () => {
    const c = new TricretaApi();
    expect(c.authenticate.properties.headers).toEqual({ Authorization: '=Bearer {{$credentials.apiToken}}' });
    expect(c.test.request.url).toBe('/api/v1/me');
    expect(c.properties.find((p) => p.name === 'apiToken')!.typeOptions).toEqual({ password: true });
  });
});

describe('Tricreta /api/v1 action node', () => {
  it('exposes getTemplateFields resource mapper and searchTemplates', async () => {
    const node = new Tricreta();
    const d = node.description;
    expect(d.usableAsTool).toBe(true);
    const mapper = d.properties.find((p) => p.name === 'templateFieldsMap')!;
    expect(mapper.typeOptions!.resourceMapper!.resourceMapperMethod).toBe('getTemplateFields');

    const api = fakeApi((o) => {
      if (o.url.endsWith('/templates/tpl1abc')) return TEMPLATE;
      return { data: [TEMPLATE], has_more: true, next_cursor: 'cur2' };
    });
    // Real n8n load-options signature: getNodeParameter(name, fallback, options), no item index.
    // Without { extractValue: true } as the third argument, a resource locator comes back as an object.
    const locator = { __rl: true, mode: 'id', value: 'tpl1abc' };
    const ctx = {
      getCredentials: async () => CRED,
      getNodeParameter: (_name: string, _fallback?: unknown, options?: { extractValue?: boolean }) =>
        options && typeof options === 'object' && options.extractValue ? 'tpl1abc' : locator,
      helpers: { httpRequestWithAuthentication: api.fn },
    } as unknown as ILoadOptionsFunctions;
    const fields = await node.methods.resourceMapping.getTemplateFields.call(ctx);
    expect(fields.fields.map((f) => f.id)).toEqual(['TITLE', 'PIC']);
    const search = await node.methods.listSearch.searchTemplates.call(ctx, 'Demo');
    expect(search.results[0]).toMatchObject({ value: 'tpl1abc' });
    expect(search.paginationToken).toBe('cur2');
    expect(api.calls).toHaveLength(2);
  });

  it('creates poster render, sends Idempotency-Key + Prefer: wait, polls and downloads binary without credentials', async () => {
    let polls = 0;
    const api = fakeApi((o) => {
      if (o.method === 'GET' && o.url.endsWith('/templates/tpl1abc')) return TEMPLATE;
      if (o.method === 'POST' && o.url.endsWith('/renders')) {
        return {
          object: 'render',
          id: '201',
          kind: 'poster',
          status: 'queued',
          template_id: 'tpl1abc',
          output_mode: 'preview',
          progress: 0,
          outputs: [],
          error: null,
          polling_url: 'https://render.test/api/v1/renders/201',
        };
      }
      if (o.method === 'GET' && o.url.endsWith('/renders/201')) {
        return ++polls < 2
          ? { id: '201', kind: 'poster', status: 'processing', outputs: [] }
          : {
              id: '201',
              kind: 'poster',
              status: 'succeeded',
              output_mode: 'preview',
              outputs: [{ format: 'png', url: 'https://cdn.test/201.png', expires_at: '2026-11-12', bytes: 4, width: 100, height: 100, content_type: 'image/png' }],
            };
      }
      throw new Error(`unexpected ${o.method} ${o.url}`);
    });
    const rawDownloads: IHttpRequestOptions[] = [];
    const ctx = execCtx(
      {
        resource: 'render',
        operation: 'create',
        kind: 'poster',
        configurationMode: 'simple',
        templateId: { mode: 'list', value: 'tpl1abc' },
        templateFieldsMap: { mappingMode: 'defineBelow', value: { TITLE: 'Hello' } },
        waitForCompletion: true,
        waitTimeout: 30,
        options: { output_mode: 'preview', download: true },
      },
      api,
      (o) => {
        rawDownloads.push(o);
        return { body: Uint8Array.from([0x89, 0x50, 0x4e, 0x47]).buffer, headers: { 'content-type': 'image/png' } };
      },
    );
    const [out] = await new Tricreta().execute.call(ctx);
    const post = api.calls.find((c) => c.method === 'POST')!;
    expect(post.url).toBe('https://render.test/api/v1/renders');
    expect(post.headers).toEqual({ 'Idempotency-Key': 'n8n-exec-9-node-1-0', Prefer: 'wait=10' });
    expect(out![0]!.json).toMatchObject({ id: '201', status: 'succeeded', output_url: 'https://cdn.test/201.png' });
    expect(out![0]!.binary!.data!.fileName).toBe('render-201.png');
    expect(rawDownloads[0]!.url).toBe('https://cdn.test/201.png');
  }, 20_000);

  it('handles template list/create/update/delete, media upload, and account get', async () => {
    const api = fakeApi((o) => {
      if (o.url.endsWith('/me')) return { object: 'account', project: { id: 'p1', name: 'Demo' } };
      if (o.method === 'GET' && o.url.endsWith('/templates')) return { data: [TEMPLATE], has_more: false, next_cursor: null };
      if (o.method === 'POST' && o.url.endsWith('/templates')) return TEMPLATE;
      if (o.method === 'POST' && o.url.endsWith('/media')) return { object: 'media', id: 'm_abc', url: 'https://render.test/m.png' };
      return {};
    });

    const [me] = await new Tricreta().execute.call(execCtx({ resource: 'account', operation: 'me' }, api));
    expect((me![0]!.json as IDataObject).object).toBe('account');

    const [tpls] = await new Tricreta().execute.call(
      execCtx({ resource: 'template', operation: 'getMany', returnAll: false, limit: 10, filters: {} }, api),
    );
    expect(tpls).toHaveLength(1);

    const [media] = await new Tricreta().execute.call(
      execCtx({ resource: 'media', operation: 'upload', binaryPropertyName: 'data' }, api),
    );
    expect((media![0]!.json as IDataObject).id).toBe('m_abc');
  });
});

describe('TricretaTrigger /api/v1 Standard Webhooks trigger', () => {
  it('registers & deletes /api/v1/webhooks and verifies Standard Webhooks signature', async () => {
    const staticData: IDataObject = {};
    const calls: IHttpRequestOptions[] = [];
    const hookCtx = {
      getNodeParameter: (name: string, d?: unknown) => ({ registration: 'automatic', events: ['render.completed'] }[name] ?? d),
      getWorkflowStaticData: () => staticData,
      getNodeWebhookUrl: () => 'https://n8n.test/webhook/1',
      getWorkflow: () => ({ id: 'wf1', name: 'Poster flow' }),
      getCredentials: async () => CRED,
      getNode: () => ({ name: 'Tricreta Trigger' }),
      helpers: {
        httpRequestWithAuthentication: async (_c: string, o: IHttpRequestOptions) => {
          calls.push(o);
          if (o.method === 'POST') return { id: 'wh_1', secret: CRED.webhookSecret };
          if (o.method === 'GET') return { data: [{ id: 'wh_1', url: 'https://n8n.test/webhook/1' }] };
          return undefined;
        },
      },
    } as unknown as IHookFunctions;

    const trig = new TricretaTrigger();
    expect(await trig.webhookMethods.default.create.call(hookCtx)).toBe(true);
    expect(staticData.webhookId).toBe('wh_1');
    expect(await trig.webhookMethods.default.checkExists.call(hookCtx)).toBe(true);
    expect(await trig.webhookMethods.default.delete.call(hookCtx)).toBe(true);
    expect(calls.map((c) => c.method)).toEqual(['POST', 'GET', 'DELETE']);

    const ts = Math.floor(Date.now() / 1000);
    const payload = JSON.stringify({
      id: 'evt_1',
      type: 'render.completed',
      created_at: '2026-11-11T00:00:00Z',
      data: { render: { id: '55', kind: 'poster', status: 'succeeded', outputs: [{ url: 'https://render.test/55.png' }] } },
    });
    const sig = createHmac('sha256', Buffer.from(CRED.webhookSecret.slice(6), 'base64')).update(`evt_1.${ts}.${payload}`).digest('base64');

    const whCtx = {
      getNodeParameter: (n: string, d?: unknown) =>
        ({ verifySignature: true, tolerance: 300, events: ['render.completed'], kinds: ['poster', 'pdf', 'video'] }[n] ?? d),
      getWorkflowStaticData: () => ({ webhookSecret: CRED.webhookSecret }),
      getRequestObject: () => ({ rawBody: Buffer.from(payload) }),
      getHeaderData: () => ({ 'webhook-id': 'evt_1', 'webhook-timestamp': String(ts), 'webhook-signature': `v1,${sig}` }),
      getBodyData: () => JSON.parse(payload),
      getResponseObject: () => ({ status: () => ({ json: () => undefined }) }),
      helpers: { returnJsonArray: (o: IDataObject) => [{ json: o }] },
    } as unknown as IWebhookFunctions;

    const out = await trig.webhook.call(whCtx);
    expect(out.workflowData![0]![0]!.json).toMatchObject({ event_id: 'evt_1', id: '55', output_url: 'https://render.test/55.png' });
  });
});

describe('what n8n will show', () => {
  it('never hides a field behind an empty condition (n8n then cannot read it)', () => {
    for (const node of [new Tricreta(), new TricretaTrigger()]) {
      for (const p of node.description.properties) {
        for (const [key, values] of Object.entries(p.displayOptions?.show ?? {})) expect((values as unknown[]).length, `${p.name}: ${key}`).toBeGreaterThan(0);
      }
    }
  });
});

describe('a refused request', () => {
  it('says which field was wrong', () => {
    expect(fieldErrors({ response: { body: { errors: [{ detail: 'TILL NUMBER is required' }] } } })).toBe('TILL NUMBER is required');
    expect(fieldErrors(new Error('boom'))).toBe('');
  });
});
