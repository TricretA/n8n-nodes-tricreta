import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  apiBase,
  buildV1RenderBody,
  buildV1TemplateCreateBody,
  buildV1TemplateUpdateBody,
  checkStandardWebhookSignature,
  mapperToFieldValues,
  multipartBody,
  pollRender,
  renderOutputUrl,
  templateFieldsToMapper,
  type V1Field,
  type V1Render,
} from '../nodes/Tricreta/GenericFunctions';

const FIELDS: V1Field[] = [
  {
    key: 'TITLE',
    label: 'Headline',
    layer: 'TITLE',
    property: 'text',
    layer_type: 'text',
    kind: 'text',
    required: true,
    max_length: 40,
    pattern: null,
    options: null,
    default: 'Hi',
    description: null,
    accepts: 'string',
  },
  {
    key: 'PIC',
    label: 'Photo',
    layer: 'PIC',
    property: 'image',
    layer_type: 'picture',
    kind: 'image',
    required: false,
    max_length: null,
    pattern: null,
    options: null,
    default: null,
    description: null,
    accepts: 'url_or_media',
  },
  {
    key: 'SIZE',
    label: 'Size',
    layer: 'SIZE',
    property: 'text',
    layer_type: 'text',
    kind: 'select',
    required: false,
    max_length: null,
    pattern: null,
    options: [
      { value: 'sm', label: 'Small' },
      { value: 'lg', label: 'Large' },
    ],
    default: 'sm',
    description: null,
    accepts: 'string',
  },
];

describe('/api/v1 resource mapper & request builders', () => {
  it('converts v1 template fields to ResourceMapperFields', () => {
    const mapped = templateFieldsToMapper(FIELDS);
    expect(mapped[0]).toMatchObject({ id: 'TITLE', required: true, type: 'string', removed: false });
    expect(mapped[2]).toMatchObject({
      id: 'SIZE',
      type: 'options',
      options: [
        { name: 'Small', value: 'sm' },
        { name: 'Large', value: 'lg' },
      ],
    });
  });

  it('maps values and automatically wraps m_ media IDs for url_or_media fields', () => {
    expect(
      mapperToFieldValues(
        { TITLE: 'Sale', PIC: 'm_0123456789abcdef0123456789abcdef', SIZE: '' },
        FIELDS,
      ),
    ).toEqual({
      TITLE: 'Sale',
      PIC: { media_id: 'm_0123456789abcdef0123456789abcdef' },
    });
  });

  it('builds poster, pdf, and video /api/v1/renders payloads', () => {
    expect(apiBase('https://render.example.com/')).toBe('https://render.example.com/api/v1');
    expect(
      buildV1RenderBody({
        kind: 'poster',
        mode: 'simple',
        templateId: 'tpl1',
        fields: { TITLE: 'Hi' },
        options: { format: 'png', width: 800, output_mode: 'preview' },
      }),
    ).toEqual({
      kind: 'poster',
      template_id: 'tpl1',
      fields: { TITLE: 'Hi' },
      options: { format: 'png', width: 800 },
      output_mode: 'preview',
    });

    expect(
      buildV1RenderBody({
        kind: 'pdf',
        mode: 'advanced',
        json: '[{"template_id":"t1"},{"template_id":"t2"}]',
        options: { dpi: 300, color_mode: 'cmyk' },
      }),
    ).toEqual({
      kind: 'pdf',
      pages: [{ template_id: 't1' }, { template_id: 't2' }],
      options: { dpi: 300, color_mode: 'cmyk' },
    });

    expect(
      buildV1RenderBody({
        kind: 'video',
        mode: 'simple',
        templateId: 'vid1',
        fields: { TITLE: 'Yo' },
        options: { fps: 30, canvas_background: 'blur' },
      }),
    ).toEqual({
      kind: 'video',
      clips: [{ template_id: 'vid1', fields: { TITLE: 'Yo' } }],
      options: { fps: 30, canvas_background: 'blur' },
    });
  });

  it('builds template create & update bodies, multipart body, and polls render', async () => {
    expect(buildV1TemplateCreateBody('Card', 'poster', 800, 600, { tags: 'a, b' })).toEqual({
      title: 'Card',
      kind: 'poster',
      width: 800,
      height: 600,
      tags: ['a', 'b'],
    });
    expect(buildV1TemplateUpdateBody({ title: 'Renamed', listed: false })).toEqual({ title: 'Renamed', listed: false });

    const mp = multipartBody([{ field: 'file', filename: 'x.png', contentType: 'image/png', data: Buffer.from('abc') }], 'b1');
    expect(mp.body.toString('utf8')).toContain('filename="x.png"');

    let calls = 0;
    const initial: V1Render = {
      id: '10',
      kind: 'poster',
      status: 'queued',
      template_id: 't1',
      output_mode: 'preview',
      progress: 0,
      outputs: [],
      error: null,
      polling_url: 'http://x/api/v1/renders/10',
    };
    const res = await pollRender(
      initial,
      async () =>
        ++calls < 2
          ? { ...initial, status: 'processing', progress: 50 }
          : {
              ...initial,
              status: 'succeeded',
              outputs: [{ format: 'png', url: 'https://x/out.png', expires_at: '2026-11-12', bytes: 10, width: 100, height: 100, content_type: 'image/png' }],
            },
      { timeoutMs: 5000, intervalMs: 1, sleep: async () => undefined },
    );
    expect(res.timedOut).toBe(false);
    expect(renderOutputUrl(res.render)).toBe('https://x/out.png');
  });

  it('verifies Standard Webhooks known-answer vector, rotation sigs, tamper & replay window', () => {
    const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
    const whId = 'msg_p5jXN8AQM9LWM0D4loKWxJek';
    const ts = 1614265330;
    const payload = '{"test": 2432232314}';
    const headers = {
      'webhook-id': whId,
      'webhook-timestamp': String(ts),
      'webhook-signature': 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
    };
    expect(checkStandardWebhookSignature(payload, headers, secret, 300, ts + 10)).toBeNull();
    expect(checkStandardWebhookSignature(payload + ' ', headers, secret, 300, ts)).toMatch(/mismatch/);
    expect(checkStandardWebhookSignature(payload, headers, secret, 300, ts + 301)).toMatch(/tolerance/);

    const rawSec = 'whsec_' + Buffer.from('0123456789abcdef').toString('base64');
    const sig = createHmac('sha256', Buffer.from(rawSec.slice(6), 'base64')).update(`id1.${ts}.${payload}`).digest('base64');
    expect(
      checkStandardWebhookSignature(
        payload,
        { 'Webhook-Id': 'id1', 'Webhook-Timestamp': String(ts), 'Webhook-Signature': `v1,deadbeef v1,${sig}` },
        rawSec,
        300,
        ts,
      ),
    ).toBeNull();
  });
});
