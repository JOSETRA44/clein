// Smoke test of the compiled entry points (dist/), which is what users run.
// The unit tests exercise src/ through tsx; this proves the emitted JavaScript
// starts and speaks MCP. It never talks to a device: adb points to a path that
// does not exist and all state goes to a throwaway directory.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'androidctl-smoke-'));
const env = {
  ...process.env,
  ANDROIDCTL_DATA_DIR: dataDir,
  ANDROIDCTL_ADB_PATH: path.join(dataDir, 'no-adb'),
  ANDROIDCTL_FASTBOOT_PATH: path.join(dataDir, 'no-fastboot'),
  ANDROIDCTL_SCRCPY_PATH: path.join(dataDir, 'no-scrcpy')
};

try {
  const cli = path.join(root, 'dist', 'main', 'cli.js');
  assert.equal(execFileSync(process.execPath, [cli, '--version'], { env, encoding: 'utf8' }).trim(), version, 'cli --version');
  assert.match(execFileSync(process.execPath, [cli, '--help'], { env, encoding: 'utf8' }), /Usage: androidctl/, 'cli --help');

  const client = new Client({ name: 'androidctl-smoke', version });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'dist', 'main', 'mcp.js'), '--read-only'], env }));
  try {
    const { tools } = await client.listTools();
    const names = tools.map(t => t.name);
    assert.ok(names.includes('device_list'), 'device_list is advertised');
    assert.ok(!names.includes('shell_exec'), 'read-only mode hides write tools');
    assert.ok(tools.every(t => t.annotations?.readOnlyHint === true), 'every advertised tool is read-only');
    console.log(`smoke ok: cli ${version}, MCP stdio advertises ${tools.length} read-only tools`);
  } finally {
    await client.close();
  }
} finally {
  fs.rmSync(dataDir, { recursive: true, force: true });
}
