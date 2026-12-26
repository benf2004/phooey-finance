# Connect an AI assistant

MCP (Model Context Protocol) lets a compatible AI assistant read records and, if you allow it, make changes in Phooey.

## Choose your app

| App | Hosted server | Authentication |
| --- | --- | --- |
| [Budget](budget/mcp.md) | `https://budget.phooey.foo/mcp` | OAuth or private token |
| [Finance](finance/mcp.md) | `https://finance.phooey.foo/mcp` | OAuth or private token |
| [Invoicer](invoicer/mcp.md) | `https://invoicer.phooey.foo/mcp` | Business API key (Bearer) |

## Connect from an MCP client

1. Open your assistant’s MCP settings and add a remote server using Streamable HTTP.
2. Copy the server address from your Phooey app.
3. For Budget or Finance, choose OAuth if available. If you are prompted to sign in to the hosted service, use your shared Phooey account at `account.phooey.foo`. Return to the app’s consent screen and review permissions before allowing access.
4. For a client that supports private Bearer credentials, use the token or key instructions in the guide for your app.
5. Test with a read-only request first. Ask the assistant to list accounts or invoices without changing anything.

Do not paste a token or key into a conversation. Enter it only in the client’s credential configuration. Avoid committing secrets to source control or putting them in a URL.

## Connect from ChatGPT

Budget and Finance support OAuth discovery. On ChatGPT web, eligible Business, Enterprise and Edu users can create custom MCP connections subject to workspace permissions.

1. Open [ChatGPT Plugins](https://chatgpt.com/plugins), then select the plus button and **Add custom MCP server**.
2. Name the connection, such as Phooey Budget, and enter its HTTPS MCP URL under Connection.
3. Choose OAuth. If registration is offered, select dynamic registration.
4. Review the risk warning, acknowledge it, and choose **Create as a plugin**. Review the discovered tools.
5. Install the plugin and authorize your Phooey account when prompted. Hosted account sign-in is at `account.phooey.foo`; the MCP server addresses above remain unchanged. Verify the intended household or workspace and grant only the permissions you need.
6. Open a new conversation and select the plugin with an @ mention.

In the legacy web interface, eligible users can instead open Settings → Apps → Create, configure the endpoint and authentication, scan tools and create the connection. Budget and Finance do not advertise refresh-token support; you may need to authorize again when access expires.

Custom connections depend on client capabilities and your plan or workspace settings. They are not the same as a public, reviewed listing in the Plugins Directory. Invoicer currently uses Bearer API keys, not OAuth; use a compatible MCP client instead of ChatGPT’s OAuth custom connection flow.

For current ChatGPT setup options, see [OpenAI’s custom MCP server instructions](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) and [Connect and test a plugin](https://developers.openai.com/plugins/deploy/connect-chatgpt).

## Keep access safe

- Begin with read-only access. Only grant write permissions for tasks you actually need.
- Financial records retrieved by an assistant can be visible in that client or conversation. Review its privacy settings before connecting.
- Disconnect the client and revoke its grant or key in Phooey when you no longer need it. Disconnecting does not erase data already shared in conversations.
- If you host the app yourself, copy the server address from **Connections** in Budget or Finance, or **API & MCP** in Invoicer. Your client must be able to reach it securely.
