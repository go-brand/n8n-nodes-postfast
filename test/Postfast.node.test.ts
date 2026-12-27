import type { IDataObject, IExecuteFunctions, IHttpRequestOptions } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { Postfast } from '../nodes/Postfast/Postfast.node';

const TEAM = '01937a5e-0000-7000-8000-000000000001';
const POST = '01937a5e-0000-7000-8000-0000000000a1';
const CHANNEL = '01937a5e-0000-7000-8000-0000000000c1';

type Handler = (request: IHttpRequestOptions) => unknown;

const PHOTO = Buffer.from('png-bytes');

function context(
	parameters: IDataObject,
	handler: Handler,
	continueOnFail = false,
	storedBinaryId?: string,
) {
	const requests: IHttpRequestOptions[] = [];
	const uploads: IHttpRequestOptions[] = [];
	const reads: string[] = [];
	const node = {
		id: 'node-1',
		name: 'Postfast',
		type: 'postfast',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
	};
	const fake = {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name: string, _item: number, fallback?: unknown) =>
			parameters[name] ?? fallback,
		getCredentials: async () => ({ apiKey: 'pf_test', baseUrl: 'https://api.test/v1/' }),
		getNode: () => node,
		getExecutionId: () => 'exec-7',
		getTimezone: () => 'Europe/Madrid',
		continueOnFail: () => continueOnFail,
		helpers: {
			httpRequestWithAuthentication: async (credential: string, request: IHttpRequestOptions) => {
				expect(credential).toBe('postfastApi');
				requests.push(request);
				return handler(request);
			},
			httpRequest: async (request: IHttpRequestOptions) => {
				uploads.push(request);
				return {};
			},
			assertBinaryData: (_item: number, field: string) => {
				if (field !== 'photo') throw new Error(`No binary data property "${field}"`);
				return {
					mimeType: 'image/png',
					fileName: 'doors.png',
					data: storedBinaryId ? 'filesystem-v2' : PHOTO.toString('base64'),
					id: storedBinaryId,
				};
			},
			getBinaryMetadata: async (id: string) => {
				expect(id).toBe(storedBinaryId);
				return { fileSize: PHOTO.length };
			},
			getBinaryDataBuffer: async (_item: number, field: string) => {
				reads.push(field);
				return PHOTO;
			},
		},
	};
	return { ctx: fake as unknown as IExecuteFunctions, requests, uploads, reads };
}

const ASSET = '01937a5e-0000-7000-8000-0000000000m1';
const VARIANT = '01937a5e-0000-7000-8000-0000000000b1';

const api: Handler = (request) => {
	if (request.url.endsWith('/media/uploads'))
		return {
			data: {
				uploadId: 'up-1',
				mediaAssetId: ASSET,
				uploadUrl: 'https://media.test/put/up-1',
				requiredHeaders: { 'Content-Type': 'image/png' },
			},
		};
	if (request.url.endsWith('/media/uploads/up-1/complete'))
		return { data: { mediaAssetId: ASSET, status: 'active' } };
	if (request.url.includes(`/posts/${POST}/variants`))
		return [
			{
				id: VARIANT,
				content: {
					integrationId: 'bluesky',
					type: 'post',
					items: [{ id: 'i1', text: 'Hi', media: [] }],
				},
			},
		];
	if (request.url.endsWith('/platforms/posts/content/bulk')) return { data: [] };
	if (request.url.endsWith(`/posts/${POST}/queue`))
		return { data: { id: POST, statusId: 'scheduled', scheduledAt: '2027-01-06T09:00:00.000Z' } };
	if (request.url.endsWith(`/posts/${POST}/publish`))
		return { data: { id: POST, statusId: 'processing' } };
	if (request.method === 'DELETE') return { data: { id: POST } };
	if (request.url.endsWith('/posts'))
		return { post: { id: POST, teamId: TEAM, statusId: 'draft' } };
	if (request.url.endsWith(`/posts/${POST}/schedule`)) {
		const body = request.body as { timestamp: string };
		return {
			data: {
				id: POST,
				statusId: 'scheduled',
				deliveries: [{ variantId: 'v1', connectionId: CHANNEL, scheduledAt: body.timestamp }],
			},
		};
	}
	throw new Error(`unexpected ${request.method} ${request.url}`);
};

const schedule = {
	resource: 'post',
	operation: 'schedule',
	workspaceId: TEAM,
	channelIds: [CHANNEL],
	text: 'Doors open at noon',
	scheduledAt: '2027-01-05T12:00:00.000+01:00',
	additionalFields: {},
};

describe('Postfast node', () => {
	it('schedules a post: creates a draft, then schedules it, with safe retry keys', async () => {
		const { ctx, requests } = context(schedule, api);
		const [output] = await new Postfast().execute.call(ctx);

		expect(output?.[0]?.json).toMatchObject({ id: POST, statusId: 'scheduled' });
		expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
			'POST https://api.test/v1/posts',
			`POST https://api.test/v1/posts/${POST}/schedule`,
		]);
		expect(requests[0]?.body).toEqual({
			teamId: TEAM,
			connections: [CHANNEL],
			initialContent: 'Doors open at noon',
			statusId: 'draft',
		});
		expect(requests[1]?.body).toEqual({ teamId: TEAM, timestamp: '2027-01-05T11:00:00.000Z' });
		expect(requests.map((r) => r.headers?.['Idempotency-Key'])).toEqual([
			'n8n-exec-7-node-1-0:draft',
			'n8n-exec-7-node-1-0:schedule',
		]);
	});

	it('reads a picked time without an offset in the workflow timezone', async () => {
		const { ctx, requests } = context({ ...schedule, scheduledAt: '2027-07-01T09:30:00' }, api);
		await new Postfast().execute.call(ctx);
		expect(requests[1]?.body).toEqual({ teamId: TEAM, timestamp: '2027-07-01T07:30:00.000Z' });
	});

	it('uses the idempotency key the workflow gives', async () => {
		const { ctx, requests } = context(
			{ ...schedule, additionalFields: { idempotencyKey: 'rss-42' } },
			api,
		);
		await new Postfast().execute.call(ctx);
		expect(requests.map((r) => r.headers?.['Idempotency-Key'])).toEqual([
			'rss-42:draft',
			'rss-42:schedule',
		]);
	});

	it('refuses an unreadable time before calling Postfast', async () => {
		const { ctx, requests } = context({ ...schedule, scheduledAt: 'Tue 12:00' }, api);
		await expect(new Postfast().execute.call(ctx)).rejects.toThrow(/not a valid time/);
		expect(requests).toEqual([]);
	});

	it('shows the API problem detail and keeps going when the workflow continues on fail', async () => {
		const failing: Handler = () => {
			throw Object.assign(new Error('Request failed with status code 403'), {
				response: {
					status: 403,
					body: { title: 'Forbidden', detail: 'This key cannot write to this workspace.' },
				},
			});
		};
		const strict = context({ ...schedule, operation: 'createDraft' }, failing);
		const error = await new Postfast().execute.call(strict.ctx).catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(NodeApiError);
		expect((error as Error).message).toBe('This key cannot write to this workspace.');

		const lenient = context({ ...schedule, operation: 'createDraft' }, failing, true);
		const [output] = await new Postfast().execute.call(lenient.ctx);
		expect(output?.[0]?.json).toEqual({ error: 'This key cannot write to this workspace.' });
	});

	it('uploads binary media and attaches it to every channel before scheduling', async () => {
		const { ctx, requests, uploads } = context({ ...schedule, binaryFields: 'photo' }, api);
		await new Postfast().execute.call(ctx);

		expect(requests.map((r) => `${r.method} ${r.url.replace('https://api.test/v1', '')}`)).toEqual([
			'POST /media/uploads',
			'POST /media/uploads/up-1/complete',
			'POST /posts',
			`GET /posts/${POST}/variants?teamId=${TEAM}`,
			'POST /platforms/posts/content/bulk',
			`POST /posts/${POST}/schedule`,
		]);
		expect(requests[0]?.body).toEqual({
			teamId: TEAM,
			filename: 'doors.png',
			mimeType: 'image/png',
			sizeBytes: 9,
		});
		expect(uploads[0]).toMatchObject({
			method: 'PUT',
			url: 'https://media.test/put/up-1',
			headers: { 'Content-Type': 'image/png' },
		});
		const bulk = requests[4]?.body as {
			variants: Array<{ postVariantId: string; content: IDataObject }>;
		};
		expect(bulk.variants[0]?.postVariantId).toBe(VARIANT);
		expect(bulk.variants[0]?.content).toMatchObject({
			items: [{ id: 'i1', text: 'Hi', media: [{ mediaAssetId: ASSET, type: 'image' }] }],
		});
	});

	it.each([undefined, 'filesystem-v2:photo-1'])(
		'does not load a file that Postfast refuses for its size (stored as %s)',
		async (storedBinaryId) => {
			const tooLarge: Handler = () => {
				throw Object.assign(new Error('Request failed with status code 400'), {
					response: { status: 400, body: { detail: 'Images can be at most 70 MB.' } },
				});
			};
			const { ctx, requests, reads } = context(
				{ ...schedule, binaryFields: 'photo' },
				tooLarge,
				false,
				storedBinaryId,
			);
			await expect(new Postfast().execute.call(ctx)).rejects.toThrow(/at most 70 MB/);
			expect(requests[0]?.body).toMatchObject({ sizeBytes: PHOTO.length });
			expect(reads).toEqual([]);
		},
	);

	it('names a missing binary field instead of posting without media', async () => {
		const { ctx, requests } = context({ ...schedule, binaryFields: 'image' }, api);
		await expect(new Postfast().execute.call(ctx)).rejects.toThrow(/image/);
		expect(requests).toEqual([]);
	});

	it.each([
		['addToQueue', 'queue'],
		['publishNow', 'publish'],
	])('%s creates the post, then calls %s once', async (operation, step) => {
		const { ctx, requests } = context({ ...schedule, operation }, api);
		await new Postfast().execute.call(ctx);
		expect(requests.map((r) => r.url.replace('https://api.test/v1', ''))).toEqual([
			'/posts',
			`/posts/${POST}/${step}`,
		]);
		expect(requests[1]?.body).toEqual({ teamId: TEAM });
		expect(requests[1]?.headers?.['Idempotency-Key']).toBe(`n8n-exec-7-node-1-0:${step}`);
	});

	it('pages through posts until the limit, passing filters in UTC', async () => {
		const pages = [
			{ data: [{ id: 'p1' }, { id: 'p2' }], meta: { nextCursor: 'c2' } },
			{ data: [{ id: 'p3' }, { id: 'p4' }], meta: { nextCursor: 'c3' } },
		];
		const { ctx, requests } = context(
			{
				resource: 'post',
				operation: 'getAll',
				workspaceId: TEAM,
				returnAll: false,
				limit: 3,
				filters: { statusId: ['scheduled'], from: '2027-01-01T00:00:00' },
			},
			() => pages.shift(),
		);
		const [output] = await new Postfast().execute.call(ctx);
		expect(output?.map((item) => item.json.id)).toEqual(['p1', 'p2', 'p3']);
		const first = new URL(requests[0]?.url ?? '');
		expect(first.searchParams.get('statusId[]')).toBe('scheduled');
		expect(first.searchParams.get('dateRange[from]')).toBe('2026-12-31T23:00:00.000Z');
		expect(first.searchParams.get('limit')).toBe('3');
		expect(new URL(requests[1]?.url ?? '').searchParams.get('cursor')).toBe('c2');
		expect(new URL(requests[1]?.url ?? '').searchParams.get('limit')).toBe('1');
	});

	it('deletes a post in the workspace', async () => {
		const { ctx, requests } = context(
			{ resource: 'post', operation: 'delete', workspaceId: TEAM, postId: POST },
			api,
		);
		const [output] = await new Postfast().execute.call(ctx);
		expect(output?.[0]?.json).toEqual({ id: POST, deleted: true });
		expect(requests[0]).toMatchObject({ method: 'DELETE', body: { teamId: TEAM } });
	});

	it('lists channels as one item each', async () => {
		const { ctx } = context(
			{ resource: 'channel', operation: 'getAll', workspaceId: TEAM },
			() => ({
				data: [
					{ id: CHANNEL, integrationId: 'x', status: 'active' },
					{ id: 'c2', integrationId: 'bluesky', status: 'active' },
				],
			}),
		);
		const [output] = await new Postfast().execute.call(ctx);
		expect(output?.map((item) => item.json.integrationId)).toEqual(['x', 'bluesky']);
	});
});
