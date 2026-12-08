const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

async function testMcp() {
  // Official NSE Live CM Market MCP Server
  const transport = new StreamableHTTPClientTransport(
    new URL('https://nseindia.in')
  );
  const client = new Client({ name: 'oracle-vm-test', version: '1.0.0' }, { capabilities: {} });

  await client.connect(transport);
  const { tools } = await client.listTools();
  console.log('Connected! Available tools:', JSON.stringify(tools, null, 2));
  await transport.close();
}

testMcp().catch((err) => console.error('MCP Error:', err.message));
