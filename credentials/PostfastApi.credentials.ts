import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class PostfastApi implements ICredentialType {
	name = 'postfastApi';

	displayName = 'Postfast API';

	icon = {
		light: 'file:postfast.svg',
		dark: 'file:postfast.dark.svg',
	} as const;

	documentationUrl =
		'https://github.com/go-brand/n8n-nodes-postfast?tab=readme-ov-file#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			description: 'Create one in Postfast under Settings → API keys',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			required: true,
			default: 'https://api.post.fast/v1',
			description: 'Leave as is unless Postfast support gives you another address',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl}}',
			url: '/teams',
		},
	};
}
