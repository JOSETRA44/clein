/**
 * Classifies device shell commands before they run. The policy is
 * conservative: anything not positively recognised as read-only needs
 * confirmation, and a short list of operations that can brick or wipe a
 * device is refused outright, regardless of confirmation.
 *
 * Why a lexer and per-command rules instead of regexes over the raw text:
 * the device runs the line through `sh`, so quoting, escapes, redirections
 * and command substitution decide what actually executes. Splitting on
 * separators "roughly" let `echo \'; rm x` or `echo "$(rm x)"` pass as
 * read-only, and a flat allow-list of tool names let `env rm …`,
 * `awk 'BEGIN{system(…)}'` or `logcat -c` through. Each allowed tool now has
 * a rule that inspects its own arguments; a false "write" only costs a
 * `--yes`, a false "read" runs a state change nobody approved.
 */
export type CommandRisk = 'read' | 'write' | 'blocked';

export interface CommandAssessment {
  risk: CommandRisk;
  reasons: string[];
}

/* ── Lexer ───────────────────────────────────────────────────────────── */

/** One simple command: its words after quote removal (no expansion is performed). */
export interface SimpleCommand {
  words: string[];
}

export interface ParsedScript {
  commands: SimpleCommand[];
  /** Script-level reasons the lexer found (redirections, substitutions, subshells). */
  reasons: string[];
}

/**
 * A minimal POSIX `sh` lexer, enough to classify a command line: single and
 * double quotes, backslash escapes, comments, the control operators
 * `; & | && || newline`, redirections and command/process substitution.
 * It does not expand anything; words keep `$VAR` literally.
 */
export function parseShellScript(script: string): ParsedScript {
  const commands: SimpleCommand[] = [];
  const reasons = new Set<string>();
  let words: string[] = [];
  let word = '';
  let started = false;
  /** What the next completed word is: a redirection target rather than an argument. */
  let pending: 'output' | 'duplicate' | 'ignore' | undefined;

  const endWord = () => {
    if (!started) return;
    if (pending === 'output') {
      if (word !== '/dev/null') reasons.add('Redirects output to a file');
    } else if (pending === 'duplicate') {
      if (!/^(\d+|-)$/.test(word)) reasons.add('Redirects output to a file');
    } else if (pending === undefined) {
      words.push(word);
    }
    pending = undefined;
    word = '';
    started = false;
  };
  const endCommand = () => {
    endWord();
    // A redirection with no target (`cmd > ;`) is a syntax error; never let it consume the next command's name.
    if (pending === 'output' || pending === 'duplicate') reasons.add('Redirects output to a file');
    pending = undefined;
    if (words.length) commands.push({ words });
    words = [];
  };

  for (let i = 0; i < script.length; i++) {
    const c = script[i];
    const next = script[i + 1];

    if (c === "'") {
      const close = script.indexOf("'", i + 1);
      const end = close === -1 ? script.length : close;
      word += script.slice(i + 1, end);
      started = true;
      i = end;
      continue;
    }
    if (c === '"') {
      started = true;
      for (i++; i < script.length && script[i] !== '"'; i++) {
        const d = script[i];
        if (d === '\\' && i + 1 < script.length && '$`"\\\n'.includes(script[i + 1])) { word += script[++i]; continue; }
        if (d === '`' || (d === '$' && script[i + 1] === '(')) reasons.add('Uses command substitution');
        word += d;
      }
      continue;
    }
    if (c === '\\') {
      if (next === '\n') { i++; continue; } // line continuation
      if (next !== undefined) { word += next; started = true; i++; }
      continue;
    }
    if (c === '#' && !started) {
      const newline = script.indexOf('\n', i);
      i = newline === -1 ? script.length : newline - 1;
      continue;
    }
    if (c === '`' || (c === '$' && next === '(')) {
      reasons.add('Uses command substitution');
      word += c;
      started = true;
      continue;
    }
    if (c === '$' && next !== undefined && /[\w{@*#?!$-]/.test(next)) {
      // Unquoted expansions are field-split on the device: `find /sdcard${IFS}-delete` becomes `-delete`.
      reasons.add('Uses an unquoted variable expansion');
    }
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); continue; }
    if (c === '\n' || c === ';' || c === '&' || c === '|') { endCommand(); continue; }
    if (c === '(' || c === ')') {
      reasons.add('Uses a subshell or defines a function');
      endCommand();
      continue;
    }
    if (c === '>' || c === '<') {
      // A word made only of digits right before the operator is a file descriptor (2>/dev/null).
      if (started && /^\d+$/.test(word)) { word = ''; started = false; } else endWord();
      if (next === '(') { reasons.add('Uses command substitution'); i++; continue; }
      if (c === '>') {
        if (next === '>' || next === '|') i++;
        if (script[i + 1] === '&') { i++; pending = 'duplicate'; } else pending = 'output';
      } else if (next === '<') {
        i++;
        while (script[i + 1] === '<' || script[i + 1] === '-') i++;
        pending = 'ignore'; // here-document delimiter or here-string
      } else if (next === '&') {
        i++;
        pending = 'ignore';
      } else if (next === '>') {
        i++;
        reasons.add('Opens a file for writing');
        pending = 'ignore';
      } else {
        pending = 'ignore'; // input redirection
      }
      continue;
    }
    word += c;
    started = true;
  }
  endCommand();
  return { commands, reasons: [...reasons] };
}

/* ── Argument helpers ────────────────────────────────────────────────── */

const isShortCluster = (arg: string) => /^-[^-]/.test(arg);

/** True when any short-option cluster contains one of `letters`, or a long option matches. */
function hasOption(args: readonly string[], letters: string, longs: readonly string[] = []): boolean {
  return args.some(arg =>
    (isShortCluster(arg) && [...arg.slice(1)].some(ch => letters.includes(ch))) ||
    longs.some(long => (long.endsWith('=') ? arg.startsWith(long) : arg === long || arg.startsWith(`${long}=`))));
}

const positionals = (args: readonly string[]) => args.filter(arg => !arg.startsWith('-'));

/** Script arguments for sed/awk: values of -e/--expression, else the first positional. */
function scriptArguments(args: readonly string[], expressionLetter: string | undefined, valueLetters: string): string[] {
  const scripts: string[] = [];
  let first: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') { first ??= args[i + 1]; break; }
    if (expressionLetter && (arg === '--expression' || arg === '--source')) { if (args[i + 1] !== undefined) scripts.push(args[++i]); continue; }
    if (expressionLetter && (arg.startsWith('--expression=') || arg.startsWith('--source='))) { scripts.push(arg.slice(arg.indexOf('=') + 1)); continue; }
    if (isShortCluster(arg)) {
      for (let j = 1; j < arg.length; j++) {
        const ch = arg[j];
        if (ch === expressionLetter || valueLetters.includes(ch)) {
          const value = j + 1 < arg.length ? arg.slice(j + 1) : args[++i];
          if (ch === expressionLetter && value !== undefined) scripts.push(value);
          break;
        }
      }
      continue;
    }
    if (arg.startsWith('--')) continue;
    first ??= arg;
    break;
  }
  return scripts.length ? scripts : first === undefined ? [] : [first];
}

/* ── Per-command rules ───────────────────────────────────────────────── */

/** Returns the reason an invocation may change state, or undefined when it is read-only. */
type Rule = (args: readonly string[]) => string | undefined;

const readOnly: Rule = () => undefined;

/** Read-only for a fixed set of sub-commands (matched against the joined arguments). */
const subcommands = (tool: string, pattern: RegExp): Rule => args =>
  pattern.test(args.join(' ')) ? undefined : `\`${tool} ${args[0] ?? ''}\` may change device state`;

const FIND_ACTIONS = new Set(['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls']);
const IP_CHANGES = new Set(['add', 'append', 'change', 'chg', 'replace', 'del', 'delete', 'flush', 'set', 'prepend', 'restore', 'exec']);
// dumpsys forwards its arguments to the service, and several services accept commands (e.g. `dumpsys battery set level 5`).
const DUMPSYS_COMMANDS = new Set([
  'set', 'unplug', 'reset', '--reset', 'enable', 'disable', 'step', 'light-step', 'force-idle', 'force-inactive', 'unforce',
  'whitelist', 'tempwhitelist', 'except-idle-whitelist', 'sys-whitelist', '--write', 'clear', 'kill', 'start', 'stop'
]);
// A sed script can write files (w, W, s///w) or run commands (e, s///e).
const SED_SIDE_EFFECTS = /(?:^|[^A-Za-z]|[gpIiMm])[wWe](?:\s|$|;|\})/;
const AWK_SIDE_EFFECTS: [RegExp, string][] = [
  [/\bsystem\s*\(/, 'runs commands with system()'],
  [/(?:^|[^|])\|(?!\|)/, 'pipes to or from a command'],
  [/\bprintf?\b[^;{}]*>/, 'redirects output to a file']
];

const RULES: Record<string, Rule> = {
  ...Object.fromEntries([
    'ls', 'cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'wc', 'cut', 'tr', 'echo', 'printf', 'true', 'false', 'cd',
    'getprop', 'ps', 'top', 'df', 'du', 'stat', 'file', 'id', 'whoami', 'uname', 'uptime', 'which',
    'ping', 'ping6', 'netstat', 'nproc', 'free', 'printenv', 'pwd', 'readlink', 'realpath',
    'md5sum', 'sha1sum', 'sha256sum', 'getenforce', 'lsof', 'test', '['
  ].map(tool => [tool, readOnly])),

  env: args => args.length ? '`env` with arguments runs another command' : undefined,
  find: args => args.some(arg => FIND_ACTIONS.has(arg)) ? '`find -delete/-exec/-fprint` can modify files' : undefined,
  sed: args => {
    if (hasOption(args, 'i', ['--in-place'])) return '`sed -i` edits files in place';
    if (hasOption(args, 'f', ['--file'])) return '`sed -f` runs a script that cannot be inspected';
    return scriptArguments(args, 'e', 'l').some(s => SED_SIDE_EFFECTS.test(s)) ? 'The `sed` script may write files or run commands' : undefined;
  },
  awk: args => {
    if (hasOption(args, 'f', ['--file'])) return '`awk -f` runs a program that cannot be inspected';
    const [program = ''] = scriptArguments(args, undefined, 'vF');
    const effect = AWK_SIDE_EFFECTS.find(([pattern]) => pattern.test(program));
    return effect ? `The \`awk\` program ${effect[1]}` : undefined;
  },
  sort: args => hasOption(args, 'o', ['--output']) ? '`sort -o` writes a file' : undefined,
  uniq: args => positionals(args).length > 1 ? '`uniq` writes its second file argument' : undefined,
  logcat: args => hasOption(args, 'cfGP', ['--clear', '--file', '--buffer-size=', '--prune=']) ? '`logcat -c/-f/-G/-P` clears logs, writes files or changes buffers' : undefined,
  dmesg: args => hasOption(args, 'cCnDE', ['--clear', '--read-clear', '--console-off', '--console-on', '--console-level']) ? '`dmesg` with these options clears or reconfigures the kernel log' : undefined,
  screencap: args => positionals(args).length ? '`screencap <file>` writes a file' : undefined,
  date: args => hasOption(args, 's', ['--set']) || positionals(args).some(arg => !arg.startsWith('+')) ? '`date` may set the clock' : undefined,
  ip: args => args.some(arg => IP_CHANGES.has(arg)) ? '`ip` with this command changes network configuration' : undefined,
  ifconfig: args => positionals(args).length > 1 ? '`ifconfig` with arguments changes an interface' : undefined,
  ss: args => hasOption(args, 'K', ['--kill']) ? '`ss -K` kills sockets' : undefined,
  dumpsys: args => args.some(arg => DUMPSYS_COMMANDS.has(arg)) ? `\`dumpsys ${args[0] ?? ''}\` with \`${args.find(a => DUMPSYS_COMMANDS.has(a))}\` changes service state` : undefined,

  pm: subcommands('pm', /^(list|path|dump|resolve-activity|query-activities|get-\S+)\b/),
  cmd: subcommands('cmd', /^(package\s+(list|resolve-activity|query-\S+)|wifi\s+status|connectivity\s+\S*status|appops\s+get|battery\s+get|stats\s+print\S*)\b/),
  settings: subcommands('settings', /^(get|list)\b/),
  am: subcommands('am', /^(stack\s+list|get-\S+|task\s+list)\b/),
  // Exact: `wm size 720x1600` would change the display.
  wm: subcommands('wm', /^(size|density)\s*$/),
  appops: subcommands('appops', /^get\b/),
  service: subcommands('service', /^(list|check)\b/)
};

/** Directories whose binaries may be named by path; anything else (e.g. /data/local/tmp) is arbitrary code. */
const SYSTEM_BIN = /^\/system\/(x?bin)\/[^/]+$/;

const isAssignment = (word: string) => /^[A-Za-z_]\w*=/.test(word);

function assessCommand(command: SimpleCommand, reasons: Set<string>): void {
  // `PATH=… ls` or `LD_PRELOAD=… ls` changes what actually runs, so assignments are never read-only.
  const first = command.words.findIndex(word => !isAssignment(word));
  if (first !== 0) reasons.add('Sets shell or environment variables');
  if (first === -1) return;

  const [name, ...args] = command.words.slice(first);
  if (name.includes('/') && !SYSTEM_BIN.test(name)) { reasons.add(`\`${name}\` runs a binary by path`); return; }
  const tool = name.split('/').pop() ?? name;
  if (tool === 'su') { reasons.add('Runs as root'); return; }
  const rule = Object.hasOwn(RULES, tool) ? RULES[tool] : undefined;
  if (!rule) { reasons.add(`\`${tool}\` is not on the read-only list`); return; }
  const reason = rule(args);
  if (reason) reasons.add(reason);
}

/* ── Blocked operations ──────────────────────────────────────────────── */

const BLOCKED: [RegExp, string][] = [
  [/\bdd\b.*\bof=\/dev\/block/, 'Raw write to a block device'],
  [/\bmkfs(\.\w+)?\b|\bmke2fs\b|\bmake_f2fs\b/, 'Formats a partition'],
  [/\bblkdiscard\b|\bsgdisk\b|\bfdisk\b|\bparted\b/, 'Partition table or block discard operation'],
  [/\brecovery\b.*--wipe_data|\bam\s+broadcast\b.*MASTER_CLEAR|\bcmd\s+device_policy\b.*wipe/i, 'Factory reset'],
  [/:\(\)\s*\{\s*:\|:&\s*\};:/, 'Fork bomb']
];

/**
 * `rm` with a recursive option (in any order or spelling) aimed at `/`, `/*`
 * or `/.`. Scans the raw text too, so it also catches the command when it is
 * wrapped in a quoted string for `sh -c` or `su -c`.
 */
const RM_ROOT = /\brm((?:\s+-{1,2}[\w-]*)+)\s+["']?\/(?:\*|\.)?["']?(?=\s|$|[;&|)'"])/g;
function deletesRoot(raw: string): boolean {
  for (const match of raw.matchAll(RM_ROOT)) {
    if (/(^|\s)(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)(?=\s|$)/.test(match[1])) return true;
  }
  return false;
}

export function assessShellCommand(command: string): CommandAssessment {
  if (deletesRoot(command)) return { risk: 'blocked', reasons: ['Recursive delete of the filesystem root'] };
  for (const [pattern, reason] of BLOCKED) if (pattern.test(command)) return { risk: 'blocked', reasons: [reason] };

  const parsed = parseShellScript(command);
  const reasons = new Set(parsed.reasons);
  for (const simple of parsed.commands) assessCommand(simple, reasons);
  return { risk: reasons.size ? 'write' : 'read', reasons: [...reasons] };
}
