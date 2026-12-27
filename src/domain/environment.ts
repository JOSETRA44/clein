import type { Device } from './device.js';
import { sortFindings, type Finding } from './findings.js';

/**
 * What `doctor` concludes from the facts it gathered. Pure: every fact is
 * collected elsewhere without changing the PC or the phone, so each broken
 * environment can be tested here without one.
 *
 * Every finding carries a `recommendation`, shown as "Fix:". A critical
 * finding means androidctl cannot work with a phone until it is fixed;
 * `ready` is false and the CLI exits non-zero. Warnings and info never block.
 */

/** Matches `engines.node` in package.json (a test keeps the two in step). */
export const MIN_NODE_MAJOR = 22;
/** `adb pair` (wireless debugging, Android 11+) exists since platform-tools 30.0.0. */
export const MIN_PAIR_PLATFORM_TOOLS = 30;

export interface ToolFact {
  name: string;
  path: string;
  /** ok: ran and exited 0; missing: the executable was not found; failed: it exists but did not run correctly. */
  state: 'ok' | 'missing' | 'failed';
  version?: string;
  detail?: string;
}

export interface EnvironmentFacts {
  platform: string;
  nodeVersion: string;
  tools: ToolFact[];
  /** Absent when adb could not be asked (missing or failing). */
  devices?: Device[];
  /** Why `adb devices` failed, when adb itself runs. */
  deviceListError?: string;
  dataDir: { path: string; writable: boolean; detail?: string };
  configWarnings: string[];
  /** Only judged when set: an unset secret just means backups need one. */
  backupSecret: 'unset' | 'too_short' | 'ok';
  minSecretLength: number;
}

export interface EnvironmentDiagnosis {
  ready: boolean;
  findings: Finding[];
}

const install = {
  platformTools: (platform: string, linuxPackage = 'adb') =>
    platform === 'win32' ? '`winget install --exact Google.PlatformTools`'
      : platform === 'darwin' ? '`brew install --cask android-platform-tools`'
        : `\`sudo apt install ${linuxPackage}\` on Debian/Ubuntu, or the platform-tools zip from developer.android.com`,
  scrcpy: (platform: string) =>
    platform === 'win32' ? '`winget install --exact Genymobile.scrcpy`'
      : platform === 'darwin' ? '`brew install scrcpy`'
        : '`sudo apt install scrcpy` (Debian/Ubuntu)',
  node: (platform: string) =>
    platform === 'win32' ? '`winget install --exact OpenJS.NodeJS.LTS`' : 'the LTS release from nodejs.org (or your package manager)'
};

const majorOf = (version: string | undefined) => {
  const match = /^v?(\d+)\./.exec(version ?? '');
  return match ? Number(match[1]) : undefined;
};

export function diagnoseEnvironment(facts: EnvironmentFacts): EnvironmentDiagnosis {
  const findings: Finding[] = [];
  const add = (finding: Finding & { recommendation: string }) => findings.push(finding);
  const { platform } = facts;

  const nodeMajor = majorOf(facts.nodeVersion);
  if (nodeMajor !== undefined && nodeMajor < MIN_NODE_MAJOR) {
    add({ severity: 'critical', code: 'NODE_TOO_OLD', message: `Node.js ${facts.nodeVersion} is older than the required ${MIN_NODE_MAJOR}`, recommendation: `Install Node.js ${MIN_NODE_MAJOR} or newer with ${install.node(platform)}, then run \`npm ci\` and \`npm run build\` again` });
  }

  const adb = facts.tools.find(t => t.name === 'adb');
  if (!adb || adb.state === 'missing') {
    add({ severity: 'critical', code: 'ADB_MISSING', subject: adb?.path, message: 'adb was not found', recommendation: `Install Android SDK platform-tools with ${install.platformTools(platform)}, or set ANDROIDCTL_ADB_PATH to the full path of adb` });
  } else if (adb.state === 'failed') {
    add({ severity: 'critical', code: 'ADB_FAILED', subject: adb.path, message: `adb was found but is not working${adb.detail ? ` (${adb.detail})` : ''}`, recommendation: `Check it with \`"${adb.path}" version\`. Reinstall platform-tools with ${install.platformTools(platform)}, or point ANDROIDCTL_ADB_PATH at a working adb` });
  } else {
    const platformTools = majorOf(adb.version);
    if (platformTools === undefined || platformTools < MIN_PAIR_PLATFORM_TOOLS) {
      add({ severity: 'warning', code: 'ADB_OLD', subject: adb.path, message: `adb ${adb.version ?? '(no platform-tools version)'} predates platform-tools ${MIN_PAIR_PLATFORM_TOOLS}: \`wireless pair\` will not work`, recommendation: `Update platform-tools to ${MIN_PAIR_PLATFORM_TOOLS} or newer. Debian 12 ships 29.0.6: use bookworm-backports or the zip from developer.android.com and set ANDROIDCTL_ADB_PATH. Elsewhere: ${install.platformTools(platform)}` });
    }
  }

  if (adb?.state === 'ok') findings.push(...deviceFindings(facts));

  for (const tool of facts.tools.filter(t => t.name !== 'adb' && t.state !== 'ok')) {
    const why = tool.state === 'failed' ? `${tool.name} was found but is not working${tool.detail ? ` (${tool.detail})` : ''}` : `${tool.name} not found`;
    if (tool.name === 'fastboot') {
      add({ severity: 'info', code: 'OPTIONAL_TOOL_MISSING', subject: 'fastboot', message: `${why}; only needed for phones in the bootloader`, recommendation: `It comes with platform-tools: ${install.platformTools(platform, 'fastboot')}; or set ANDROIDCTL_FASTBOOT_PATH` });
    } else if (tool.name === 'scrcpy') {
      add({ severity: 'info', code: 'OPTIONAL_TOOL_MISSING', subject: 'scrcpy', message: `${why}; only \`mirror\` needs it`, recommendation: `Install it with ${install.scrcpy(platform)}, or set ANDROIDCTL_SCRCPY_PATH` });
    } else {
      add({ severity: 'info', code: 'OPTIONAL_TOOL_MISSING', subject: tool.name, message: why, recommendation: `Install ${tool.name} or set its ANDROIDCTL_*_PATH variable` });
    }
  }

  if (!facts.dataDir.writable) {
    add({ severity: 'warning', code: 'DATA_DIR_NOT_WRITABLE', subject: facts.dataDir.path, message: `The data folder cannot be written${facts.dataDir.detail ? ` (${facts.dataDir.detail})` : ''}: backups cannot record their jobs and the audit log is lost`, recommendation: 'Set ANDROIDCTL_DATA_DIR to a folder you can write, or fix the permissions of this one' });
  }
  for (const warning of facts.configWarnings) {
    add({ severity: 'warning', code: 'CONFIG_WARNING', message: warning, recommendation: /ANDROIDCTL_POLICY/.test(warning) ? 'Set ANDROIDCTL_POLICY to `standard` or `read-only`, or unset it' : 'Correct the setting named in the message' });
  }
  if (facts.backupSecret === 'too_short') {
    add({ severity: 'warning', code: 'BACKUP_SECRET_TOO_SHORT', message: `ANDROIDCTL_BACKUP_SECRET has fewer than ${facts.minSecretLength} characters: \`backup create\` will refuse it`, recommendation: `Use a passphrase of at least ${facts.minSecretLength} characters` });
  }

  const sorted = sortFindings(findings);
  return { ready: !sorted.some(f => f.severity === 'critical'), findings: sorted };
}

function deviceFindings(facts: EnvironmentFacts): Finding[] {
  const out: (Finding & { recommendation: string })[] = [];
  if (facts.deviceListError !== undefined || !facts.devices) {
    out.push({ severity: 'critical', code: 'ADB_SERVER_FAILED', message: `\`adb devices\` failed${facts.deviceListError ? `: ${facts.deviceListError}` : ''}`, recommendation: 'Run `adb kill-server` and then `adb devices`; if another program (Android Studio, a phone suite) runs its own adb on port 5037, close it or point ANDROIDCTL_ADB_PATH at that same adb' });
    return out;
  }
  const devices = facts.devices;
  const usable = devices.filter(d => d.transport === 'adb' && d.state === 'device');
  const blocking = usable.length === 0 ? 'critical' : 'warning';

  if (devices.length === 0) {
    out.push({ severity: 'critical', code: 'NO_DEVICES', message: 'No phone is connected', recommendation: 'Connect it with a data USB cable, enable Settings › Developer options › USB debugging and accept the "Allow USB debugging?" prompt; for Wi-Fi use `androidctl wireless pair <host:port> <code>` and `androidctl wireless connect`' });
  }
  for (const d of devices) {
    switch (d.state) {
      case 'device':
        break;
      case 'unauthorized':
        out.push({ severity: blocking, code: 'DEVICE_UNAUTHORIZED', subject: d.id, message: 'USB debugging is not authorized for this PC', recommendation: 'Unlock the phone and accept "Allow USB debugging?" (tick "Always allow"); if no prompt appears, use Developer options › Revoke USB debugging authorizations, unplug and plug the cable again' });
        break;
      case 'offline':
        out.push({ severity: blocking, code: 'DEVICE_OFFLINE', subject: d.id, message: 'The phone is connected but offline', recommendation: 'Unplug and plug the cable again (try another port or cable); if it stays offline run `adb kill-server` and `adb devices`' });
        break;
      case 'no_permissions':
        out.push({ severity: blocking, code: 'DEVICE_NO_PERMISSIONS', subject: d.id, message: 'This PC user may not open the phone\'s USB device', recommendation: 'Install the udev rules (`sudo apt install android-sdk-platform-tools-common` on Debian/Ubuntu), make sure your user is in the `plugdev` group, then unplug and plug the phone again' });
        break;
      case 'recovery':
      case 'sideload':
      case 'bootloader':
      case 'fastboot':
        out.push({ severity: blocking, code: 'DEVICE_NOT_BOOTED', subject: d.id, message: `The phone is in ${d.state} mode; most commands need it started normally`, recommendation: d.transport === 'fastboot' || d.state === 'bootloader' ? 'Choose "Start" in the bootloader menu, or run `fastboot reboot`' : 'Choose "Reboot system now" in the recovery menu' });
        break;
      default:
        out.push({ severity: blocking, code: 'DEVICE_UNKNOWN_STATE', subject: d.id, message: 'adb reports a state androidctl does not recognise', recommendation: 'Run `adb devices -l` to see the raw state, reconnect the phone and update platform-tools' });
    }
  }
  if (usable.length > 1) {
    out.push({ severity: 'info', code: 'MULTIPLE_DEVICES', message: `${usable.length} phones are ready: commands need to know which one`, recommendation: `Pass \`--device <id>\` (for example \`--device ${usable[0].id}\`)` });
  }
  return out;
}
