import fs from 'node:fs/promises';
import path from 'node:path';
import type { EnvironmentProbe } from '../application/ports.js';
import type { AppConfig } from './config.js';

type Env = Record<string, string | undefined>;

/**
 * Reads the PC side of the environment for `doctor`. Nothing here creates,
 * writes or deletes anything: the data folder is checked with `access`, on
 * the folder itself or, when it does not exist yet, on the nearest existing
 * parent (the folder is created there on first use).
 */
export class NodeEnvironmentProbe implements EnvironmentProbe {
  constructor(
    private readonly config: Pick<AppConfig, 'dataDir' | 'warnings'>,
    private readonly env: Env = process.env,
    private readonly runtime: { platform: string; version: string } = { platform: process.platform, version: process.version }
  ) {}

  platform(): string { return this.runtime.platform; }
  nodeVersion(): string { return this.runtime.version; }
  configWarnings(): string[] { return [...this.config.warnings]; }

  backupSecretLength(): number | undefined {
    const secret = this.env.ANDROIDCTL_BACKUP_SECRET;
    return secret ? secret.length : undefined;
  }

  async dataDir(): Promise<{ path: string; writable: boolean; detail?: string }> {
    const target = path.resolve(this.config.dataDir);
    let candidate = target;
    for (;;) {
      const stat = await fs.stat(candidate).catch((error: NodeJS.ErrnoException) => error);
      if (!(stat instanceof Error)) {
        if (!stat.isDirectory()) return { path: target, writable: false, detail: `${candidate} is not a folder` };
        try {
          await fs.access(candidate, fs.constants.W_OK | fs.constants.X_OK);
          return { path: target, writable: true };
        } catch (error) {
          return { path: target, writable: false, detail: `${candidate}: ${(error as NodeJS.ErrnoException).code ?? 'not writable'}` };
        }
      }
      if (stat.code !== 'ENOENT' && stat.code !== 'ENOTDIR') return { path: target, writable: false, detail: `${candidate}: ${stat.code}` };
      const parent = path.dirname(candidate);
      if (parent === candidate) return { path: target, writable: false, detail: 'no existing parent folder' };
      candidate = parent;
    }
  }
}
