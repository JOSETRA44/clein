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

test('commands reproduced as state changes on real tools are never read-only (2026-12-24 audit)', () => {
  expectRisk('write', [
    // toybox sed and GNU sed both accept the w filename / s///w flag without a space.
    "sed -n '1w/sdcard/x' f", "sed 's/a/b/w/sdcard/x' f", "sed -n '/a/w/sdcard/x' f", "sed '$!{w/sdcard/x' -e '}' f", "sed '1e reboot' f",
    // A `;` or `}` inside an awk string hid the redirection that follows it.
    `awk '{print("a;") > "/sdcard/x"}' f`, `awk 'BEGIN{print "}" > "/sdcard/x"}'`, `awk 'BEGIN{printf("%s;", 1) >> "/sdcard/x"}'`,
    // iproute2 accepts any unambiguous prefix (`s` = set) and runs scripts with -batch.
    'ip l s wlan0 down', 'ip a a 10.0.0.9/24 dev wlan0', 'ip r fl all', 'ip -b /sdcard/cmds', 'ip -force -batch /sdcard/cmds', 'ip netns exec x id',
    // ifconfig flag actions (`-arp`, `-promisc`) are not positionals.
    'ifconfig wlan0 -arp', 'ifconfig wlan0 -promisc',
    // getopt_long (bionic, glibc) accepts abbreviated long options.
    'logcat --cl', 'logcat --fi=/sdcard/l.txt', 'logcat --fil /sdcard/l.txt', 'logcat --pru=~1000', 'logcat --buffer-s=16M', 'sed --in s/a/b/ f', 'sort --out=/sdcard/f f', 'dmesg --cle',
    // `-` is a file operand for GNU uniq: its second operand is still written.
    'echo x | uniq - /sdcard/pwned',
    // An unquoted wildcard that can expand to a leading `-` lets a file named `-delete` become an option.
    'cd /sdcard/Download && find /sdcard/DCIM -[d]elete', 'find /sdcard/DCIM *', 'logcat *:E',
    // BatteryStatsService accepts these dump arguments as commands (read from AOSP, not run on a device).
    'dumpsys batterystats --reset-all', 'dumpsys batterystats --enable full-history', 'dumpsys batterystats --disable no-auto-reset', 'dumpsys procstats --clear'
  ]);
  expectRisk('read', [
    'ip a', 'ip addr show dev wlan0', 'ip -4 -br addr', 'ip -s link ls', 'ip route get 8.8.8.8', 'ip -j -p neigh sh', 'ip rule list',
    'ifconfig', 'ifconfig -a', 'logcat --buffer-size', 'logcat --prune', 'logcat --format=threadtime -d',
    "sed -n '/error/p' f", "sed 's/new/old/g; s/we/they/' f", "sed -n '1,/^$/{/x/p}' f", "sed 's|/w|/x|' f", "sed 'y/abc/xyz/' f", "sed -e '1i\\header' f",
    `awk '{print "a>b"}' f`, `awk '$3 > 100 {print $1}' f`,
    'find /sdcard/DCIM/* -name x', 'logcat "*:E"', 'ls *', 'grep -r x *',
    'dumpsys batterystats', 'dumpsys procstats --hours 3'
  ]);
});

test('the root is refused however its path is spelled', () => {
  expectRisk('blocked', ['rm -rf //', 'rm -rf /./', 'rm -rf /..', 'rm -rf /../..', 'rm -rf ///*', "rm -rf '//'"]);
  expectRisk('write', ['rm -rf /sdcard/..x', 'rm -rf ./']);
});
