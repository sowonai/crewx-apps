// The only git calls of the App. The App process has no PATH and no HOME, so git is found at fixed absolute places. Every
// call is an argument array without a shell and never takes an optional lock, so a commit running in the same worktree is
// not disturbed. One action has one runner: it bounds how many run at once, how long each may take, and when all must end.

import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';

export const GIT_TIMEOUT_MS = 5_000;
export const GIT_MAX_CONCURRENT = 6;
/** The Host kills an action at 15 s. git stops early enough that the answer is out within 10 s of the start. */
export const GIT_ACTION_BUDGET_MS = 8_500;
const GIT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

export const GIT_CANDIDATES: readonly string[] = process.platform === 'win32'
  ? ['C:\\Program Files\\Git\\cmd\\git.exe', 'C:\\Program Files (x86)\\Git\\cmd\\git.exe']
  : ['/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git'];

export class GitError extends Error {
  constructor(readonly reason: 'unavailable' | 'failed') {
    super(`git ${reason}`);
    this.name = 'GitError';
  }
}

export interface GitOutput {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface GitRunner {
  run(cwd: string, args: readonly string[], config?: GitConfig): Promise<GitOutput>;
  text(cwd: string, args: readonly string[], config?: GitConfig): Promise<string>;
  /** Whether the git found reads `GIT_CONFIG_COUNT`, without which `config` is silently ignored. */
  takesConfig(): Promise<boolean>;
}

/** Settings of one call that win over every config file, as `[key, value]`. Unlike `-c`, a key may hold `=`. */
export type GitConfig = ReadonlyArray<readonly [string, string]>;

/** The environment of one git call: nothing inherited may point git at another repository or ask a person anything. */
function gitEnvironment(config: GitConfig = []): NodeJS.ProcessEnv {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const settings: Record<string, string> = config.length ? { GIT_CONFIG_COUNT: String(config.length) } : {};
  config.forEach(([name, value], index) => {
    settings[`GIT_CONFIG_KEY_${index}`] = name;
    settings[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return { ...environment, ...settings, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' };
}

function execute(binary: string, cwd: string, args: readonly string[], timeoutMs: number, config?: GitConfig): Promise<GitOutput> {
  return new Promise<GitOutput>((done, fail) => {
    const child = spawn(binary, [...args], {
      cwd, env: gitEnvironment(config), shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    const stdout: Uint8Array[] = [];
    let stderr = '';
    let bytes = 0;
    let settled = false;
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      finish();
    };
    const abort = (): void => settle(() => {
      child.kill('SIGKILL');
      child.stdout.destroy();
      child.stderr.destroy();
      fail(new GitError('failed'));
    });
    const timer = setTimeout(abort, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > GIT_MAX_OUTPUT_BYTES) abort();
      else stdout.push(new Uint8Array(chunk));
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4_096) stderr += chunk.toString('utf8');
    });
    child.on('error', () => settle(() => fail(new GitError('failed'))));
    child.on('close', (code) => settle(() => {
      if (code === null) fail(new GitError('failed'));
      else done({ code, stdout: Buffer.concat(stdout).toString('utf8'), stderr });
    }));
  });
}

async function findGit(candidates: readonly string[]): Promise<{ path: string; version: string }> {
  for (const candidate of candidates) {
    const info = await stat(candidate).catch(() => null);
    if (!info?.isFile()) continue;
    // Without the developer tools, macOS' /usr/bin/git only opens an install dialog. It is not run in that case.
    if (process.platform === 'darwin' && candidate === '/usr/bin/git') {
      const tools = await execute('/usr/bin/xcode-select', '/', ['-p'], 1_000).catch(() => null);
      if (tools?.code !== 0) continue;
    }
    const version = await execute(candidate, '/', ['--version'], 2_000).catch(() => null);
    if (version?.code === 0) return { path: candidate, version: version.stdout };
  }
  throw new GitError('unavailable');
}

export function createGitRunner(options: {
  candidates?: readonly string[];
  budgetMs?: number;
} = {}): GitRunner {
  const deadline = Date.now() + (options.budgetMs ?? GIT_ACTION_BUDGET_MS);
  const waiting: Array<() => void> = [];
  let running = 0;
  let binary: ReturnType<typeof findGit> | undefined;
  const found = (): ReturnType<typeof findGit> => (binary ??= findGit(options.candidates ?? GIT_CANDIDATES));

  async function run(cwd: string, args: readonly string[], config?: GitConfig): Promise<GitOutput> {
    const { path } = await found();
    if (running >= GIT_MAX_CONCURRENT) await new Promise<void>((ready) => waiting.push(ready));
    else running += 1;
    try {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new GitError('failed');
      return await execute(path, cwd, ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args],
        Math.min(GIT_TIMEOUT_MS, remaining), config);
    } finally {
      // The slot passes straight to the next waiter, so no newcomer can take it in between.
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  }

  return {
    run,
    async takesConfig() {
      const [, major, minor] = /(\d+)\.(\d+)/u.exec((await found()).version) ?? [];
      return Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 31);
    },
    async text(cwd, args, config) {
      const result = await run(cwd, args, config);
      if (result.code !== 0) throw new GitError('failed');
      return result.stdout;
    },
  };
}
