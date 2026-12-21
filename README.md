# Postfast for n8n

Draft and schedule social posts from any n8n workflow with [Postfast](https://post.fast): X, LinkedIn, Instagram, TikTok, Threads, Bluesky, Facebook, YouTube, Pinterest and more. Turn a new RSS item, a form answer or a spreadsheet row into a post that goes out on time.

## Install

In n8n, open **Settings → Community nodes → Install** and enter `@postfast/n8n-nodes-postfast`. See n8n's [community nodes guide](https://docs.n8n.io/integrations/community-nodes/installation/) for self-hosted setups.

## Credentials

1. In Postfast, open **Settings → API keys** and create a key. Limit it to one workspace if you like.
2. In n8n, add a **Postfast API** credential and paste the key. Leave **Base URL** as `https://api.post.fast/v1`.

n8n checks the key when you save the credential.

## Operations

| Resource | Operation        | What it does                                                                          |
| -------- | ---------------- | ------------------------------------------------------------------------------------- |
| Post     | **Schedule**     | Creates a post on the chosen channels and schedules it for **Publish At**.            |
| Post     | **Create Draft** | Creates a draft in the Postfast calendar for your team to edit, approve and schedule. |
| Channel  | **Get Many**     | Lists the workspace's connected channels, one item each.                              |

Pick the workspace and channels from the lists, or pass IDs with an expression. A **Publish At** time without an offset uses the workflow's timezone.

The node also works as a tool for n8n's AI Agent.

## Safe retries

Every write sends an idempotency key, so a retried execution never posts twice. By default the key comes from the execution and item. Set **Additional Fields → Idempotency Key** to something stable, such as an RSS item's link, to also skip duplicates across executions for 24 hours.

## Example: RSS to scheduled post

1. **RSS Feed Trigger** on your blog's feed.
2. **Postfast → Post → Schedule**:
   - Channels: your X and LinkedIn channels
   - Text: `{{ $json.title }} {{ $json.link }}`
   - Publish At: `{{ $now.plus({ hours: 1 }).toISO() }}`
   - Idempotency Key: `{{ $json.link }}`

## Resources

- [Postfast API reference](https://api.post.fast/docs)
- [n8n community nodes](https://docs.n8n.io/integrations/#community-nodes)

## License

[MIT](LICENSE.md)
