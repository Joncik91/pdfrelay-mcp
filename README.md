# pdfrelay-mcp

A small MCP server that turns HTML or a public URL into a PDF file with [PDFRelay](https://www.pdf-relay.com), straight from your AI assistant.

Get a free API key at https://www.pdf-relay.com/login.

## Claude Code

```
claude mcp add --transport stdio --env PDFRELAY_API_KEY=YOUR_KEY pdfrelay -- npx -y pdfrelay-mcp
```

## Claude Desktop

```json
{
  "mcpServers": {
    "pdfrelay": {
      "command": "npx",
      "args": ["-y", "pdfrelay-mcp"],
      "env": {
        "PDFRELAY_API_KEY": "YOUR_KEY"
      }
    }
  }
}
```

## Output folder

Set `PDFRELAY_OUTPUT_DIR` to an optional absolute folder where the generated PDFs are saved; by default a new temp folder is used.

Tested on Linux only; Windows and macOS are unchecked.
