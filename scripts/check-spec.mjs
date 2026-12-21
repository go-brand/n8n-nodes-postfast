const SPEC_URL = process.env.POSTFAST_SPEC_URL ?? 'https://api.post.fast/spec.json';

const USED = [
	{ method: 'get', path: '/teams' },
	{ method: 'get', path: '/platforms/teams/{teamId}/connections' },
	{
		method: 'post',
		path: '/posts',
		body: ['teamId', 'connections', 'initialContent', 'statusId', 'title'],
	},
	{ method: 'post', path: '/posts/{id}/schedule', body: ['teamId', 'timestamp'] },
	{ method: 'post', path: '/posts/{id}/queue', body: ['teamId'] },
	{ method: 'post', path: '/posts/{id}/publish', body: ['teamId'] },
	{ method: 'get', path: '/posts' },
	{ method: 'delete', path: '/posts/{id}', body: ['teamId'] },
	{ method: 'post', path: '/media/uploads', body: ['teamId', 'filename', 'mimeType', 'sizeBytes'] },
	{ method: 'post', path: '/media/uploads/{uploadId}/complete', body: ['teamId'] },
	{ method: 'get', path: '/posts/{postId}/variants' },
	{ method: 'post', path: '/platforms/posts/content/bulk', body: ['teamId', 'variants'] },
];

const response = await fetch(SPEC_URL);
if (!response.ok) {
	console.error(
		`check-spec: ${SPEC_URL} answered ${response.status}. Fix: retry, or set POSTFAST_SPEC_URL.`,
	);
	process.exit(1);
}
const spec = await response.json();

const problems = USED.flatMap(({ method, path, body = [] }) => {
	const operation = spec.paths?.[path]?.[method];
	if (!operation) return [`${method.toUpperCase()} ${path} is gone from the Postfast API`];
	const properties = operation.requestBody?.content?.['application/json']?.schema?.properties ?? {};
	return body
		.filter((field) => !(field in properties))
		.map((field) => `${method.toUpperCase()} ${path} no longer takes "${field}"`);
});

if (problems.length > 0) {
	console.error(
		`check-spec: the node calls parts of the Postfast API that changed:\n- ${problems.join('\n- ')}\nFix: update nodes/Postfast to the current spec at ${SPEC_URL}.`,
	);
	process.exit(1);
}
console.log(`check-spec: every request the node sends matches ${SPEC_URL}`);
