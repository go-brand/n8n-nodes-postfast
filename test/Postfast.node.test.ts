import type { IDataObject, IExecuteFunctions, IHttpRequestOptions } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { Postfast } from '../nodes/Postfast/Postfast.node';

const TEAM = '01937a5e-0000-7000-8000-000000000001';
const POST = '01937a5e-0000-7000-8000-0000000000a1';
const CHANNEL = '01937a5e-0000-7000-8000-0000000000c1';

type Handler = (request: IHttpRequestOptions) => unknown;

function context(parameters: IDataObject, handler: Handler, continueOnFail = false) {
	const requests: IHttpRequestOptions[] = [];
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
		},
	};
	return { ctx: fake as unknown as IExecuteFunctions, requests };
}

const api: Handler = (request) => {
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
