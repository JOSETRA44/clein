import test from 'node:test';
import assert from 'node:assert/strict';
import type { UseCases } from '../../src/application/use-cases/index.js';
import { CATALOG, PHONE_UNCHANGED } from '../../src/presentation/catalog.js';
import { executeCommand } from '../../src/presentation/executor.js';

/**
 * The phone-change rule: nothing changes the phone without confirmation
 * (CLI `--yes`, MCP `confirm: true`). Every operation that is not read-only
 * must be classified, so a new one cannot slip in without a decision.
 */

test('every operation that is not read-only is classified under the phone-change rule', () => {
  for (const command of CATALOG.filter(c => c.safety !== 'read')) {
    const classified = command.confirmation !== undefined || Object.hasOwn(PHONE_UNCHANGED, command.id);
    assert.ok(classified, `${command.id} must set confirmation or be listed in PHONE_UNCHANGED with a reason`);
    assert.ok(!(command.confirmation && Object.hasOwn(PHONE_UNCHANGED, command.id)), `${command.id} is classified twice`);
  }
  for (const id of Object.keys(PHONE_UNCHANGED)) assert.ok(CATALOG.some(c => c.id === id && c.safety !== 'read'), `${id} is not a write operation`);
  for (const command of CATALOG.filter(c => c.confirmation)) assert.ok('confirm' in command.input, `${command.id} accepts confirm / --yes`);
});

// Regression (2026-12-25): apps stop/launch/install/restore, screen wake/stay-awake/timeout, wireless enable,
// input key/tap/swipe/text and ui tap ran on the phone without --yes (reproduced with a fake adb:
// `am force-stop`, `svc power stayon true`, `input keyevent 26`), although the README promised the opposite.
test('the executor refuses every phone-changing operation without confirmation, before reaching the use case', async () => {
  const always = CATALOG.filter(c => c.confirmation === 'always');
  for (const id of ['apps_stop', 'apps_launch', 'apps_install', 'apps_restore', 'screen_wake', 'screen_stay_awake', 'screen_timeout', 'wireless_enable', 'input_key', 'input_tap', 'input_swipe', 'input_text', 'ui_tap', 'net_wifi', 'files_push']) {
    assert.ok(always.some(c => c.id === id), `${id} needs confirmation`);
  }
  for (const command of always) {
    let called = 0;
    const useCases = new Proxy({} as UseCases, { get: () => new Proxy({}, { get: () => async () => { called++; return {}; } }) });
    await assert.rejects(executeCommand(command, { useCases }, {}, { policy: 'standard', channel: 'mcp' }), { code: 'CONFIRMATION_REQUIRED' }, command.id);
    await assert.rejects(executeCommand(command, { useCases }, { confirm: false }, { policy: 'standard', channel: 'cli' }), { code: 'CONFIRMATION_REQUIRED' }, command.id);
    assert.equal(called, 0, `${command.id} reached its use case without confirmation`);
  }
});
