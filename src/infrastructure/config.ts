import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface AppConfig {
  adbPath: string;
  fastbootPath: string;
  scrcpyPath: string;
  dataDir: string;
  jobsDir: string;
  auditFile: string;
  /** read-only refuses every operation that changes the device or the PC. */
  policy: 'read-only' | 'standard';
  /** Problems with the environment worth telling the user about at startup. */
  warnings: string[];
}

type Env = Record<string, string | undefined>;

/** Where Android Studio installs the SDK by default on each platform. */
function defaultSdkRoot(platform: NodeJS.Platform, home: string, localAppData: string): string {
  if (platform === 'win32') return path.win32.join(localAppData, 'Android', 'Sdk');
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Android', 'sdk');
  return path.posix.join(home, 'Android', 'Sdk');
}

/** Per-user application data, following each platform's convention. */
function defaultDataDir(env: Env, platform: NodeJS.Platform, home: string, localAppData: string, exists: (p: string) => boolean): string {
  if (platform === 'win32') return path.win32.join(localAppData, 'androidctl');
  // Earlier versions used the Windows layout everywhere (~/AppData/Local/androidctl); keep using it if it exists.
  const legacy = path.posix.join(home, 'AppData', 'Local', 'androidctl');
  if (exists(legacy)) return legacy;
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Application Support', 'androidctl');
  return path.posix.join(env.XDG_DATA_HOME || path.posix.join(home, '.local', 'share'), 'androidctl');
}

/**
 * Everything environment-dependent is passed in (including the file-existence
 * check), so every platform can be tested from any platform.
 *
 * adb and fastboot are looked up in this order: ANDROIDCTL_<TOOL>_PATH, then
 * platform-tools under ANDROID_SDK_ROOT, ANDROID_HOME and the platform's
 * default SDK folder (the first that contains the tool), and finally the bare
 * name, which the operating system resolves through PATH.
 */
export function loadConfig(
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
  exists: (p: string) => boolean = fs.existsSync
): AppConfig {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const localAppData = env.LOCALAPPDATA || pathApi.join(home, 'AppData', 'Local');
  const sdkRoots = [env.ANDROID_SDK_ROOT, env.ANDROID_HOME, defaultSdkRoot(platform, home, localAppData)].filter((r): r is string => Boolean(r));
  const tool = (name: string) => {
    const override = env[`ANDROIDCTL_${name.toUpperCase()}_PATH`];
    if (override) return override;
    const file = platform === 'win32' ? `${name}.exe` : name;
    return sdkRoots.map(root => pathApi.join(root, 'platform-tools', file)).find(exists) ?? name;
  };
  const dataDir = env.ANDROIDCTL_DATA_DIR || defaultDataDir(env, platform, home, localAppData, exists);

  const warnings: string[] = [];
  const policySetting = env.ANDROIDCTL_POLICY?.trim() ?? '';
  // Fail closed: a typo such as "readonly" must not silently allow every write.
  const policy = policySetting === '' || policySetting === 'standard' ? 'standard' : 'read-only';
  if (policySetting !== '' && policySetting !== 'standard' && policySetting !== 'read-only') {
    warnings.push(`ANDROIDCTL_POLICY="${policySetting}" is not "standard" or "read-only"; using read-only until it is fixed`);
  }

  return {
    adbPath: tool('adb'),
    fastbootPath: tool('fastboot'),
    scrcpyPath: env.ANDROIDCTL_SCRCPY_PATH || env.SCRCPY_PATH || 'scrcpy',
    dataDir,
    jobsDir: pathApi.join(dataDir, 'jobs'),
    auditFile: pathApi.join(dataDir, 'audit.jsonl'),
    policy,
    warnings
  };
}
