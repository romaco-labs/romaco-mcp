import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../dist/server.js';
import { ROMACO_TOOL_CATALOG_BY_NAME } from '../dist/adapters/inbound/mcp/toolCatalog.js';

const server = createServer(undefined, { telemetry: null, warnRemoteEgressDisabled: false });
const client = new Client({ name: 'romaco-catalog-export', version: '1' });
const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();

try {
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const tools = [];
  let cursor;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined);
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  const version = client.getServerVersion()?.version;
  if (!version || !tools.length) throw new Error('The MCP server did not advertise a version and tools');
  const catalog = tools.sort((a, b) => a.name.localeCompare(b.name)).map(tool => {
    const entry = ROMACO_TOOL_CATALOG_BY_NAME.get(tool.name);
    if (!entry) throw new Error(`No public catalog entry for ${tool.name}`);
    return {
      name: tool.name,
      title: tool.title,
      description: tool.description,
      category: entry.category,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema ?? null,
      annotations: tool.annotations,
      risk: entry.risk,
    };
  });
  process.stdout.write(JSON.stringify({
    formatVersion: 1,
    package: '@romaco/mcp',
    version,
    transport: 'stdio',
    tools: catalog,
  }, null, 2) + '\n');
} finally {
  await client.close();
  await server.close();
}
