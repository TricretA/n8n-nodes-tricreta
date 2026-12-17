import {
  NodeApiError,
  NodeConnectionTypes,
  NodeOperationError,
  sleep,
  type IDataObject,
  type IExecuteFunctions,
  type IHttpRequestMethods,
  type IHttpRequestOptions,
  type ILoadOptionsFunctions,
  type INodeExecutionData,
  type INodeListSearchResult,
  type INodeProperties,
  type INodeType,
  type INodeTypeDescription,
  type JsonObject,
  type ResourceMapperFields,
  type ResourceMapperValue,
} from 'n8n-workflow';
import {
  apiBase,
  buildV1RenderBody,
  buildV1TemplateCreateBody,
  buildV1TemplateUpdateBody,
  mapperToFieldValues,
  multipartBody,
  pollRender,
  renderOutputUrl,
  templateFieldsToMapper,
  type V1CreateOptions,
  type V1Render,
  type V1RenderKind,
  type V1Template,
} from './GenericFunctions';

const CRED = 'tricretaApi';
type Ctx = IExecuteFunctions | ILoadOptionsFunctions;

async function api<T = IDataObject>(
  ctx: Ctx,
  method: IHttpRequestMethods,
  path: string,
  opts: Partial<IHttpRequestOptions> = {},
): Promise<T> {
  const cred = await ctx.getCredentials(CRED);
  const baseOrigin = new URL(String(cred.baseUrl)).origin;
  const url = /^https?:\/\//i.test(path) ? path : `${apiBase(String(cred.baseUrl))}${path}`;
  if (/^https?:\/\//i.test(path) && new URL(path).origin !== baseOrigin) {
    throw new NodeOperationError(
      (ctx as IExecuteFunctions).getNode(),
      `Refusing to call ${new URL(path).origin} with API credentials`,
    );
  }
  try {
    return (await ctx.helpers.httpRequestWithAuthentication.call(ctx, CRED, {
      method,
      url,
      json: method !== 'DELETE',
      ...opts,
    })) as T;
  } catch (error) {
    // n8n shows only "request is invalid"; say which field the server objected to.
    const said = fieldErrors(error);
    const node = (ctx as IExecuteFunctions).getNode();
    throw said ? new NodeApiError(node, error as JsonObject, { message: said }) : new NodeApiError(node, error as JsonObject);
  }
}

/** The `errors[].detail` of a validation answer, wherever this n8n version put the response body. */
export function fieldErrors(error: unknown): string {
  const e = error as { response?: { body?: unknown; data?: unknown }; cause?: { response?: { data?: unknown } }; error?: unknown };
  for (const body of [e.response?.body, e.response?.data, e.cause?.response?.data, e.error]) {
    const list = (body as { errors?: Array<{ detail?: unknown }> } | undefined)?.errors;
    const said = Array.isArray(list) ? list.map((x) => x?.detail).filter((d) => typeof d === 'string') : [];
    if (said.length) return said.join('; ');
  }
  return '';
}

/** The template ID from the resource locator, as a plain string. */
function locatorValue(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (v && typeof v === 'object' && typeof (v as { value?: unknown }).value === 'string') {
    return ((v as { value: string }).value).trim();
  }
  return '';
}

function templateIdOf(ctx: IExecuteFunctions, i = 0): string {
  return locatorValue(ctx.getNodeParameter('templateId', i, '', { extractValue: true }));
}

/** Load-options calls have no item index: getNodeParameter(name, fallback, options). */
function templateIdForLoadOptions(ctx: ILoadOptionsFunctions): string {
  const current = ctx.getCurrentNodeParameter?.('templateId', { extractValue: true });
  return locatorValue(current) || locatorValue(ctx.getNodeParameter('templateId', '', { extractValue: true }));
}

const show = (resource: string[], operation: string[], extra: Record<string, unknown[]> = {}) => ({
  // no operations given = no operation condition; an empty list would hide the field for ever
  show: { resource, ...(operation.length ? { operation } : {}), ...extra },
});

const renderCreateProps: INodeProperties[] = [
  {
    displayName: 'Render Kind',
    name: 'kind',
    type: 'options',
    noDataExpression: true,
    options: [
      { name: 'PDF', value: 'pdf' },
      { name: 'Poster', value: 'poster' },
      { name: 'Video', value: 'video' },
    ],
    default: 'poster',
    displayOptions: show(['render'], ['create']),
  },
  {
    displayName: 'Configuration Mode',
    name: 'configurationMode',
    type: 'options',
    options: [
      { name: 'Simple (Map Fields)', value: 'simple', description: 'Select a template and fill its dynamic fields' },
      { name: 'Advanced (JSON)', value: 'advanced', description: 'Provide fields, pages, or clips as raw JSON' },
    ],
    default: 'simple',
    displayOptions: show(['render'], ['create']),
  },
  {
    displayName: 'Template',
    name: 'templateId',
    type: 'resourceLocator',
    default: { mode: 'list', value: '' },
    required: true,
    modes: [
      {
        displayName: 'From List',
        name: 'list',
        type: 'list',
        typeOptions: { searchListMethod: 'searchTemplates', searchable: true },
      },
      {
        displayName: 'By ID',
        name: 'id',
        type: 'string',
        placeholder: 'e.g. k3x9p2m7q1a8z',
      },
    ],
    displayOptions: show(['render'], ['create'], { configurationMode: ['simple'] }),
  },
  {
    displayName: 'Fields',
    name: 'templateFieldsMap',
    type: 'resourceMapper',
    noDataExpression: true,
    default: { mappingMode: 'defineBelow', value: null },
    required: true,
    typeOptions: {
      loadOptionsDependsOn: ['templateId.value'],
      resourceMapper: {
        resourceMapperMethod: 'getTemplateFields',
        mode: 'add',
        fieldWords: { singular: 'field', plural: 'fields' },
        addAllFields: false,
        multiKeyMatch: false,
        supportAutoMap: true,
      },
    },
    description: 'Values for the dynamic fields of the selected template',
    displayOptions: show(['render'], ['create'], { configurationMode: ['simple'] }),
  },
  {
    displayName: 'Template',
    name: 'templateId',
    type: 'resourceLocator',
    default: { mode: 'list', value: '' },
    required: true,
    modes: [
      {
        displayName: 'From List',
        name: 'list',
        type: 'list',
        typeOptions: { searchListMethod: 'searchTemplates', searchable: true },
      },
      { displayName: 'By ID', name: 'id', type: 'string', placeholder: 'e.g. k3x9p2m7q1a8z' },
    ],
    displayOptions: show(['render'], ['create'], { kind: ['poster'], configurationMode: ['advanced'] }),
  },
  {
    displayName: 'Fields (JSON)',
    name: 'fieldsJson',
    type: 'json',
    default: '{\n  "TITLE": "Hello"\n}',
    description: 'Object mapping /api/v1 field keys to string, number, or { "media_id": "..." } values',
    displayOptions: show(['render'], ['create'], { kind: ['poster'], configurationMode: ['advanced'] }),
  },
  {
    displayName: 'Pages (JSON)',
    name: 'pagesJson',
    type: 'json',
    default: '[\n  { "template_id": "", "fields": { "TITLE": "Page 1" } }\n]',
    description: 'Array of PDF pages, each { "template_id", "fields" }',
    displayOptions: show(['render'], ['create'], { kind: ['pdf'], configurationMode: ['advanced'] }),
  },
  {
    displayName: 'Clips (JSON)',
    name: 'clipsJson',
    type: 'json',
    default: '[\n  { "template_id": "", "fields": { "TITLE": "Clip 1" } }\n]',
    description: 'Array of video clips, each { "template_id", "fields" }',
    displayOptions: show(['render'], ['create'], { kind: ['video'], configurationMode: ['advanced'] }),
  },
  {
    displayName: 'Wait for Completion',
    name: 'waitForCompletion',
    type: 'boolean',
    default: true,
    description: 'Whether to send Prefer: wait and poll until the render finishes',
    displayOptions: show(['render'], ['create']),
  },
  {
    displayName: 'Wait Timeout (Seconds)',
    name: 'waitTimeout',
    type: 'number',
    typeOptions: { minValue: 5, maxValue: 3600 },
    default: 300,
    description: 'Maximum seconds to wait for render completion before timing out',
    displayOptions: show(['render'], ['create'], { waitForCompletion: [true] }),
  },
  {
    displayName: 'Options',
    name: 'options',
    type: 'collection',
    placeholder: 'Add Option',
    default: {},
    displayOptions: show(['render'], ['create']),
    options: [
      {
        displayName: 'Canvas Background',
        name: 'canvas_background',
        type: 'string',
        default: '',
        placeholder: '#000000 or blur',
      },
      {
        displayName: 'Color Mode',
        name: 'color_mode',
        type: 'options',
        default: 'rgb',
        options: [
          { name: 'CMYK', value: 'cmyk' },
          { name: 'RGB', value: 'rgb' },
        ],
      },
      {
        displayName: 'Download Binary Output',
        name: 'download',
        type: 'boolean',
        default: true,
        description: 'Whether to download the output file into the n8n binary property "data"',
      },
      {
        displayName: 'DPI',
        name: 'dpi',
        type: 'options',
        default: 0,
        options: [
          { name: '96', value: 96 },
          { name: '150', value: 150 },
          { name: '300', value: 300 },
          { name: 'Default', value: 0 },
        ],
        description: 'PDF rasterization DPI',
      },
      { displayName: 'Filename', name: 'filename', type: 'string', default: '' },
      {
        displayName: 'Format',
        name: 'format',
        type: 'options',
        default: 'auto',
        options: [
          { name: 'Auto', value: 'auto' },
          { name: 'JPG', value: 'jpg' },
          { name: 'PNG', value: 'png' },
          { name: 'WebP', value: 'webp' },
        ],
        description: 'Poster output format',
      },
      {
        displayName: 'FPS',
        name: 'fps',
        type: 'number',
        typeOptions: { minValue: 0, maxValue: 30 },
        default: 0,
        description: 'Video frame rate (1..30; 0 uses default)',
      },
      {
        displayName: 'Height',
        name: 'height',
        type: 'number',
        default: 0,
        description: 'Output height in pixels (0 keeps template aspect ratio)',
      },
      {
        displayName: 'Metadata (JSON)',
        name: 'metadata',
        type: 'string',
        default: '',
        description: 'Optional string-to-string key/value JSON metadata (max 16 keys)',
      },
      {
        displayName: 'Output Mode',
        name: 'output_mode',
        type: 'options',
        default: 'final',
        options: [
          { name: 'Final (Deliverable)', value: 'final' },
          { name: 'Preview (Free, Watermarked)', value: 'preview' },
        ],
      },
      {
        displayName: 'Webhook URL',
        name: 'webhook_url',
        type: 'string',
        default: '',
        description: 'Optional HTTPS URL that receives one signed event when this render completes',
      },
      {
        displayName: 'Width',
        name: 'width',
        type: 'number',
        default: 0,
        description: 'Output width in pixels (0 keeps template aspect ratio)',
      },
    ],
  },
];

export class Tricreta implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'Tricreta',
    name: 'tricreta',
    icon: { light: 'file:tricreta.svg', dark: 'file:tricreta.dark.svg' },
    group: ['transform'],
    version: 1,
    subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
    description: 'Render posters, PDFs, and videos via /api/v1 and manage templates and media',
    defaults: { name: 'Tricreta' },
    usableAsTool: true,
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    credentials: [{ name: CRED, required: true }],
    properties: [
      {
        displayName: 'Resource',
        name: 'resource',
        type: 'options',
        noDataExpression: true,
        options: [
          { name: 'Account', value: 'account' },
          { name: 'Media', value: 'media' },
          { name: 'Render', value: 'render' },
          { name: 'Template', value: 'template' },
        ],
        default: 'render',
      },
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        displayOptions: show(['render'], []),
        options: [
          { name: 'Cancel', value: 'cancel', action: 'Cancel a render', description: 'Cancel an in-flight render job' },
          {
            name: 'Create Render and Wait',
            value: 'create',
            action: 'Create render and wait',
            description: 'Render a poster, video, or PDF and optionally wait and download binary data',
          },
          { name: 'Delete', value: 'delete', action: 'Delete a render', description: 'Delete a render record and output' },
          { name: 'Get', value: 'get', action: 'Get a render', description: 'Get status and output URLs of a render' },
          { name: 'Get Many', value: 'getMany', action: 'List renders', description: 'List recent renders in the project' },
        ],
        default: 'create',
      },
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        displayOptions: show(['template'], []),
        options: [
          { name: 'Create', value: 'create', action: 'Create a template', description: 'Create a new template' },
          { name: 'Delete', value: 'delete', action: 'Delete a template', description: 'Delete a template' },
          { name: 'Get', value: 'get', action: 'Get a template', description: 'Get one template with dynamic fields' },
          { name: 'Get Many', value: 'getMany', action: 'List templates', description: 'List templates in the project' },
          { name: 'Update', value: 'update', action: 'Update a template', description: 'Patch template title, tags, description, or listed flag' },
        ],
        default: 'getMany',
      },
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        displayOptions: show(['media'], []),
        options: [{ name: 'Upload', value: 'upload', action: 'Upload media', description: 'Upload binary data and get media ID and URL' }],
        default: 'upload',
      },
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        displayOptions: show(['account'], []),
        options: [{ name: 'Get Info', value: 'me', action: 'Get account info', description: 'Read active project, scopes, limits, and features' }],
        default: 'me',
      },
      ...renderCreateProps,
      {
        displayName: 'Render ID',
        name: 'renderId',
        type: 'string',
        default: '',
        required: true,
        displayOptions: show(['render'], ['get', 'cancel', 'delete']),
      },
      {
        displayName: 'Download Binary Output',
        name: 'downloadGet',
        type: 'boolean',
        default: false,
        description: 'Whether to download the output file into binary property "data" if succeeded',
        displayOptions: show(['render'], ['get']),
      },
      {
        displayName: 'Title',
        name: 'title',
        type: 'string',
        default: '',
        required: true,
        displayOptions: show(['template'], ['create']),
      },
      {
        displayName: 'Kind',
        name: 'templateKind',
        type: 'options',
        options: [
          { name: 'PDF', value: 'pdf' },
          { name: 'Poster', value: 'poster' },
          { name: 'Video', value: 'video' },
        ],
        default: 'poster',
        displayOptions: show(['template'], ['create']),
      },
      {
        displayName: 'Width',
        name: 'width',
        type: 'number',
        typeOptions: { minValue: 1, maxValue: 8000 },
        default: 1080,
        displayOptions: show(['template'], ['create']),
      },
      {
        displayName: 'Height',
        name: 'height',
        type: 'number',
        typeOptions: { minValue: 1, maxValue: 8000 },
        default: 1080,
        displayOptions: show(['template'], ['create']),
      },
      {
        displayName: 'Additional Fields',
        name: 'templateExtra',
        type: 'collection',
        placeholder: 'Add Field',
        default: {},
        displayOptions: show(['template'], ['create']),
        options: [
          { displayName: 'Description', name: 'description', type: 'string', default: '' },
          { displayName: 'Library ID', name: 'library_id', type: 'string', default: '' },
          { displayName: 'Listed', name: 'listed', type: 'boolean', default: true },
          { displayName: 'Tags', name: 'tags', type: 'string', default: '', description: 'Comma-separated tags' },
        ],
      },
      {
        displayName: 'Update Fields',
        name: 'updateFields',
        type: 'collection',
        placeholder: 'Add Field',
        default: {},
        displayOptions: show(['template'], ['update']),
        options: [
          { displayName: 'Description', name: 'description', type: 'string', default: '' },
          { displayName: 'Listed', name: 'listed', type: 'boolean', default: true },
          { displayName: 'Tags', name: 'tags', type: 'string', default: '', description: 'Comma-separated tags (replaces existing)' },
          { displayName: 'Title', name: 'title', type: 'string', default: '' },
        ],
      },
      {
        displayName: 'Template',
        name: 'templateId',
        type: 'resourceLocator',
        default: { mode: 'list', value: '' },
        required: true,
        modes: [
          {
            displayName: 'From List',
            name: 'list',
            type: 'list',
            typeOptions: { searchListMethod: 'searchTemplates', searchable: true },
          },
          { displayName: 'By ID', name: 'id', type: 'string' },
        ],
        displayOptions: show(['template'], ['get', 'update', 'delete']),
      },
      {
        displayName: 'Return All',
        name: 'returnAll',
        type: 'boolean',
        default: false,
        description: 'Whether to return all results or only up to a given limit',
        displayOptions: show(['template', 'render'], ['getMany']),
      },
      {
        displayName: 'Limit',
        name: 'limit',
        type: 'number',
        typeOptions: { minValue: 1, maxValue: 100 },
        default: 50,
        description: 'Max number of results to return',
        displayOptions: show(['template', 'render'], ['getMany'], { returnAll: [false] }),
      },
      {
        displayName: 'Filters',
        name: 'filters',
        type: 'collection',
        placeholder: 'Add Filter',
        default: {},
        displayOptions: show(['template'], ['getMany']),
        options: [
          {
            displayName: 'Kind',
            name: 'kind',
            type: 'options',
            default: '',
            options: [
              { name: 'All', value: '' },
              { name: 'PDF', value: 'pdf' },
              { name: 'Poster', value: 'poster' },
              { name: 'Video', value: 'video' },
            ],
          },
          {
            displayName: 'Order',
            name: 'order',
            type: 'options',
            default: '-updated_at',
            options: [
              { name: 'Created (Newest First)', value: '-created_at' },
              { name: 'Created (Oldest First)', value: 'created_at' },
              { name: 'Title (A-Z)', value: 'title' },
              { name: 'Title (Z-A)', value: '-title' },
              { name: 'Updated (Newest First)', value: '-updated_at' },
              { name: 'Updated (Oldest First)', value: 'updated_at' },
            ],
          },
          { displayName: 'Search Query', name: 'q', type: 'string', default: '' },
          { displayName: 'Tag', name: 'tag', type: 'string', default: '' },
        ],
      },
      {
        displayName: 'Input Binary Field',
        name: 'binaryPropertyName',
        type: 'string',
        default: 'data',
        required: true,
        description: 'Name of the binary property containing the file to upload',
        displayOptions: show(['media'], ['upload']),
      },
    ],
  };

  methods = {
    listSearch: {
      async searchTemplates(
        this: ILoadOptionsFunctions,
        filter?: string,
        paginationToken?: string,
      ): Promise<INodeListSearchResult> {
        const qs: IDataObject = { limit: 50 };
        if (filter) qs.q = filter;
        if (paginationToken) qs.cursor = paginationToken;
        const page = await api<{ data: V1Template[]; has_more: boolean; next_cursor: string | null }>(
          this,
          'GET',
          '/templates',
          { qs },
        );
        return {
          results: page.data.map((t) => ({
            name: t.title,
            value: t.id,
            description: [t.kind, t.id, ...(t.tags ?? [])].join(' · '),
          })),
          paginationToken: page.has_more && page.next_cursor ? page.next_cursor : undefined,
        };
      },
    },
    resourceMapping: {
      async getTemplateFields(this: ILoadOptionsFunctions): Promise<ResourceMapperFields> {
        const id = templateIdForLoadOptions(this);
        if (!id) return { fields: [], emptyFieldsNotice: 'Choose a template first' };
        const t = await api<V1Template>(this, 'GET', `/templates/${encodeURIComponent(id)}`);
        const fields = templateFieldsToMapper(t.fields ?? []);
        return {
          fields,
          emptyFieldsNotice: fields.length ? undefined : 'This template exposes no dynamic fields',
        };
      },
    },
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const items = this.getInputData();
    const out: INodeExecutionData[] = [];
    for (let i = 0; i < items.length; i++) {
      try {
        const resource = this.getNodeParameter('resource', i) as string;
        const operation = this.getNodeParameter('operation', i) as string;
        if (resource === 'render') out.push(...(await renderOperation(this, i, operation)));
        else if (resource === 'template') out.push(...(await templateOperation(this, i, operation)));
        else if (resource === 'media') out.push(await mediaUpload(this, i));
        else if (resource === 'account') out.push({ json: await api(this, 'GET', '/me'), pairedItem: { item: i } });
        else throw new NodeOperationError(this.getNode(), `Unknown resource ${resource}`, { itemIndex: i });
      } catch (error) {
        if (this.continueOnFail()) {
          out.push({
            json: {
              error: (error as Error).message,
              ...((error as { render?: IDataObject }).render ? { render: (error as { render: IDataObject }).render } : {}),
            },
            pairedItem: { item: i },
          });
          continue;
        }
        throw error instanceof NodeOperationError || error instanceof NodeApiError
          ? error
          : new NodeApiError(this.getNode(), error as JsonObject, { itemIndex: i });
      }
    }
    return [out];
  }
}

async function attachBinaryIfWanted(
  ctx: IExecuteFunctions,
  i: number,
  render: V1Render,
  download: boolean,
): Promise<INodeExecutionData> {
  const outputUrl = renderOutputUrl(render);
  const item: INodeExecutionData = { json: { ...render, output_url: outputUrl }, pairedItem: { item: i } };
  if (download && render.status === 'succeeded' && outputUrl) {
    // Signed output URLs carry their own authorization; never attach API Bearer credentials.
    const res = (await ctx.helpers.httpRequest({
      method: 'GET',
      url: outputUrl,
      encoding: 'arraybuffer',
      returnFullResponse: true,
    })) as { body: ArrayBuffer; headers: Record<string, string> };
    const fmt = render.outputs?.[0]?.format ?? 'bin';
    const mime = res.headers['content-type'] ?? render.outputs?.[0]?.content_type ?? undefined;
    item.binary = {
      data: await ctx.helpers.prepareBinaryData(Buffer.from(res.body), `render-${render.id}.${fmt}`, mime),
    };
  }
  return item;
}

async function renderOperation(
  ctx: IExecuteFunctions,
  i: number,
  operation: string,
): Promise<INodeExecutionData[]> {
  if (operation === 'get') {
    const id = String(ctx.getNodeParameter('renderId', i)).trim();
    const render = await api<V1Render>(ctx, 'GET', `/renders/${encodeURIComponent(id)}`);
    const download = ctx.getNodeParameter('downloadGet', i, false) as boolean;
    return [await attachBinaryIfWanted(ctx, i, render, download)];
  }
  if (operation === 'cancel') {
    const id = String(ctx.getNodeParameter('renderId', i)).trim();
    const render = await api<V1Render>(ctx, 'POST', `/renders/${encodeURIComponent(id)}/cancel`);
    return [{ json: { ...render, output_url: renderOutputUrl(render) }, pairedItem: { item: i } }];
  }
  if (operation === 'delete') {
    const id = String(ctx.getNodeParameter('renderId', i)).trim();
    await api(ctx, 'DELETE', `/renders/${encodeURIComponent(id)}`);
    return [{ json: { id, deleted: true }, pairedItem: { item: i } }];
  }
  if (operation === 'getMany') {
    return listPaginated(ctx, i, '/renders', (r) => ({ ...r, output_url: renderOutputUrl(r as unknown as V1Render) }));
  }

  const kind = ctx.getNodeParameter('kind', i) as V1RenderKind;
  const mode = ctx.getNodeParameter('configurationMode', i) as 'simple' | 'advanced';
  const templateId = mode === 'simple' || kind === 'poster' ? templateIdOf(ctx, i) : undefined;
  let fieldValues: Record<string, unknown> | undefined;
  if (mode === 'simple') {
    const mapped = ctx.getNodeParameter('templateFieldsMap', i) as ResourceMapperValue;
    const tpl = templateId ? await api<V1Template>(ctx, 'GET', `/templates/${encodeURIComponent(templateId)}`) : null;
    fieldValues = mapperToFieldValues(mapped?.value as IDataObject, tpl?.fields ?? []);
  }
  const advancedJson =
    mode === 'advanced'
      ? ctx.getNodeParameter(kind === 'poster' ? 'fieldsJson' : kind === 'pdf' ? 'pagesJson' : 'clipsJson', i)
      : undefined;
  const rawOpts = ctx.getNodeParameter('options', i, {}) as V1CreateOptions;
  let body: IDataObject;
  try {
    body = buildV1RenderBody({
      kind,
      mode,
      templateId,
      fields: fieldValues,
      json: advancedJson,
      options: rawOpts,
    });
  } catch (e) {
    throw new NodeOperationError(ctx.getNode(), (e as Error).message, { itemIndex: i });
  }

  const waitForCompletion = ctx.getNodeParameter('waitForCompletion', i, true) as boolean;
  const idem = `n8n-${ctx.getExecutionId()}-${ctx.getNode().id}-${i}`;
  const headers: Record<string, string> = { 'Idempotency-Key': idem };
  if (waitForCompletion && kind === 'poster') headers.Prefer = 'wait=10';

  let render = await api<V1Render>(ctx, 'POST', '/renders', { body, headers });
  if (waitForCompletion) {
    const timeoutMs = Number(ctx.getNodeParameter('waitTimeout', i, 300)) * 1000;
    const polled = await pollRender(
      render,
      (id) => api<V1Render>(ctx, 'GET', `/renders/${encodeURIComponent(id)}`),
      {
        timeoutMs,
        intervalMs: kind === 'video' ? 3000 : 1000,
        maxIntervalMs: kind === 'video' ? 10_000 : 5000,
        sleep,
      },
    );
    render = polled.render;
    if (polled.timedOut) {
      throw Object.assign(
        new NodeOperationError(ctx.getNode(), `Render ${render.id} still ${render.status} after ${timeoutMs / 1000}s`, {
          itemIndex: i,
        }),
        { render },
      );
    }
    if (render.status === 'failed' || render.status === 'cancelled') {
      throw Object.assign(
        new NodeOperationError(
          ctx.getNode(),
          `Render ${render.id} ${render.status} (${render.error?.code ?? 'render_error'}): ${render.error?.detail ?? 'Failed'}`,
          { itemIndex: i },
        ),
        { render },
      );
    }
  }
  return [await attachBinaryIfWanted(ctx, i, render, rawOpts.download ?? true)];
}

async function listPaginated(
  ctx: IExecuteFunctions,
  i: number,
  path: string,
  mapFn: (item: IDataObject) => IDataObject = (x) => x,
  qsBase: IDataObject = {},
): Promise<INodeExecutionData[]> {
  const returnAll = ctx.getNodeParameter('returnAll', i) as boolean;
  const limit = returnAll ? Infinity : (ctx.getNodeParameter('limit', i) as number);
  const results: INodeExecutionData[] = [];
  let cursor: string | undefined;
  do {
    const pageSize = Number.isFinite(limit) ? Math.min(100, limit - results.length) : 100;
    const page = await api<{ data: IDataObject[]; has_more: boolean; next_cursor: string | null }>(ctx, 'GET', path, {
      qs: { ...qsBase, limit: pageSize, ...(cursor ? { cursor } : {}) },
    });
    for (const row of page.data) {
      if (results.length >= limit) break;
      results.push({ json: mapFn(row), pairedItem: { item: i } });
    }
    cursor = page.has_more && page.next_cursor ? page.next_cursor : undefined;
  } while (cursor && results.length < limit);
  return results;
}

async function templateOperation(
  ctx: IExecuteFunctions,
  i: number,
  operation: string,
): Promise<INodeExecutionData[]> {
  if (operation === 'get') {
    const id = templateIdOf(ctx, i);
    return [{ json: await api(ctx, 'GET', `/templates/${encodeURIComponent(id)}`), pairedItem: { item: i } }];
  }
  if (operation === 'create' || operation === 'update') {
    let body: IDataObject;
    try {
      body =
        operation === 'create'
          ? buildV1TemplateCreateBody(
              String(ctx.getNodeParameter('title', i, '')),
              ctx.getNodeParameter('templateKind', i, 'poster') as V1RenderKind,
              Number(ctx.getNodeParameter('width', i, 1080)),
              Number(ctx.getNodeParameter('height', i, 1080)),
              ctx.getNodeParameter('templateExtra', i, {}) as IDataObject,
            )
          : buildV1TemplateUpdateBody(ctx.getNodeParameter('updateFields', i, {}) as IDataObject);
    } catch (e) {
      throw new NodeOperationError(ctx.getNode(), (e as Error).message, { itemIndex: i });
    }
    const json =
      operation === 'create'
        ? await api(ctx, 'POST', '/templates', { body })
        : await api(ctx, 'PATCH', `/templates/${encodeURIComponent(templateIdOf(ctx, i))}`, { body });
    return [{ json, pairedItem: { item: i } }];
  }
  if (operation === 'delete') {
    const id = templateIdOf(ctx, i);
    await api(ctx, 'DELETE', `/templates/${encodeURIComponent(id)}`);
    return [{ json: { id, deleted: true }, pairedItem: { item: i } }];
  }
  const filters = ctx.getNodeParameter('filters', i, {}) as IDataObject;
  const qs: IDataObject = {};
  for (const [k, v] of Object.entries(filters)) if (v !== '' && v !== undefined) qs[k] = v;
  return listPaginated(ctx, i, '/templates', (x) => x, qs);
}

async function mediaUpload(ctx: IExecuteFunctions, i: number): Promise<INodeExecutionData> {
  const prop = ctx.getNodeParameter('binaryPropertyName', i) as string;
  const bin = ctx.helpers.assertBinaryData(i, prop);
  const buffer = await ctx.helpers.getBinaryDataBuffer(i, prop);
  const mp = multipartBody([
    {
      field: 'file',
      filename: bin.fileName ?? `upload.${bin.fileExtension ?? 'bin'}`,
      contentType: bin.mimeType,
      data: buffer,
    },
  ]);
  const raw = await api<unknown>(ctx, 'POST', '/media', {
    body: mp.body,
    json: false,
    headers: { 'Content-Type': mp.contentType, Accept: 'application/json' },
  });
  const parsed = (typeof raw === 'string'
    ? JSON.parse(raw)
    : Buffer.isBuffer(raw)
      ? JSON.parse(raw.toString('utf8'))
      : raw) as IDataObject;
  return { json: parsed, pairedItem: { item: i } };
}
