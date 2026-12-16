import type { IAuthenticateGeneric, ICredentialTestRequest, ICredentialType, INodeProperties } from 'n8n-workflow';

export class TricretaApi implements ICredentialType {
  name = 'tricretaApi';

  displayName = 'Tricreta API';

  icon = { light: 'file:../nodes/Tricreta/tricreta.svg', dark: 'file:../nodes/Tricreta/tricreta.dark.svg' } as const;

  documentationUrl = 'https://github.com/TricretA/n8n-nodes-tricreta#readme';

  properties: INodeProperties[] = [
    {
      displayName: 'Base URL',
      name: 'baseUrl',
      type: 'string',
      default: 'https://api.tricreta.com',
      placeholder: 'https://api.tricreta.com',
      description: 'Leave as is, unless you run your own Tricreta server (no /api/v1)',
      required: true,
    },
    {
      displayName: 'API Token',
      name: 'apiToken',
      type: 'string',
      typeOptions: { password: true },
      default: '',
      description: 'API key from tricreta.com/account, under API keys',
      required: true,
    },
    {
      displayName: 'Webhook Secret',
      name: 'webhookSecret',
      type: 'string',
      typeOptions: { password: true },
      default: '',
      description: 'Optional Standard Webhooks signing secret (whsec_...) for manual webhook verification',
    },
  ];

  authenticate: IAuthenticateGeneric = {
    type: 'generic',
    properties: {
      headers: {
        Authorization: '=Bearer {{$credentials.apiToken}}',
      },
    },
  };

  test: ICredentialTestRequest = {
    request: {
      baseURL: '={{$credentials.baseUrl.replace(/\\/+$/, "")}}',
      url: '/api/v1/me',
      method: 'GET',
    },
  };
}
