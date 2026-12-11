import test from 'node:test';
import assert from 'node:assert/strict';
import { assessShellCommand, parseShellScript } from '../../src/domain/shell-policy.js';

const expectRisk = (risk: 'read' | 'write' | 'blocked', commands: string[]) => {
  for (const cmd of commands) assert.equal(assessShellCommand(cmd).risk, risk, cmd);
};

test('shell policy: read-only commands run, state changes need confirmation, wipes are refused', () => {
  for (const cmd of ['getprop ro.product.model', 'dumpsys battery | grep level', 'ls -la /sdcard && df -h', 'pm list packages -3', "cat '/sdcard/a b.txt' 2>/dev/null", 'settings get global adb_enabled']) {
    assert.equal(assessShellCommand(cmd).risk, 'read', cmd);
  }
  for (const cmd of ['rm /sdcard/x', 'pm uninstall com.x', 'settings put global y 1', 'echo hi > /sdcard/f', 'ls $(rm x)', 'find /sdcard -delete', 'su -c id', 'am force-stop com.x', "sed -i 's/a/b/' f"]) {
    assert.equal(assessShellCommand(cmd).risk, 'write', cmd);
  }
  for (const cmd of ['rm -rf /', 'rm -rf / --no-preserve-root', 'dd if=/dev/zero of=/dev/block/sda', 'mkfs.ext4 /dev/block/x', 'echo ok; rm -fr /*']) {
    assert.equal(assessShellCommand(cmd).risk, 'blocked', cmd);
  }
  assert.equal(assessShellCommand('echo "a;b" | grep a').risk, 'read', 'quoted separators are not split');
});

test('lexer: quotes, escapes, comments and control operators', () => {
  assert.deepEqual(parseShellScript(`echo 'a;b' "c|d" e\\;f # g; rm x`).commands, [{ words: ['echo', 'a;b', 'c|d', 'e;f'] }]);
  assert.deepEqual(parseShellScript('ls -l && df || true; ps & top\nid').commands.map(c => c.words[0]), ['ls', 'df', 'true', 'ps', 'top', 'id']);
  assert.deepEqual(parseShellScript("cat x 2>/dev/null 2>&1 < in").commands, [{ words: ['cat', 'x'] }]);
  assert.deepEqual(parseShellScript("echo ''").commands, [{ words: ['echo', ''] }], 'empty quoted words survive');
});

test('escaped or double-quoted metacharacters cannot hide a second command', () => {
  // Before the lexer, quote tracking ignored backslashes and $( ) inside double quotes.
  expectRisk('write', [
    "echo \\'; rm /sdcard/x",
    'echo "$(rm /sdcard/x)"',
    'echo "`rm /sdcard/x`"',
    'cat <(rm x)',
    'ls () { rm -r /sdcard/DCIM; }; ls',
    'ls\nrm x',
    'find /sdcard${IFS}-delete', // field splitting on the device turns this into `-delete`
    'logcat ${IFS}-c',
    'cat < ;rm x' // a dangling redirection must not swallow the next command name
  ]);
  expectRisk('read', ['echo "${IFS}-delete"', "awk '{print $1}' f"]);
});

test('allowed tools are read-only only with read-only arguments', () => {
  expectRisk('write', [
    'env rm -rf /sdcard/DCIM', 'env -i pm uninstall com.x',
    `awk 'BEGIN{system("rm -rf /sdcard/DCIM")}'`, `awk '{print > "/sdcard/x"}' f`, `awk '{print | "sh"}' f`, 'awk -f /sdcard/prog.awk f',
    "sed -n 'w /sdcard/x' f", 'sed -ni s/a/b/ f', 'sed --in-place s/a/b/ f', "sed -e 's/a/b/e' f", 'sed -f /sdcard/s.sed f',
    'find /sdcard -execdir rm {} +', 'find /sdcard -ok rm {} +', 'find / -fprint /sdcard/x',
    'logcat -c', 'logcat --clear', 'logcat -f /sdcard/x.txt', 'logcat -G 16M', 'dmesg -c',
    'sort -o /sdcard/x f', 'uniq a /sdcard/b', 'screencap /sdcard/s.png',
    'dumpsys battery set level 5', 'dumpsys battery unplug', 'dumpsys deviceidle force-idle', 'dumpsys batterystats --reset',
    'service call phone 1', 'date -s 20200101', 'ip link set wlan0 down', 'ip route add default via 10.0.0.1', 'ifconfig wlan0 down', 'ss -K dst 1.2.3.4'
  ]);
  expectRisk('read', [
    'logcat -d -v threadtime -t 100', 'dmesg', 'screencap -p', 'service list', 'date +%s', 'ip addr show', 'ip route', 'ifconfig wlan0',
    "dumpsys battery | awk '/level/ {print $2}'", "awk -F: '$3 >= 1000 && $3 < 2000 || NR == 1 {print $1}' f", "sed -n 's/^ro\\.//p' f",
    "sed -e 's/a/b/g' -e '/^$/d' f", 'find /sdcard -name "*.jpg" -size +1M', 'sort -k2 -n f', 'uniq -c f', 'env', 'ss -tlnp',
    '/system/bin/ls /sdcard', 'cd /sdcard && ls'
  ]);
});

test('assignments, paths and unknown tools are never read-only', () => {
  expectRisk('write', ['LD_PRELOAD=/data/local/tmp/x.so ls', 'PATH=/data/local/tmp; ls', '/data/local/tmp/ls', 'x=1', 'sh -c ls', 'busybox ls', 'tee /sdcard/x']);
  assert.deepEqual(assessShellCommand('ls > /sdcard/out.txt').reasons, ['Redirects output to a file']);
  assert.deepEqual(assessShellCommand('cat x >&/sdcard/y').reasons, ['Redirects output to a file']);
});

test('recursive deletes of the root are refused in any spelling, even wrapped in sh -c', () => {
  expectRisk('blocked', ['rm -Rf /', 'rm -f -r /', 'rm --recursive --force /', 'rm --no-preserve-root -rf /', 'rm -rf -- /', 'rm -rf "/"', "sh -c 'rm -rf /'", 'rm -rf /.']);
  expectRisk('write', ['rm -rf /sdcard/Download/old', 'rm -f /x']);
});
