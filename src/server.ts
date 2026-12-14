import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { renderPdf } from "./render.js";
import { VERSION } from "./version.js";

const DESCRIPTION =
  "Turn HTML or a public web page URL into a PDF with PDFRelay (pdf-relay.com) and save it as a new local file. " +
  "Returns the file path. Uses your PDFRelay API key and your plan's monthly document quota. " +
  "The HTML is rendered on PDFRelay's servers, so put CSS inline and use absolute https URLs for images and fonts.";

export function createServer(): McpServer {
  const server = new McpServer({ name: "pdfrelay", version: VERSION });
  server.registerTool(
    "render_pdf",
    {
      description: DESCRIPTION,
      inputSchema: z.object({
        html: z.string().optional(),
        url: z.string().optional(),
      }),
      outputSchema: z.object({ path: z.string(), bytes: z.number() }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => renderPdf(args),
  );
  return server;
}
