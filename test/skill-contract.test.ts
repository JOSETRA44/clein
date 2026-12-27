import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { UseCases } from '../src/application/use-cases/index.js';
import { RunShellCommand } from '../src/application/use-cases/index.js';
import { MIN_SECRET_LENGTH } from '../src/domain/backup.js';
import { describeAdbDevice } from '../src/domain/device.js';
import { ExternalToolError, AppError } from '../src/domain/errors.js';
import { assessShellCommand } from '../src/domain/shell-policy.js';
import { loadConfig } from '../src/infrastructure/config.js';
import { FileBackupStore } from '../src/infrastructure/storage/file-backup-store.js';
import { CATALOG, PHONE_UNCHANGED } from '../src/presentation/catalog.js';
import { CLI_FLAGS, runCli, SECRET_ENV_VAR } from '../src/presentation/cli/cli.js';
import { executeCommand } from '../src/presentation/executor.js';
import { tempDir } from './support/fakes.js';

/**
 * The skill is a contract, not prose: every name it cites must exist, and
 * each numbered rule of its "Contract" section has a check below against the
 * code that enforces it. Adding, removing or renumbering a rule without a
 * check (or breaking the code a rule describes) fails this file.
 */
const ROOT = path.resolve(import.meta.dirname, '..');
const SKILL_DIR = path.join(ROOT, 'skills', 'android-device-recovery');
// A Windows checkout may turn line endings into CRLF; the patterns below expect LF.
const read = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const SKILL = read(path.join(SKILL_DIR, 'SKILL.md'));
const SOURCE = (file: string) => read(path.join(ROOT, 'src', file));

const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(SKILL)?.[1] ?? '';
const body = SKILL.slice(SKILL.indexOf('\n---\n', 4) + 5);
const codeSpans = [...body.matchAll(/`([^`]+)`/g)].map(m => m[1]);
const contract = body.slice(body.indexOf('## Contract'), body.indexOf('\n## ', body.indexOf('## Contract') + 3));
const rules = new Map([...contract.matchAll(/^(\d+)\. \*\*(.+?)\*\* (.+)$/gm)].map(m => [Number(m[1]), m[3]]));
const MCP_PROMPTS = [...SOURCE('presentation/mcp/server.ts').matchAll(/^  (\w+): \{\n    title:/gm)].map(m => m[1]);
const ERROR_CODES = [...(/export type ErrorCode =([\s\S]*?);/.exec(SOURCE('domain/errors.ts'))?.[1] ?? '').matchAll(/'([A-Z_]+)'/g)].map(m => m[1]);
const command = (id: string) => { const c = CATALOG.find(x => x.id === id); assert.ok(c, id); return c; };
const noUseCases = new Proxy({} as UseCases, { get: () => ({ execute: async () => ({}) }) });

test('skill: frontmatter follows the skill format', () => {
  assert.match(frontmatter, /^name: android-device-recovery$/m, 'name matches the folder');
  const description = /^description: (.+)$/m.exec(frontmatter)?.[1] ?? '';
  assert.ok(description.length > 50 && description.length <= 1024, 'description says what and when, within 1024 characters');
  assert.ok(SKILL.split('\n').length < 500, 'body under 500 lines');
});

test('skill: every tool, prompt, command, flag, variable and error code it names exists', () => {
  const ids = new Set(CATALOG.map(c => c.id));
  const paths = CATALOG.map(c => c.path.join(' '));
  for (const span of codeSpans) {
    if (/^[a-z]+(?:_[a-z]+)+$/.test(span)) assert.ok(ids.has(span) || MCP_PROMPTS.includes(span), `tool or prompt \`${span}\``);
    const cli = /^androidctl ((?:[a-z][\w-]*)(?: [a-z][\w-]*)*)/.exec(span);
    if (cli) assert.ok(paths.includes(cli[1]), `command \`androidctl ${cli[1]}\``);
    if (span.startsWith('androidctl-mcp')) assert.match(SOURCE('main/mcp.ts'), new RegExp(`'${span.split(' --')[1]}'`), `MCP flag in \`${span}\``);
    for (const flag of span.matchAll(/(?:^|\s)--([a-z][\w-]*)/g)) {
      if (!span.startsWith('androidctl-mcp')) assert.ok(CLI_FLAGS.includes(flag[1]), `flag --${flag[1]}`);
    }
    for (const variable of span.matchAll(/\b(ANDROIDCTL_[A-Z_]+)/g)) assert.ok(SOURCE('infrastructure/config.ts').includes(variable[1]) || SOURCE('presentation/cli/cli.ts').includes(variable[1]), `variable ${variable[1]}`);
    if (/^[A-Z][A-Z_]{3,}$/.test(span) && !span.startsWith('ANDROIDCTL_')) assert.ok(ERROR_CODES.includes(span), `error code ${span}`);
  }
});

const CHECKS: Record<number, () => Promise<void> | void> = {
  // 1. Diagnose before guessing.
  1: async () => {
    assert.equal(command('doctor').safety, 'read');
    for (const error of [new ExternalToolError('adb broke'), new AppError('DEVICE_UNAVAILABLE', 'no phone')]) {
      const err: string[] = [];
      await runCli(['devices'], { listDevices: { execute: async () => { throw error; } } } as unknown as UseCases, { env: { NO_COLOR: '1' }, out: () => {}, err: t => err.push(t), isTTY: true }, '1');
      assert.match(err.join('\n'), /androidctl doctor/, `${error.code} points to doctor`);
    }
  },
  // 2. Nothing changes the phone without confirmation.
  2: async () => {
    for (const c of CATALOG.filter(x => x.safety !== 'read')) {
      assert.ok(c.confirmation || Object.hasOwn(PHONE_UNCHANGED, c.id), `${c.id} is classified`);
      if (c.confirmation === 'always') {
        await assert.rejects(executeCommand(c, { useCases: noUseCases }, {}, { policy: 'standard', channel: 'mcp' }), { code: 'CONFIRMATION_REQUIRED' }, c.id);
      }
    }
    assert.equal(command('shell_exec').confirmation, 'when-needed');
    assert.equal(assessShellCommand('getprop ro.product.model').risk, 'read');
    assert.equal(assessShellCommand('pm uninstall com.x').risk, 'write');
  },
  // 3. Refusals are final.
  3: async () => {
    assert.equal(assessShellCommand('rm -rf /').risk, 'blocked');
    const shell = new RunShellCommand({ resolve: async () => { throw new Error('must not reach the device'); } } as never, {} as never);
    await assert.rejects(shell.execute({ command: 'rm -rf /', confirm: true }), /never runs this, even with confirmation/);
  },
  // 4. Read-only mode is respected.
  4: async () => {
    assert.equal(loadConfig({ ANDROIDCTL_POLICY: 'read-only' }, 'linux', '/home/u', () => false).policy, 'read-only');
    await assert.rejects(executeCommand(command('apps_uninstall'), { useCases: noUseCases }, { packageName: 'a.b', confirm: true }, { policy: 'read-only', channel: 'mcp' }), { code: 'POLICY_DENIED' });
    assert.match(SOURCE('main/mcp.ts'), /'read-only'/);
  },
  // 5. Secrets stay out of the conversation.
  5: () => {
    assert.equal(SECRET_ENV_VAR, 'ANDROIDCTL_BACKUP_SECRET');
    assert.match(rules.get(5)!, new RegExp(`at least ${MIN_SECRET_LENGTH} characters`));
    assert.ok(command('input_text').sensitive?.includes('text' as never), 'typed text is redacted');
  },
  // 6. A backup counts only after it verifies.
  6: async () => {
    assert.equal(command('backup_verify').safety, 'read');
    const dir = await tempDir();
    try {
      const existing = path.join(dir, 'rescate.tar');
      fs.writeFileSync(existing, 'keep me');
      await assert.rejects(new FileBackupStore().createPlainOutput(existing), /Refusing to overwrite/);
      assert.equal(fs.readFileSync(existing, 'utf8'), 'keep me');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    assert.match(SOURCE('domain/backup.ts'), /complete/);
  },
  // 7. Locked and unauthorized phones are the owner's.
  7: () => {
    assert.deepEqual(describeAdbDevice('S1', 'unauthorized').capabilities, []);
    command('mirror');
  },
  // 8. Act on the error code: the rule lists every code the tools return.
  8: () => {
    const listed = [...rules.get(8)!.matchAll(/`([A-Z_]+)`/g)].map(m => m[1]).sort();
    assert.deepEqual(listed, [...ERROR_CODES].sort());
  }
};

test('skill: the contract rules are numbered 1..n and each one has a check', () => {
  assert.ok(rules.size >= 8, 'contract section found');
  assert.deepEqual([...rules.keys()], [...rules.keys()].map((_, i) => i + 1), 'numbered without gaps');
  assert.deepEqual([...rules.keys()].sort((a, b) => a - b), Object.keys(CHECKS).map(Number), 'one check per rule');
  assert.match(rules.get(2)!, /--yes/);
  assert.match(rules.get(2)!, /confirm: true/);
});

for (const [number, check] of Object.entries(CHECKS)) {
  test(`skill contract rule ${number} holds in the code`, check);
}
