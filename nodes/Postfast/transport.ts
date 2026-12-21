import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	ILoadOptionsFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

type Context = IExecuteFunctions | ILoadOptionsFunctions;

interface PostfastRequest {
	method: IHttpRequestMethods;
	path: string;
	body?: IDataObject;
	idempotencyKey?: string;
	itemIndex?: number;
}

const problemMessage = (error: JsonObject) => {
	const response = (error.response ?? (error.cause as JsonObject | undefined)?.response) as
		| JsonObject
		| undefined;
	const body = (response?.body ?? response?.data) as JsonObject | string | undefined;
	const problem = typeof body === 'string' ? safeParse(body) : body;
	const detail = problem?.detail ?? problem?.message ?? problem?.title;
	return typeof detail === 'string' ? detail : undefined;
};

const safeParse = (text: string) => {
	try {
		return JSON.parse(text) as JsonObject;
	} catch {
		return undefined;
	}
};

export async function postfastRequest<T>(context: Context, request: PostfastRequest) {
	const credentials = await context.getCredentials<{ baseUrl: string }>('postfastApi');
	try {
		return (await context.helpers.httpRequestWithAuthentication.call(context, 'postfastApi', {
			method: request.method,
			url: `${credentials.baseUrl.replace(/\/+$/, '')}${request.path}`,
			json: true,
			...(request.body ? { body: request.body } : {}),
			...(request.idempotencyKey ? { headers: { 'Idempotency-Key': request.idempotencyKey } } : {}),
		})) as T;
	} catch (error) {
		const message = problemMessage(error as JsonObject);
		throw new NodeApiError(context.getNode(), error as JsonObject, {
			...(message ? { message } : {}),
			...(request.itemIndex === undefined ? {} : { itemIndex: request.itemIndex }),
		});
	}
}
