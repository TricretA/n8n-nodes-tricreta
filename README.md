<img src="https://tricreta.com/brand/tricreta-horizontal.svg" alt="Tricreta" width="220">

# n8n-nodes-tricreta

n8n community nodes for [Tricreta](https://tricreta.com): make posters, PDFs and videos from your templates, and start workflows when a render finishes.

Design a template once in Tricreta, then fill it from any n8n data: a sheet row, a form, a CRM record or an AI agent. The package has two nodes:

- **Tricreta**: creates a poster, PDF or video from a template, waits for the file and passes it to the next node.
- **Tricreta Trigger**: starts a workflow when a render completes, fails or is cancelled.

## Install

In n8n: **Settings**, **Community Nodes**, **Install**, then enter `n8n-nodes-tricreta`.

## Connect your account

1. Sign in at [tricreta.com/account](https://tricreta.com/account/#keys), open **API keys** and create a key.
2. In n8n, add a **Tricreta API** credential:
   - **API Token**: paste the key. It is sent as a Bearer token.
   - **Base URL**: leave it as `https://api.tricreta.com` unless you run your own Tricreta server.
   - **Webhook Secret**: optional. Only needed when you register the Tricreta Trigger's URL yourself (Manual registration): paste the webhook signing secret, which starts with `whsec_`.
3. Save. n8n tests the credential by reading your account info.

Accounts are invite only for now: join the list at [tricreta.com](https://tricreta.com).

## Operations

| Resource | Operations |
|---|---|
| Render | Create Render and Wait, Get, Get Many, Cancel, Delete |
| Template | Create, Get, Get Many, Update, Delete |
| Media | Upload |
| Account | Get Info |

**Create Render and Wait** fills a template in one of two ways:

- **Simple (Map Fields)**: pick the template from a list and map each of its fields to data from earlier nodes.
- **Advanced (JSON)**: pass fields, PDF pages or video clips as JSON.

Set **Output Mode** to **Preview** while you build. Previews are free and watermarked. Switch to **Final** when the workflow is ready. Turn on **Download** to get the file as binary data (property `data`) for the next node, such as Gmail or Google Drive.

The Tricreta node can also be used as a tool by an n8n AI Agent.

## Tricreta Trigger

- **Registration**: **Automatic** registers the webhook with Tricreta when you activate the workflow and removes it when you deactivate it. **Manual** lets you copy the node's Production URL into your webhook settings, or pass it as `webhook_url` on a single render.
- **Events**: Render Completed, Render Failed, Render Cancelled.
- **Kinds**: only start for posters, PDFs or videos.
- **Verify Signature**: checks the Standard Webhooks signature headers, so only messages from Tricreta start the workflow.

## Example workflows

**Certificates from a Google Sheet**

1. Google Sheets: read the rows (name, course, date, email).
2. Tricreta: Render, Create Render and Wait, kind PDF, your certificate template. Map `name`, `course` and `date` to the sheet columns. Turn on Download.
3. Gmail: send the file in `data` to the email address in the row.

**Offer posters from a price list**

1. Schedule Trigger: every morning.
2. Google Sheets: read today's offers.
3. Tricreta: Create Render and Wait, kind Poster, map the prices and phone number. Turn on Download.
4. Google Drive: save the poster, or send it on with your messaging node.

**Act when a video finishes**

1. Tricreta Trigger: Event Render Completed, Kind Video.
2. Next node: use the output link in the message, for example to save the file or send it to a client.

## Resources

- [Tricreta](https://tricreta.com)
- [n8n community nodes documentation](https://docs.n8n.io/integrations/community-nodes/)
- [Report a problem](https://github.com/TricretA/n8n-nodes-tricreta/issues)

## License

[MIT](./LICENSE)
