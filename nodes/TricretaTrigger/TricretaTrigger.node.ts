import {
  NodeApiError,
  NodeConnectionTypes,
  NodeOperationError,
  sleep,
  type IDataObject,
  type IHookFunctions,
  type INodeType,
  type INodeTypeDescription,
  type IWebhookFunctions,
  type IWebhookResponseData,
  type JsonObject,
} from 'n8n-workflow';
import {
  apiBase,
  checkStandardWebhookSignature,
  renderOutputUrl,
  type V1Render,
} from '../Tricreta/GenericFunctions';

const CRED = 'tricretaApi';

/**
 * Starts a workflow when a render reaches a terminal state (`render.completed`,
 * `render.failed`, `render.cancelled`), verifying Standard Webhooks signatures.
 */
export class TricretaTrigger implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'Tricreta Trigger',
    name: 'tricretaTrigger',
    icon: { light: 'file:tricreta.svg', dark: 'file:tricreta.dark.svg' },
    subtitle: '={{"On " + ($parameter["events"] || []).join(", ")}}',
    group: ['trigger'],
    version: 1,
    description: 'Starts the workflow on /api/v1 Standard Webhooks render events',
    defaults: { name: 'Tricreta Trigger' },
    inputs: [],
    outputs: [NodeConnectionTypes.Main],
    credentials: [{ name: CRED, required: true }],
    webhooks: [{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook' }],
    properties: [
      {
        displayName: 'Registration',
        name: 'registration',
        type: 'options',
        options: [
          {
            name: 'Automatic (Project Webhook)',
            value: 'automatic',
            description: 'Subscribe via POST /api/v1/webhooks on activation and remove on deactivation',
          },
          {
            name: 'Manual (Custom URL / Per-Render Webhook URL)',
            value: 'manual',
            description: 'Configure your endpoint manually or pass the node URL as webhook_url on a render',
          },
        ],
        default: 'automatic',
      },
      {
        displayName: 'Copy this node\'s Production URL into your webhook settings or into webhook_url on a render request.',
        name: 'notice',
        type: 'notice',
        default: '',
        displayOptions: { show: { registration: ['manual'] } },
      },
      {
        displayName: 'Events',
        name: 'events',
        type: 'multiOptions',
        options: [
          { name: 'Render Cancelled', value: 'render.cancelled' },
          { name: 'Render Completed', value: 'render.completed' },
          { name: 'Render Failed', value: 'render.failed' },
        ],
        default: ['render.completed'],
        description: 'Which render lifecycle events trigger this workflow',
      },
      {
        displayName: 'Kinds',
        name: 'kinds',
        type: 'multiOptions',
        options: [
          { name: 'PDF', value: 'pdf' },
          { name: 'Poster', value: 'poster' },
          { name: 'Video', value: 'video' },
        ],
        default: ['poster', 'pdf', 'video'],
        description: 'Only start the workflow for these render kinds',
      },
      {
        displayName: 'Verify Signature',
        name: 'verifySignature',
        type: 'boolean',
        default: true,
        description: 'Whether to verify Standard Webhooks signature headers',
      },
      {
        displayName: 'Signature Tolerance (Seconds)',
        name: 'tolerance',
        type: 'number',
        default: 300,
        description: 'Reject events older than this many seconds (0 disables replay check)',
        displayOptions: { show: { verifySignature: [true] } },
      },
    ],
  };

  webhookMethods = {
    default: {
      async checkExists(this: IHookFunctions): Promise<boolean> {
        if (this.getNodeParameter('registration', 'automatic') !== 'automatic') return true;
        const data = this.getWorkflowStaticData('node');
        if (!data.webhookId) return false;
        const url = this.getNodeWebhookUrl('default');
        const list = await requestOrNull<{ data?: IDataObject[] }>(this, 'GET', '/webhooks');
        const subs = list?.data ?? [];
        if (subs.some((s) => String(s.id) === String(data.webhookId) && s.url === url)) return true;
        delete data.webhookId;
        delete data.webhookSecret;
        return false;
      },
      async create(this: IHookFunctions): Promise<boolean> {
        if (this.getNodeParameter('registration', 'automatic') !== 'automatic') return true;
        const events = this.getNodeParameter('events', ['render.completed']) as string[];
        if (!events.length) {
          throw new NodeOperationError(this.getNode(), 'Select at least one webhook event');
        }
        const wfName = this.getWorkflow().name ?? this.getWorkflow().id ?? 'workflow';
        const sub = await requestOrNull<IDataObject>(this, 'POST', '/webhooks', {
          url: this.getNodeWebhookUrl('default'),
          events,
          description: `n8n: ${wfName}`,
        });
        if (!sub?.id) {
          throw new NodeOperationError(
            this.getNode(),
            'Failed to register project webhook via POST /api/v1/webhooks',
          );
        }
        const data = this.getWorkflowStaticData('node');
        data.webhookId = String(sub.id);
        if (typeof sub.secret === 'string' && sub.secret) data.webhookSecret = sub.secret;
        return true;
      },
      async delete(this: IHookFunctions): Promise<boolean> {
        const data = this.getWorkflowStaticData('node');
        if (!data.webhookId) return true;
        await requestOrNull(this, 'DELETE', `/webhooks/${encodeURIComponent(String(data.webhookId))}`);
        delete data.webhookId;
        delete data.webhookSecret;
        return true;
      },
    },
  };

  async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
    const req = this.getRequestObject() as unknown as { rawBody?: Buffer; body?: unknown };
    const headers = this.getHeaderData() as Record<string, string | string[] | undefined>;
    const body = (this.getBodyData() ?? {}) as IDataObject;
    const res = this.getResponseObject();

    if (this.getNodeParameter('verifySignature', true) as boolean) {
      const staticSecret = this.getWorkflowStaticData('node').webhookSecret;
      let secret = typeof staticSecret === 'string' ? staticSecret : '';
      if (!secret) {
        try {
          secret = String((await this.getCredentials(CRED)).webhookSecret ?? '');
        } catch {
          secret = '';
        }
      }
      if (!secret) {
        res.status(500).json({ error: 'Signature verification is enabled, but no webhook secret is available' });
        return { noWebhookResponse: true };
      }
      const raw = req.rawBody ?? Buffer.from(JSON.stringify(body));
      const problem = checkStandardWebhookSignature(
        raw,
        headers,
        secret,
        Number(this.getNodeParameter('tolerance', 300)),
      );
      if (problem) {
        res.status(401).json({ error: problem });
        return { noWebhookResponse: true };
      }
    }

    const eventType = typeof body.type === 'string' ? body.type : 'unknown';
    const dataObj = (body.data && typeof body.data === 'object' ? body.data : {}) as IDataObject;
    const render = (dataObj.render && typeof dataObj.render === 'object' ? dataObj.render : body) as V1Render;
    const kind = render.kind;

    const wantedEvents = this.getNodeParameter('events', ['render.completed']) as string[];
    const wantedKinds = this.getNodeParameter('kinds', ['poster', 'pdf', 'video']) as string[];
    if (
      eventType === 'webhook.test' ||
      !wantedEvents.includes(eventType) ||
      !kind ||
      !wantedKinds.includes(kind)
    ) {
      return { webhookResponse: { received: true, ignored: true } };
    }

    return {
      workflowData: [
        this.helpers.returnJsonArray({
          event_id: body.id ?? null,
          event_type: eventType,
          created_at: body.created_at ?? null,
          ...render,
          output_url: renderOutputUrl(render),
        }),
      ],
    };
  }
}

async function requestOrNull<T = IDataObject>(
  ctx: IHookFunctions,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: IDataObject,
): Promise<T | null> {
  const cred = await ctx.getCredentials(CRED);
  try {
    return (await ctx.helpers.httpRequestWithAuthentication.call(ctx, CRED, {
      method,
      url: `${apiBase(String(cred.baseUrl))}${path}`,
      json: method !== 'DELETE',
      ...(body ? { body } : {}),
    })) as T;
  } catch (err) {
    const o = err as { httpCode?: string | number; statusCode?: number; response?: { status?: number }; cause?: { status?: number } };
    const is404 = String(o?.httpCode) === '404' || o?.statusCode === 404 || o?.response?.status === 404 || o?.cause?.status === 404;
    if (is404) return null;
    await sleep(0);
    throw new NodeApiError(ctx.getNode(), err as JsonObject);
  }
}
