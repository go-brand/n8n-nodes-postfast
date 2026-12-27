import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeProperties,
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
	status: string;
}

interface Draft {
	id: string;
	teamId: string;
	statusId: string;
}

interface Variant {
	id: string;
	content: {
		items?: Array<{ media?: IDataObject[] } & IDataObject>;
	} & IDataObject;
}

interface UploadTicket {
	uploadId: string;
	mediaAssetId: string;
	uploadUrl: string;
	requiredHeaders: Record<string, string>;
}

const CREATE_OPERATIONS = ['createDraft', 'schedule', 'addToQueue', 'publishNow'];
const PAGE_SIZE = 100;

const showFor = (...operation: string[]) => ({
	show: { resource: ['post'], operation },
});

const createFields: INodeProperties[] = [
	{
		displayName: 'Channel Names or IDs',
		name: 'channelIds',
		type: 'multiOptions',
		typeOptions: {
			loadOptionsMethod: 'getChannels',
			loadOptionsDependsOn: ['workspaceId'],
		},
		required: true,
		displayOptions: showFor(...CREATE_OPERATIONS),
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
		displayOptions: showFor(...CREATE_OPERATIONS),
		default: '',
		description: 'The post text. Postfast adapts it to each channel.',
	},
	{
		displayName: 'Publish At',
		name: 'scheduledAt',
		type: 'dateTime',
		required: true,
		displayOptions: showFor('schedule'),
		default: '',
		description:
			'When the post goes out on every chosen channel. A time without an offset uses the workflow timezone.',
	},
	{
		displayName: 'Media Binary Fields',
		name: 'binaryFields',
		type: 'string',
		displayOptions: showFor(...CREATE_OPERATIONS),
		default: '',
		placeholder: 'data',
		description:
			'Input binary fields to attach as images, videos or PDFs, separated by commas. Instagram, TikTok, YouTube and Pinterest need media.',
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		displayOptions: showFor(...CREATE_OPERATIONS),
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
];

const listFields: INodeProperties[] = [
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		displayOptions: showFor('getAll'),
		default: false,
		description: 'Whether to return all results or only up to a given limit',
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		typeOptions: { minValue: 1 },
		displayOptions: {
			show: { resource: ['post'], operation: ['getAll'], returnAll: [false] },
		},
		default: 50,
		description: 'Max number of results to return',
	},
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		displayOptions: showFor('getAll'),
		default: {},
		options: [
			{
				displayName: 'From',
				name: 'from',
				type: 'dateTime',
				default: '',
				description: 'Only posts dated at or after this time',
			},
			{
				displayName: 'Status',
				name: 'statusId',
				type: 'multiOptions',
				options: [
					{ name: 'Draft', value: 'draft' },
					{ name: 'Failed', value: 'failed' },
					{ name: 'Idea', value: 'idea' },
					{ name: 'Partially Failed', value: 'partial_failed' },
					{ name: 'Processing', value: 'processing' },
					{ name: 'Published', value: 'published' },
					{ name: 'Ready', value: 'ready' },
					{ name: 'Scheduled', value: 'scheduled' },
				],
				default: [],
			},
			{
				displayName: 'To',
				name: 'to',
				type: 'dateTime',
				default: '',
				description: 'Only posts dated before this time',
			},
		],
	},
	{
		displayName: 'Post ID',
		name: 'postId',
		type: 'string',
		required: true,
		displayOptions: showFor('delete'),
		default: '',
		description: 'The ID of the post to delete, as returned by another Postfast operation',
	},
];

export class Postfast implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Postfast',
		name: 'postfast',
		icon: { light: 'file:postfast.svg', dark: 'file:postfast.dark.svg' },
		group: ['output'],
		version: [1],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Draft, schedule and publish social posts with Postfast',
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
						name: 'Add to Queue',
						value: 'addToQueue',
						description: 'Create a post and give each channel its next open posting time',
						action: 'Add a post to the queue',
					},
					{
						name: 'Create Draft',
						value: 'createDraft',
						description: 'Create a draft for your team to review in Postfast',
						action: 'Create a draft post',
					},
					{
						name: 'Delete',
						value: 'delete',
						description: 'Delete a post',
						action: 'Delete a post',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						description: 'List posts in a workspace',
						action: 'Get many posts',
					},
					{
						name: 'Publish Now',
						value: 'publishNow',
						description: 'Create a post and publish it right away',
						action: 'Publish a post now',
					},
					{
						name: 'Schedule',
						value: 'schedule',
						description: 'Create a post and schedule it for a set time',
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
			{
				displayName: 'Workspace Name or ID',
				name: 'workspaceId',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getWorkspaces' },
				required: true,
				default: '',
				description:
					'The Postfast workspace to work in. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			...createFields,
			...listFields,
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
				const channels = await listChannels(this, workspaceId);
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
				const results = await run(this, itemIndex);
				returnData.push(...results.map((json) => ({ json, pairedItem: { item: itemIndex } })));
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

async function run(context: IExecuteFunctions, itemIndex: number): Promise<IDataObject[]> {
	const resource = context.getNodeParameter('resource', itemIndex) as string;
	const operation = context.getNodeParameter('operation', itemIndex) as string;
	const workspaceId = context.getNodeParameter('workspaceId', itemIndex) as string;

	if (resource === 'channel') {
		return (await listChannels(context, workspaceId, itemIndex)) as unknown as IDataObject[];
	}
	if (operation === 'getAll') return listPosts(context, workspaceId, itemIndex);
	if (operation === 'delete') return [await deletePost(context, workspaceId, itemIndex)];

	const timestamp = operation === 'schedule' ? scheduledInstant(context, itemIndex) : undefined;
	const key = idempotencyKey(context, itemIndex);
	const draft = await createDraft(context, workspaceId, itemIndex, key);
	if (operation === 'createDraft') return [draft as unknown as IDataObject];

	const step = (
		{
			schedule: 'schedule',
			addToQueue: 'queue',
			publishNow: 'publish',
		} as Record<string, string>
	)[operation];
	if (!step) {
		throw new NodeOperationError(context.getNode(), `Unknown operation "${operation}"`, {
			itemIndex,
		});
	}
	const { data } = await postfastRequest<{ data: IDataObject }>(context, {
		method: 'POST',
		path: `/posts/${encodeURIComponent(draft.id)}/${step}`,
		body: { teamId: workspaceId, ...(timestamp ? { timestamp } : {}) },
		idempotencyKey: `${key}:${step}`,
		itemIndex,
	});
	return [data];
}

async function listChannels(
	context: IExecuteFunctions | ILoadOptionsFunctions,
	workspaceId: string,
	itemIndex?: number,
) {
	const { data } = await postfastRequest<{ data: Channel[] }>(context, {
		method: 'GET',
		path: `/platforms/teams/${encodeURIComponent(workspaceId)}/connections`,
		itemIndex,
	});
	return data;
}

async function listPosts(context: IExecuteFunctions, workspaceId: string, itemIndex: number) {
	const returnAll = context.getNodeParameter('returnAll', itemIndex, false) as boolean;
	const limit = returnAll ? Infinity : (context.getNodeParameter('limit', itemIndex, 50) as number);
	const filters = context.getNodeParameter('filters', itemIndex, {}) as {
		statusId?: string[];
		from?: string;
		to?: string;
	};
	const timezone = context.getTimezone();
	const posts: IDataObject[] = [];
	let cursor: string | undefined;

	do {
		const query = new URLSearchParams({
			teamId: workspaceId,
			limit: String(Math.min(PAGE_SIZE, limit - posts.length)),
		});
		for (const status of filters.statusId ?? []) query.append('statusId[]', status);
		for (const bound of ['from', 'to'] as const) {
			const value = filters[bound];
			const instant = value ? toUtcInstant(value, timezone) : undefined;
			if (instant) query.set(`dateRange[${bound}]`, instant);
		}
		if (cursor) query.set('cursor', cursor);

		const page = await postfastRequest<{
			data: IDataObject[];
			meta?: { nextCursor?: string | null };
		}>(context, {
			method: 'GET',
			path: `/posts?${query.toString()}`,
			itemIndex,
		});
		posts.push(...page.data);
		cursor = page.meta?.nextCursor ?? undefined;
	} while (cursor && posts.length < limit);

	return posts.slice(0, limit);
}

async function deletePost(context: IExecuteFunctions, workspaceId: string, itemIndex: number) {
	const postId = context.getNodeParameter('postId', itemIndex) as string;
	const { data } = await postfastRequest<{ data: IDataObject }>(context, {
		method: 'DELETE',
		path: `/posts/${encodeURIComponent(postId)}`,
		body: { teamId: workspaceId },
		idempotencyKey: `${idempotencyKey(context, itemIndex)}:delete`,
		itemIndex,
	});
	return { ...data, deleted: true };
}

function idempotencyKey(context: IExecuteFunctions, itemIndex: number) {
	const { idempotencyKey: given } = context.getNodeParameter('additionalFields', itemIndex, {}) as {
		idempotencyKey?: string;
	};
	return given || `n8n-${context.getExecutionId()}-${context.getNode().id}-${itemIndex}`;
}

function scheduledInstant(context: IExecuteFunctions, itemIndex: number) {
	const scheduledAt = context.getNodeParameter('scheduledAt', itemIndex) as string;
	const timestamp = toUtcInstant(scheduledAt, context.getTimezone());
	if (!timestamp) {
		throw new NodeOperationError(context.getNode(), `"${scheduledAt}" is not a valid time`, {
			itemIndex,
			description:
				'Pick a date and time, or pass an ISO 8601 value such as 2027-01-05T12:00:00Z. A time without an offset uses the workflow timezone.',
		});
	}
	return timestamp;
}

function toUtcInstant(value: string, timezone: string) {
	if (!value) return undefined;
	try {
		return tryToParseDateTime(value, timezone).toUTC().toISO() ?? undefined;
	} catch {
		return undefined;
	}
}

async function createDraft(
	context: IExecuteFunctions,
	workspaceId: string,
	itemIndex: number,
	key: string,
) {
	const channelIds = context.getNodeParameter('channelIds', itemIndex) as string[];
	const text = context.getNodeParameter('text', itemIndex) as string;
	const { title } = context.getNodeParameter('additionalFields', itemIndex, {}) as {
		title?: string;
	};
	if (channelIds.length === 0) {
		throw new NodeOperationError(context.getNode(), 'Choose at least one channel', {
			itemIndex,
			description: 'Pick channels in "Channel Names or IDs", or connect one in Postfast first.',
		});
	}
	const media = await uploadMedia(context, workspaceId, itemIndex, key);
	const { post } = await postfastRequest<{ post: Draft }>(context, {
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
	if (media.length > 0) await attachMedia(context, workspaceId, post.id, media, key, itemIndex);
	return post;
}

function mediaType(mimeType: string) {
	if (mimeType === 'image/gif') return 'gif';
	if (mimeType.startsWith('image/')) return 'image';
	if (mimeType.startsWith('video/')) return 'video';
	if (mimeType === 'application/pdf') return 'document';
	return undefined;
}

async function uploadMedia(
	context: IExecuteFunctions,
	workspaceId: string,
	itemIndex: number,
	key: string,
) {
	const fields = (context.getNodeParameter('binaryFields', itemIndex, '') as string)
		.split(',')
		.map((field) => field.trim())
		.filter(Boolean);
	const media: IDataObject[] = [];

	for (const [index, field] of fields.entries()) {
		const binary = context.helpers.assertBinaryData(itemIndex, field);
		const mimeType = binary.mimeType || 'application/octet-stream';
		const type = mediaType(mimeType);
		if (!type) {
			throw new NodeOperationError(
				context.getNode(),
				`"${field}" is ${mimeType}, which Postfast cannot attach`,
				{ itemIndex, description: 'Attach images, GIFs, videos or PDFs.' },
			);
		}
		const sizeBytes = binary.id
			? (await context.helpers.getBinaryMetadata(binary.id)).fileSize
			: Buffer.byteLength(binary.data, 'base64');
		const fileName = binary.fileName || `${field}.${binary.fileExtension ?? 'bin'}`;
		const { data: ticket } = await postfastRequest<{ data: UploadTicket }>(context, {
			method: 'POST',
			path: '/media/uploads',
			body: {
				teamId: workspaceId,
				filename: fileName,
				mimeType,
				sizeBytes,
			},
			idempotencyKey: `${key}:upload-${index}`,
			itemIndex,
		});
		await context.helpers.httpRequest({
			method: 'PUT',
			url: ticket.uploadUrl,
			headers: ticket.requiredHeaders,
			body: await context.helpers.getBinaryDataBuffer(itemIndex, field),
		});
		await postfastRequest(context, {
			method: 'POST',
			path: `/media/uploads/${encodeURIComponent(ticket.uploadId)}/complete`,
			body: { teamId: workspaceId },
			idempotencyKey: `${key}:complete-${index}`,
			itemIndex,
		});
		media.push({
			id: ticket.mediaAssetId,
			mediaAssetId: ticket.mediaAssetId,
			type,
			fileName,
		});
	}
	return media;
}

async function attachMedia(
	context: IExecuteFunctions,
	workspaceId: string,
	postId: string,
	media: IDataObject[],
	key: string,
	itemIndex: number,
) {
	const variants = await postfastRequest<Variant[]>(context, {
		method: 'GET',
		path: `/posts/${encodeURIComponent(postId)}/variants?teamId=${encodeURIComponent(workspaceId)}`,
		itemIndex,
	});
	await postfastRequest(context, {
		method: 'POST',
		path: '/platforms/posts/content/bulk',
		body: {
			teamId: workspaceId,
			variants: variants.map((variant) => {
				const [first, ...rest] = variant.content.items ?? [];
				return {
					postId,
					postVariantId: variant.id,
					content: {
						...variant.content,
						items: [{ ...first, media: [...(first?.media ?? []), ...media] }, ...rest],
					},
				};
			}),
		},
		idempotencyKey: `${key}:media`,
		itemIndex,
	});
}
