import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import {
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
	tryToParseDateTime,
} from 'n8n-workflow';

import { postfastRequest } from './transport';

interface Workspace {
	id: string;
	name: string;
}

interface Channel {
	id: string;
	integrationId: string;
	displayName: string;
	username?: string | null;
	status: string;
}

interface Draft {
	id: string;
	teamId: string;
	statusId: string;
}

const workspaceField = {
	displayName: 'Workspace Name or ID',
	name: 'workspaceId',
	type: 'options',
	typeOptions: { loadOptionsMethod: 'getWorkspaces' },
	required: true,
	default: '',
	description:
		'The Postfast workspace to work in. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
} as const;

const draftOperations = {
	resource: ['post'],
	operation: ['createDraft', 'schedule'],
};

export class Postfast implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Postfast',
		name: 'postfast',
		icon: { light: 'file:postfast.svg', dark: 'file:postfast.dark.svg' },
		group: ['output'],
		version: [1],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Draft and schedule social posts with Postfast',
		defaults: { name: 'Postfast' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [{ name: 'postfastApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Channel', value: 'channel' },
					{ name: 'Post', value: 'post' },
				],
				default: 'post',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['post'] } },
				options: [
					{
						name: 'Create Draft',
						value: 'createDraft',
						description: 'Create a draft for your team to review in Postfast',
						action: 'Create a draft post',
					},
					{
						name: 'Schedule',
						value: 'schedule',
						description: 'Create a post and schedule it on the chosen channels',
						action: 'Schedule a post',
					},
				],
				default: 'schedule',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['channel'] } },
				options: [
					{
						name: 'Get Many',
						value: 'getAll',
						description: 'List the connected channels of a workspace',
						action: 'Get many channels',
					},
				],
				default: 'getAll',
			},
			workspaceField,
			{
				displayName: 'Channel Names or IDs',
				name: 'channelIds',
				type: 'multiOptions',
				typeOptions: {
					loadOptionsMethod: 'getChannels',
					loadOptionsDependsOn: ['workspaceId'],
				},
				required: true,
				displayOptions: { show: draftOperations },
				default: [],
				description:
					'Where the post goes. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName: 'Text',
				name: 'text',
				type: 'string',
				typeOptions: { rows: 4 },
				required: true,
				displayOptions: { show: draftOperations },
				default: '',
				description: 'The post text. Postfast adapts it to each channel.',
			},
			{
				displayName: 'Publish At',
				name: 'scheduledAt',
				type: 'dateTime',
				required: true,
				displayOptions: {
					show: { resource: ['post'], operation: ['schedule'] },
				},
				default: '',
				description: 'When the post goes out on every chosen channel',
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				displayOptions: { show: draftOperations },
				default: {},
				options: [
					{
						displayName: 'Idempotency Key',
						name: 'idempotencyKey',
						type: 'string',
						default: '',
						description:
							'A unique value for this post, such as an RSS item link. Postfast ignores a repeat with the same key for 24 hours, so a retried run never posts twice. Defaults to the execution and item.',
					},
					{
						displayName: 'Title',
						name: 'title',
						type: 'string',
						default: '',
						description: 'An internal title shown in the Postfast calendar',
					},
				],
			},
		],
	};

	methods = {
		loadOptions: {
			async getWorkspaces(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const { data } = await postfastRequest<{ data: Workspace[] }>(this, {
					method: 'GET',
					path: '/teams',
				});
				return data.map((workspace) => ({
					name: workspace.name,
					value: workspace.id,
				}));
			},
			async getChannels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const workspaceId = this.getCurrentNodeParameter('workspaceId') as string | undefined;
				if (!workspaceId) return [];
				const channels = await listChannels.call(this, workspaceId);
				return channels
					.filter((channel) => channel.status === 'active')
					.map((channel) => ({
						name: `${channel.displayName} (${channel.integrationId})`,
						value: channel.id,
					}));
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				const resource = this.getNodeParameter('resource', itemIndex) as string;
				const operation = this.getNodeParameter('operation', itemIndex) as string;
				const workspaceId = this.getNodeParameter('workspaceId', itemIndex) as string;

				if (resource === 'channel' && operation === 'getAll') {
					const channels = await listChannels.call(this, workspaceId, itemIndex);
					returnData.push(
						...channels.map((channel) => ({
							json: channel as unknown as IDataObject,
							pairedItem: { item: itemIndex },
						})),
					);
					continue;
				}

				const result =
					operation === 'schedule'
						? await schedule.call(this, workspaceId, itemIndex)
						: await createDraft.call(this, workspaceId, itemIndex, idempotencyKey(this, itemIndex));
				returnData.push({
					json: result as unknown as IDataObject,
					pairedItem: { item: itemIndex },
				});
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: (error as Error).message },
						pairedItem: { item: itemIndex },
					});
					continue;
				}
				if (error instanceof NodeApiError) {
					throw new NodeApiError(this.getNode(), error as unknown as JsonObject, { itemIndex });
				}
				throw new NodeOperationError(this.getNode(), error as Error, {
					itemIndex,
				});
			}
		}

		return [returnData];
	}
}

async function listChannels(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	workspaceId: string,
	itemIndex?: number,
) {
	const { data } = await postfastRequest<{ data: Channel[] }>(this, {
		method: 'GET',
		path: `/platforms/teams/${encodeURIComponent(workspaceId)}/connections`,
		itemIndex,
	});
	return data;
}

function idempotencyKey(context: IExecuteFunctions, itemIndex: number) {
	const { idempotencyKey: given } = context.getNodeParameter('additionalFields', itemIndex, {}) as {
		idempotencyKey?: string;
	};
	return given || `n8n-${context.getExecutionId()}-${context.getNode().id}-${itemIndex}`;
}

async function createDraft(
	this: IExecuteFunctions,
	workspaceId: string,
	itemIndex: number,
	key: string,
) {
	const channelIds = this.getNodeParameter('channelIds', itemIndex) as string[];
	const text = this.getNodeParameter('text', itemIndex) as string;
	const { title } = this.getNodeParameter('additionalFields', itemIndex, {}) as {
		title?: string;
	};
	if (channelIds.length === 0) {
		throw new NodeOperationError(this.getNode(), 'Choose at least one channel', {
			itemIndex,
			description: 'Pick channels in "Channel Names or IDs", or connect one in Postfast first.',
		});
	}
	const { post } = await postfastRequest<{ post: Draft }>(this, {
		method: 'POST',
		path: '/posts',
		body: {
			teamId: workspaceId,
			connections: channelIds,
			initialContent: text,
			statusId: 'draft',
			...(title ? { title } : {}),
		},
		idempotencyKey: `${key}:draft`,
		itemIndex,
	});
	return post;
}

async function schedule(this: IExecuteFunctions, workspaceId: string, itemIndex: number) {
	const scheduledAt = this.getNodeParameter('scheduledAt', itemIndex) as string;
	const timestamp = toUtcInstant(scheduledAt, this.getTimezone());
	if (!timestamp) {
		throw new NodeOperationError(this.getNode(), `"${scheduledAt}" is not a valid time`, {
			itemIndex,
			description:
				'Pick a date and time, or pass an ISO 8601 value such as 2027-01-05T12:00:00Z. A time without an offset uses the workflow timezone.',
		});
	}
	const key = idempotencyKey(this, itemIndex);
	const draft = await createDraft.call(this, workspaceId, itemIndex, key);
	const { data } = await postfastRequest<{
		data: { id: string; statusId: string; deliveries: IDataObject[] };
	}>(this, {
		method: 'POST',
		path: `/posts/${encodeURIComponent(draft.id)}/schedule`,
		body: { teamId: workspaceId, timestamp },
		idempotencyKey: `${key}:schedule`,
		itemIndex,
	});
	return data;
}

function toUtcInstant(value: string, timezone: string) {
	if (!value) return undefined;
	try {
		return tryToParseDateTime(value, timezone).toUTC().toISO() ?? undefined;
	} catch {
		return undefined;
	}
}
