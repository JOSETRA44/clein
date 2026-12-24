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
  /**
   * Set when an unquoted wildcard could expand to a word starting with `-`
   * (`*`, `?x`, `-[d]elete`): a file named `-delete` in the working directory
   * then becomes an option the lexer never saw.
   */
  wildcardOption?: true;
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
  let wildcardOption = false;
  /** Whether the current word started with `-` (quoted or not) and whether it contains an unquoted wildcard. */
  let dashWord = false;
  let globbed = false;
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
      if (globbed && (dashWord || /^[*?[]/.test(word))) wildcardOption = true;
    }
    pending = undefined;
    word = '';
    started = false;
    dashWord = false;
    globbed = false;
  };
  const endCommand = () => {
    endWord();
    // A redirection with no target (`cmd > ;`) is a syntax error; never let it consume the next command's name.
    if (pending === 'output' || pending === 'duplicate') reasons.add('Redirects output to a file');
    pending = undefined;
    if (words.length) commands.push(wildcardOption ? { words, wildcardOption } : { words });
    words = [];
    wildcardOption = false;
  };

  for (let i = 0; i < script.length; i++) {
    const c = script[i];
    const next = script[i + 1];

    if (c === "'") {
      const close = script.indexOf("'", i + 1);
      const end = close === -1 ? script.length : close;
      if (!started && script[i + 1] === '-') dashWord = true;
      word += script.slice(i + 1, end);
      started = true;
      i = end;
      continue;
    }
    if (c === '"') {
      if (!started && script[i + 1] === '-') dashWord = true;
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
      if (next !== undefined) { if (!started && next === '-') dashWord = true; word += next; started = true; i++; }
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
    if (!started && c === '-') dashWord = true;
    if (c === '*' || c === '?' || c === '[') globbed = true;
    word += c;
    started = true;
  }
  endCommand();
  return { commands, reasons: [...reasons] };
}

/* ── Argument helpers ────────────────────────────────────────────────── */

const isShortCluster = (arg: string) => /^-[^-]/.test(arg);

/**
 * True when `arg` names the long option `long`. getopt_long (bionic, glibc)
 * accepts any unambiguous prefix, so `--cl` is `--clear`; an ambiguous prefix
 * is an error on the device, so matching it too only costs a `--yes`. A
 * `long` ending in `=` only counts when a value is attached (`--prune` reads,
 * `--prune=…` writes).
 */
function isLongOption(arg: string, long: string): boolean {
  if (!arg.startsWith('--')) return false;
  const eq = arg.indexOf('=');
  const name = eq === -1 ? arg : arg.slice(0, eq);
  const wantsValue = long.endsWith('=');
  const full = wantsValue ? long.slice(0, -1) : long;
  return name.length > 2 && full.startsWith(name) && (!wantsValue || eq !== -1);
}

/** True when any short-option cluster contains one of `letters`, or a long option matches. */
function hasOption(args: readonly string[], letters: string, longs: readonly string[] = []): boolean {
  return args.some(arg =>
    (isShortCluster(arg) && [...arg.slice(1)].some(ch => letters.includes(ch))) ||
    longs.some(long => isLongOption(arg, long)));
}

/** Operands: words that are not options. A lone `-` is an operand (standard input, or a file for GNU tools). */
const positionals = (args: readonly string[]) => args.filter(arg => arg === '-' || !arg.startsWith('-'));

/** Script arguments for sed/awk: values of -e/--expression, else the first positional. */
function scriptArguments(args: readonly string[], expressionLetter: string | undefined, valueLetters: string): string[] {
  const scripts: string[] = [];
  let first: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') { first ??= args[i + 1]; break; }
    if (expressionLetter && (isLongOption(arg, '--expression') || isLongOption(arg, '--source'))) {
      if (arg.includes('=')) scripts.push(arg.slice(arg.indexOf('=') + 1));
      else if (args[i + 1] !== undefined) scripts.push(args[++i]);
      continue;
    }
    // `sed --line-length 5 'w /x'`: the value is a separate word, not the script.
    if (expressionLetter && isLongOption(arg, '--line-length') && !arg.includes('=')) { i++; continue; }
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

/**
 * Walks a sed script the way sed parses it (addresses, `!`, commands, the
 * delimited parts of `s` and `y`, labels and text arguments) and reports
 * whether it uses `w`, `W` or `e`, or the `w`/`e` flags of `s`. sed accepts
 * `1w/sdcard/x` with no space, so a pattern over the raw text cannot tell
 * `s/we/x/` from `s/a/b/w/x`. Anything it does not understand counts as a
 * side effect.
 */
function sedHasSideEffects(script: string): boolean {
  let i = 0;
  const at = (k = i) => script[k] ?? '';
  const skipSpaces = () => { while (at() === ' ' || at() === '\t') i++; };
  /** Moves past text ending at `delim` (backslash escapes it); false when it is unterminated. */
  const delimited = (delim: string): boolean => {
    for (; i < script.length; i++) {
      if (at() === '\\') { i++; continue; }
      if (at() === delim) { i++; return true; }
    }
    return false;
  };
  const toLineEnd = () => {
    // Text arguments (a, i, c) continue onto the next line after a trailing backslash.
    while (i < script.length && at() !== '\n') i += at() === '\\' ? 2 : 1;
  };
  const address = (): boolean => {
    const c = at();
    if (c === '/') { i++; if (!delimited('/')) return false; }
    else if (c === '\\') { const d = at(i + 1); i += 2; if (!d || !delimited(d)) return false; }
    else if (c === '$') i++;
    else if (/\d/.test(c)) while (/[\d~]/.test(at())) i++;
    else return true;
    while (at() === 'I' || at() === 'M') i++;
    return true;
  };

  for (;;) {
    while (/[\s;]/.test(at())) i++;
    if (i >= script.length) return false;
    if (!address()) return true;
    skipSpaces();
    if (at() === ',') {
      i++;
      skipSpaces();
      if (at() === '+' || at() === '~') { i++; while (/\d/.test(at())) i++; } else if (!address()) return true;
      skipSpaces();
    }
    while (at() === '!') { i++; skipSpaces(); }
    const command = at();
    i++;
    if ('{}=dDgGhHnNpPxzF'.includes(command)) continue;
    if ('lqQL'.includes(command)) { skipSpaces(); while (/\d/.test(at())) i++; continue; }
    if (':btTv'.includes(command)) { while (i < script.length && !/[;\n]/.test(at())) i++; continue; }
    if ('#aicrR'.includes(command)) { toLineEnd(); continue; } // r/R read a file: harmless
    if (command === 'y' || command === 's') {
      const delim = at();
      i++;
      if (!delim || delim === '\n' || delim === '\\' || !delimited(delim) || !delimited(delim)) return true;
      if (command === 's') {
        for (; i < script.length && !/[;\n}]/.test(at()); i++) if (at() === 'w' || at() === 'e') return true;
      }
      continue;
    }
    return true; // w, W, e, or anything unrecognised
  }
}

/** Removes the contents of awk string literals, so a `;` or `}` inside one cannot hide what follows. */
const stripAwkStrings = (program: string) => program.replace(/"(?:[^"\\\n]|\\.)*"/g, '""');

const FIND_ACTIONS = new Set(['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls']);
/**
 * `ip` is read-only only as `ip [options] OBJECT [show|list|lst|get …]`.
 * iproute2 accepts any prefix of a verb and checks write verbs first (`ip
 * link s` is `set`), so a verb counts as read-only only when it is at least
 * two letters long and a prefix of a read verb. Options outside this list
 * (`-batch`, `-force`) refuse.
 */
const IP_READ_VERBS = ['show', 'list', 'lst', 'get'];
const IP_OPTIONS = new Set([
  '-4', '-6', '-0', '-B', '-M', '-s', '-stats', '-statistics', '-d', '-details', '-o', '-oneline', '-br', '-brief', '-c', '-color',
  '-j', '-json', '-p', '-pretty', '-h', '-human', '-human-readable', '-iec', '-t', '-timestamp', '-ts', '-tshort', '-N', '-numeric', '-a', '-all'
]);
const IP_VALUE_OPTIONS = new Set(['-f', '-family', '-n', '-netns']);
function ipChange(args: readonly string[]): string | undefined {
  let i = 0;
  for (; i < args.length && args[i].startsWith('-'); i++) {
    const option = args[i].replace(/^--/, '-').split('=')[0];
    if (IP_VALUE_OPTIONS.has(option)) { i++; continue; }
    if (!IP_OPTIONS.has(option)) return `\`ip ${args[i]}\` may run a batch file or force changes`;
  }
  const verb = args[i + 1];
  if (verb === undefined || (verb.length >= 2 && IP_READ_VERBS.some(read => read.startsWith(verb)))) return undefined;
  return `\`ip ${args[i]} ${verb}\` may change network configuration`;
}
// dumpsys forwards its arguments to the service, and several services accept commands (e.g. `dumpsys battery set level 5`).
const DUMPSYS_COMMANDS = new Set([
  'set', 'unplug', 'reset', '--reset', 'enable', 'disable', 'step', 'light-step', 'force-idle', 'force-inactive', 'unforce',
  'whitelist', 'tempwhitelist', 'except-idle-whitelist', 'sys-whitelist', '--write', 'clear', 'kill', 'start', 'stop',
  // batterystats and procstats dump arguments that reset, enable or commit state.
  '--reset-all', '--enable', '--disable', '--new-daily', '--commit', '--clear', '--start-testing', '--stop-testing'
]);
// Tested on the program with its string literals emptied. Any `>` after a print may be a redirection.
const AWK_SIDE_EFFECTS: [RegExp, string][] = [
  [/\bsystem\s*\(/, 'runs commands with system()'],
  [/(?:^|[^|])\|(?!\|)/, 'pipes to or from a command'],
  [/\bprintf?\b[\s\S]*>/, 'redirects output to a file']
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
    return sedHasSideEffects(scriptArguments(args, 'e', 'l').join('\n')) ? 'The `sed` script may write files or run commands' : undefined;
  },
  awk: args => {
    if (hasOption(args, 'f', ['--file'])) return '`awk -f` runs a program that cannot be inspected';
    const program = stripAwkStrings(scriptArguments(args, undefined, 'vF')[0] ?? '');
    const effect = AWK_SIDE_EFFECTS.find(([pattern]) => pattern.test(program));
    return effect ? `The \`awk\` program ${effect[1]}` : undefined;
  },
  sort: args => hasOption(args, 'o', ['--output']) ? '`sort -o` writes a file' : undefined,
  uniq: args => positionals(args).length > 1 ? '`uniq` writes its second file argument' : undefined,
  logcat: args => hasOption(args, 'cfGP', ['--clear', '--file', '--buffer-size=', '--prune=']) ? '`logcat -c/-f/-G/-P` clears logs, writes files or changes buffers' : undefined,
  dmesg: args => hasOption(args, 'cCnDE', ['--clear', '--read-clear', '--console-off', '--console-on', '--console-level']) ? '`dmesg` with these options clears or reconfigures the kernel log' : undefined,
  screencap: args => positionals(args).length ? '`screencap <file>` writes a file' : undefined,
  date: args => hasOption(args, 's', ['--set']) || positionals(args).some(arg => !arg.startsWith('+')) ? '`date` may set the clock' : undefined,
  ip: ipChange,
  // `ifconfig [-aS] [INTERFACE [ACTION…]]`: every word after the interface is an action, including `-arp` or `-promisc`.
  ifconfig: args => {
    const iface = args.findIndex(arg => !arg.startsWith('-'));
    return iface !== -1 && iface < args.length - 1 ? '`ifconfig` with arguments changes an interface' : undefined;
  },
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
  else if (rule !== readOnly && command.wildcardOption) reasons.add(`An unquoted wildcard passed to \`${tool}\` may expand to an option; quote it`);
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
 * `rm` with a recursive option (in any order or spelling) aimed at the root
 * however its path is spelled: `/`, `//`, `/.`, `/..`, `/../..`, `/*`. Scans the raw text too, so it also catches the command when it is
 * wrapped in a quoted string for `sh -c` or `su -c`.
 */
const RM_ROOT = /\brm((?:\s+-{1,2}[\w-]*)+)\s+["']?\/[/.]*\*?["']?(?=\s|$|[;&|)'"])/g;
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
