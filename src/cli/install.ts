// SPDX-License-Identifier: MIT
// © 2026 Hannes Stauss (scalarion@nimblescape.com)
// Licensed under the MIT License. See LICENSE in the repository root for details.

// The global install of TypeScript, when ts finds none (typescript.ts), and `ts install`. The default version is the
// TypeScript of the newest stable VS Code, so that ts outside VS Code reports the same errors as the editor: ts reads
// the newest version of VS Code from update.code.visualstudio.com and the TypeScript of that version from the lock file
// of its extensions on GitHub (vscodeLockTypeScript). Offline, the default is the TypeScript that VS Code shipped when
// this release of ts was built (BUNDLED_TYPESCRIPT). In a terminal, ts lists every version of npm from TypeScript 6 on,
// without the nightly builds, newest first, and the user selects one with the arrow keys; the default is selected
// first. A global TypeScript that is too old for ts (below TypeScript 6) gets the same list, after the question whether
// to upgrade it, and so does `ts install` outside a project or `ts install --global`; without a terminal, `ts install`
// installs the default, and runs no npm when the global TypeScript has it already (planGlobal).
// `ts install --global --dry-run` prints what that install without a terminal would do, and installs nothing.

import { askChoice, askYesNo, canAsk } from './ask.ts';
import { runNpm } from './npm.ts';
import { globalTypeScript, MINIMUM_MAJOR, type TypeScriptInstall } from './typescript.ts';

/** The TypeScript of the newest stable VS Code when this release was built; esbuild sets it from package.json. */
declare const BUNDLED_TYPESCRIPT: string;

/** The time that one request may take; ts falls back to BUNDLED_TYPESCRIPT after it. */
const TIMEOUT = 4000;

/** The exit code of `ts install --global --dry-run` when npm would install a version (0: the global TypeScript stays). */
export const WOULD_INSTALL = 100;

async function fetchOk(url: string, headers: Record<string, string> = {}): Promise<Response> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT) });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response;
}

async function fetchJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  return (await fetchOk(url, headers)).json();
}

async function fetchText(url: string): Promise<string> {
  return (await fetchOk(url)).text();
}

/**
 * True for a version that ts may install: a release, beta or release candidate of TypeScript 6 or newer. The default
 * comes from the network and goes to npm install as typescript@<version>, where npm would also take a tag, a range or
 * the address of a package; this check keeps it to a version.
 */
export function isOfferedVersion(version: unknown): version is string {
  return typeof version === 'string' && /^\d+\.\d+\.\d+(-(beta|rc)(\.\d+)?)?$/.test(version) && parts(version)[0] >= MINIMUM_MAJOR;
}

/**
 * The TypeScript in a lock file of pnpm: the version of `typescript` among the dependencies of the importer `name`, a
 * folder of the workspace relative to the lock file. pnpm writes these lines (here for the importer `.`):
 *
 *   importers:
 *
 *     .:
 *       dependencies:
 *         typescript:
 *           specifier: ^6.0.3
 *           version: 6.0.3
 *
 * ts reads only the indentation of these lines, without a YAML parser; isOfferedVersion checks the result. A file can
 * hold several documents (pnpm writes the lock of its own version first); each of them can have importers.
 */
export function pnpmLockTypeScript(lock: string, name: string): string | undefined {
  let [section, importer, dependency] = ['', '', ''];
  for (const line of lock.split(/\r?\n/)) {
    const text = line.trim();
    if (text === '' || text.startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) [section, importer, dependency] = [text, '', ''];
    else if (indent === 2) [importer, dependency] = [text, ''];
    else if (indent === 4) dependency = '';
    else if (indent === 6) dependency = text;
    else if (indent === 8 && section === 'importers:' && importer === `${name}:` && dependency === 'typescript:') {
      // A version can carry the versions of its peer dependencies in parentheses, and quotes.
      const version = /^version:\s*['"]?([^'"\s(]+)/.exec(text)?.[1];
      if (version !== undefined) return version;
    }
  }
  return undefined;
}

/** The TypeScript in the lock file of npm (extensions/package-lock.json). */
export function npmLockTypeScript(lock: unknown): unknown {
  return (lock as { packages?: Record<string, { version?: unknown }> } | null)?.packages?.['node_modules/typescript']?.version;
}

/**
 * The TypeScript of the extensions of VS Code at a tag or branch of its repository on GitHub; undefined when no lock
 * file names one. The lock file of the extensions has three forms, from the newest to the oldest: the importer
 * `extensions` in pnpm-lock.yaml of the whole repository, the importer `.` in extensions/pnpm-lock.yaml (VS Code 1.146),
 * and extensions/package-lock.json of npm (VS Code 1.145 and older). ts asks for the three files at the same time and
 * takes the newest form that names a version.
 */
export async function vscodeLockTypeScript(ref: string): Promise<string | undefined> {
  const files = `https://raw.githubusercontent.com/microsoft/vscode/${ref}`;
  const found = await Promise.allSettled([
    fetchText(`${files}/pnpm-lock.yaml`).then((lock) => pnpmLockTypeScript(lock, 'extensions')),
    fetchText(`${files}/extensions/pnpm-lock.yaml`).then((lock) => pnpmLockTypeScript(lock, '.')),
    fetchJson(`${files}/extensions/package-lock.json`).then(npmLockTypeScript),
  ]);
  return found.map((result) => (result.status === 'fulfilled' ? result.value : undefined)).find(isOfferedVersion);
}

/** The TypeScript of the newest stable VS Code, and that version of VS Code; undefined offline. */
export async function vscodeTypeScript(): Promise<{ typescript: string; vscode: string } | undefined> {
  try {
    const releases = await fetchJson('https://update.code.visualstudio.com/api/releases/stable');
    // The version of VS Code names a tag in the address of the next requests.
    const vscode = Array.isArray(releases) && typeof releases[0] === 'string' && /^\d+\.\d+\.\d+$/.test(releases[0]) ? releases[0] : undefined;
    if (!vscode) return undefined;
    const typescript = await vscodeLockTypeScript(vscode);
    return typescript === undefined ? undefined : { typescript, vscode };
  } catch {
    return undefined;
  }
}

/** The parts of a version for sorting: major, minor, patch, and the pre-release ('' for a release, which sorts last). */
function parts(version: string): [number, number, number, string] {
  const [core, pre = ''] = version.split('-', 2);
  const [major = 0, minor = 0, patch = 0] = core.split('.').map(Number);
  return [major, minor, patch, pre];
}

export function compareVersions(a: string, b: string): number {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (x[i] as number) - (y[i] as number);
  if (x[3] === y[3]) return 0;
  if (x[3] === '') return 1;
  if (y[3] === '') return -1;
  return x[3] < y[3] ? -1 : 1;
}

/** The versions that ts offers: TypeScript 6 and newer, releases, betas and release candidates, oldest first. */
export function offeredVersions(all: readonly string[]): string[] {
  return all.filter(isOfferedVersion).sort(compareVersions);
}

/** The versions of TypeScript on npm; undefined offline. */
async function npmVersions(): Promise<string[] | undefined> {
  try {
    // The short form of the package document (the one npm install reads) has the versions too.
    const document = (await fetchJson('https://registry.npmjs.org/typescript', {
      accept: 'application/vnd.npm.install-v1+json',
    })) as { versions?: Record<string, unknown> };
    return document.versions ? Object.keys(document.versions) : undefined;
  } catch {
    return undefined;
  }
}

/** The default version, the text that explains it, and whether it comes from the network (else BUNDLED_TYPESCRIPT). */
export interface DefaultVersion {
  readonly version: string;
  readonly reason: string;
  readonly online: boolean;
}

/** The default version and the text that explains it. */
export async function defaultVersion(): Promise<DefaultVersion> {
  const online = await vscodeTypeScript();
  return online
    ? { version: online.typescript, reason: `the TypeScript of VS Code ${online.vscode}`, online: true }
    : { version: BUNDLED_TYPESCRIPT, reason: 'the TypeScript of VS Code when this ts was built; offline', online: false };
}

/** What `ts install --global` does without a terminal. */
export interface GlobalPlan {
  /** True when npm installs `version`; false when the global TypeScript stays as it is. */
  readonly install: boolean;
  /** The version of the global TypeScript after `ts install --global`. */
  readonly version: string;
  /** Why that version. */
  readonly reason: string;
  /** The version of the global TypeScript before it; undefined when there is none. */
  readonly installed: string | undefined;
}

/**
 * The decision of `ts install --global` without a terminal: npm installs the default version, unless the global
 * TypeScript has that version already. When ts could not read the TypeScript of VS Code, a global TypeScript that is
 * newer than BUNDLED_TYPESCRIPT stays too: a failed request must not install an older TypeScript.
 */
export function planGlobal(fallback: DefaultVersion, installed: TypeScriptInstall | undefined): GlobalPlan {
  if (installed?.version === fallback.version) return { install: false, version: fallback.version, reason: fallback.reason, installed: installed.version };
  if (!fallback.online && installed && installed.major >= MINIMUM_MAJOR && compareVersions(installed.version, fallback.version) > 0) {
    return { install: false, version: installed.version, reason: `newer than ${fallback.version}, ${fallback.reason}`, installed: installed.version };
  }
  return { install: true, version: fallback.version, reason: fallback.reason, installed: installed?.version };
}

/**
 * The plan of `ts install --global` without a terminal. The requests start before the search of the global
 * TypeScript, which may wait some 100 ms for `npm root --global`.
 */
async function globalPlan(): Promise<GlobalPlan> {
  const fallback = defaultVersion();
  const installed = globalTypeScript();
  return planGlobal(await fallback, installed);
}

/**
 * The line of `ts install --global --dry-run`: `install` or `current`, the version of the global TypeScript after
 * `ts install --global`, the version before it (`none` without one), and in brackets why that version.
 */
export function planLine(plan: GlobalPlan): string {
  return `${plan.install ? 'install' : 'current'} ${plan.version} ${plan.installed || 'none'} (${plan.reason})`;
}

/**
 * `ts install --global --dry-run`: prints what `ts install --global` without a terminal would do, in a terminal too,
 * and installs nothing. The exit code is 0 when the global TypeScript stays, WOULD_INSTALL when npm would install.
 */
export async function dryRunInstall(): Promise<number> {
  const plan = await globalPlan();
  console.log(planLine(plan));
  return plan.install ? WOULD_INSTALL : 0;
}

/** The command that installs a version globally. */
export const installCommand = (version: string): string => `npm install --global typescript@${version}`;

/** Runs the global install of a version with npm; true when it worked. */
export function install(version: string): boolean {
  console.log(`> ${installCommand(version)}`);
  return runNpm(['install', '--global', `typescript@${version}`]) === 0;
}

/** The entries of the list: the offered versions and the default, newest first; the default says why it is the default. */
export function versionChoices(
  offered: readonly string[],
  fallback: { version: string; reason: string },
): { versions: string[]; labels: string[]; initial: number } {
  const versions = [...new Set([...offered, fallback.version])].sort(compareVersions).reverse();
  const labels = versions.map((version) => (version === fallback.version ? `${version} (recommended: ${fallback.reason})` : version));
  return { versions, labels, initial: versions.indexOf(fallback.version) };
}

/**
 * The default version and the offered versions for the list. The requests of the default (the version of VS Code, then
 * its lock files at the same time) and the request to npm run at the same time, so a slow network makes the list
 * wait for two timeouts at most, not for four.
 */
export async function listVersions(): Promise<{ fallback: { version: string; reason: string }; offered: string[] }> {
  const [fallback, all] = await Promise.all([defaultVersion(), npmVersions()]);
  return { fallback, offered: offeredVersions(all ?? []) };
}

/** Shows the list of versions; returns the chosen one (undefined after Esc) and the default. */
async function chooseVersion(): Promise<{ version: string | undefined; fallback: { version: string; reason: string } }> {
  const { fallback, offered } = await listVersions();
  const { versions, labels, initial } = versionChoices(offered, fallback);
  const chosen = askChoice('Which version shall npm install globally?', labels, initial);
  return { version: chosen === undefined ? undefined : versions[chosen], fallback };
}

/** Prints how to install TypeScript, for a terminal without a question and after a cancelled question. */
function printInstallCommand(version: string): void {
  console.error(`Install it with: ${installCommand(version)}`);
  console.error('or with: ts install --global');
}

/**
 * ts found no TypeScript: lets the user select the version to install from a list and installs it. Without a terminal,
 * prints the command and returns false, without a request to the network: the command names the TypeScript of VS Code
 * when this ts was built, and `ts install --global` installs the newest one.
 */
export async function offerInstall(): Promise<boolean> {
  if (!canAsk()) {
    console.error(`ts needs TypeScript ${MINIMUM_MAJOR} or newer, and none is installed.`);
    printInstallCommand(BUNDLED_TYPESCRIPT);
    return false;
  }
  console.log(`ts needs TypeScript ${MINIMUM_MAJOR} or newer, and none is installed.`);
  const { version, fallback } = await chooseVersion();
  if (version === undefined) {
    printInstallCommand(fallback.version);
    return false;
  }
  return install(version);
}

/**
 * `ts install` outside a project, and `ts install --global`: in a terminal, lets the user select the version from
 * the list and installs it; without a terminal, installs the default without a question, or runs no npm when the
 * global TypeScript stays (planGlobal). True when npm installed a version or the global TypeScript stays.
 */
export async function installTypeScript(): Promise<boolean> {
  if (!canAsk()) {
    const plan = await globalPlan();
    if (!plan.install) {
      console.log(`TypeScript ${plan.version} is installed globally: ${plan.reason}.`);
      return true;
    }
    console.log(`TypeScript ${plan.version}: ${plan.reason}.`);
    return install(plan.version);
  }
  const { version } = await chooseVersion();
  return version !== undefined && install(version);
}

/**
 * The global TypeScript is too old for ts (below TypeScript 6): in a terminal, asks whether to upgrade it and installs
 * the version that the user selects in the list. True when npm installed a version. Without a terminal, and for the
 * TypeScript of a project or of VS Code, ts asks nothing.
 */
export async function offerUpgrade(found: TypeScriptInstall): Promise<boolean> {
  if (found.source !== 'global' || found.major >= MINIMUM_MAJOR || !canAsk()) return false;
  if (askYesNo('Upgrade the global TypeScript now?')) {
    const { version } = await chooseVersion();
    if (version !== undefined) return install(version);
  }
  console.error('Upgrade it later with: ts install --global');
  return false;
}
