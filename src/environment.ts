// SPDX-License-Identifier: MIT
// © 2026 Hannes Stauss (scalarion@nimblescape.com)
// Licensed under the MIT License. See LICENSE in the repository root for details.

// The command ts in VS Code. The package of the extension holds a copy of the npm package @nimblescape/typescript in
// cli/. The extension gives the terminals of VS Code (environmentVariableCollection) and the debug sessions of the
// debug type ts (debugType.ts) what ts needs to work as the editor does:
//
// - PATH ends with a folder of the extension that holds `ts`, a small shell script that starts cli/dist/ts.js with the
//   Node.js of the PATH. It stands at the end, so a global ts (npm install --global @nimblescape/typescript, as the
//   image of the Devspace installs it) comes first and decides the version. On Windows, the folder also holds
//   `ts.cmd`, a batch file that does the same for cmd and PowerShell, which cannot run a shell script; the shell
//   script stays for Git Bash. npm installs a global ts on Windows in the same way.
// - NIMBLESCAPE_TS_TYPESCRIPT names the folder of the TypeScript that VS Code uses: its own, or the folder of the user
//   setting js/ts.tsdk.path (typescript.tsdk before VS Code 1.143). ts takes it when the project pins no TypeScript.
// - NIMBLESCAPE_TS_TYPES names cli/, whose types/ and @types/node the editor plugin uses too, so the editor and ts
//   check with the same types.
// - XDG_DATA_DIRS (bash) and FPATH (zsh) get a folder with the Tab completion scripts of ts (completion.ts).
//
// The terminals that are open when the extension starts get the change after a restart; VS Code shows that on their
// tabs. VS Code keeps the collection for the next start of the window, so its terminals have it from the start.

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { TYPES_VARIABLE } from './cli/compile.ts';
import { completionScript } from './cli/completion.ts';
import { VSCODE_TYPESCRIPT_VARIABLE } from './cli/typescript.ts';

/** The folder of the copy of the npm package in the extension. */
export function cliFolder(context: vscode.ExtensionContext): string {
  return path.join(context.extensionPath, 'cli');
}

/** The script of ts in the extension, which Node.js runs. */
export function tsScript(context: vscode.ExtensionContext): string {
  return path.join(cliFolder(context), 'dist', 'ts.js');
}

/** The end of the real path of the command ts of the npm package @nimblescape/typescript. */
const PACKAGE_SCRIPT = path.join('@nimblescape', 'typescript', 'dist', 'ts.js');

/** The command ts and the folder of its package. */
export interface TsCommand {
  readonly command: string;
  readonly packageFolder: string;
}

/**
 * The command ts that `npm install --global @nimblescape/typescript` put on the PATH of VS Code, if any: a file ts in
 * a folder of the PATH whose real path is the script of the package. Another command named ts, such as the one of
 * moreutils, does not count. On Windows, npm writes no link but the batch file ts.cmd into the folder, and the package
 * into node_modules/ of the same folder.
 */
export function globalTs(environment: NodeJS.ProcessEnv = process.env, platform = process.platform): TsCommand | undefined {
  // process.env of Windows finds the variable Path also as PATH.
  for (const folder of (environment.PATH ?? '').split(platform === 'win32' ? ';' : ':')) {
    if (folder === '') continue;
    if (platform === 'win32') {
      const command = path.join(folder, 'ts.cmd');
      const packageFolder = path.join(folder, 'node_modules', path.dirname(path.dirname(PACKAGE_SCRIPT)));
      if (fs.existsSync(command) && fs.existsSync(path.join(folder, 'node_modules', PACKAGE_SCRIPT))) return { command, packageFolder };
      continue;
    }
    const command = path.join(folder, 'ts');
    try {
      const real = fs.realpathSync(command);
      if (real.endsWith(path.sep + PACKAGE_SCRIPT)) return { command, packageFolder: path.dirname(path.dirname(real)) };
    } catch {
      // No ts in this folder.
    }
  }
  return undefined;
}

/** Where the README explains how Node.js gets on the PATH, for example from a version manager such as fnm. */
export const NODE_HELP = 'https://github.com/nimblescape/typescript-vscode#nodejs-on-the-path';

/**
 * The message of the scripts when the PATH has no node, for example when a version manager such as fnm put node only on
 * the PATH of a shell that ran its setup. It holds no character that cmd or sh reads as syntax.
 */
export const NO_NODE_MESSAGE = `ts: Node.js was not found on the PATH. See ${NODE_HELP}`;

/**
 * The text of the shell script that starts `script` with the Node.js of the PATH. The path stands in single quotes, so
 * the shell reads no character of it as syntax, also not $, ` or " of a folder name. Without node on the PATH, it
 * prints where the README helps, and exits with 127, the code of a shell for a command that it does not find.
 */
export function tsShellScript(script: string): string {
  const quoted = `'${script.replaceAll("'", `'\\''`)}'`;
  return [
    '#!/bin/sh',
    '# ts of the extension nimblescape TypeScript',
    `command -v node >/dev/null 2>&1 || { echo '${NO_NODE_MESSAGE}' >&2; exit 127; }`,
    `exec node ${quoted} "$@"`,
    '',
  ].join('\n');
}

/**
 * The text of the batch file that starts `script` with the Node.js of the PATH, for cmd and PowerShell on Windows. The
 * path stands in double quotes, in which cmd reads no character as syntax but %, which %% keeps; a path of Windows
 * cannot hold ". The exit code of Node.js is the exit code of the batch file. Without node on the PATH, it prints
 * where the README helps, and exits with 9009, the code of cmd for a command that it does not find.
 */
export function tsBatchScript(script: string): string {
  return [
    '@echo off',
    'rem ts of the extension nimblescape TypeScript',
    'where node >nul 2>nul',
    'if errorlevel 1 goto nonode',
    `node "${script.replaceAll('%', '%%')}" %*`,
    // cmd /c, as PowerShell and js-debug start a batch file, gives 0 for an exit /b without a code.
    'exit /b %errorlevel%',
    ':nonode',
    `echo ${NO_NODE_MESSAGE} 1>&2`,
    'exit /b 9009',
    '',
  ].join('\r\n');
}

/**
 * Writes the scripts that start the ts of the extension, and returns the path of the command for this computer: the
 * shell script, or on Windows the batch file next to it.
 */
export function writeTsScript(context: vscode.ExtensionContext, platform = process.platform): string {
  const folder = path.join(context.globalStorageUri.fsPath, 'bin');
  // The scripts name the script of this version of the extension; an update of the extension writes them again.
  writeIfChanged(path.join(folder, 'ts'), tsShellScript(tsScript(context)), 0o755);
  if (platform !== 'win32') return path.join(folder, 'ts');
  writeIfChanged(path.join(folder, 'ts.cmd'), tsBatchScript(tsScript(context)));
  return path.join(folder, 'ts.cmd');
}

/** The first version of ts with the option --debug-output, which the debug type ts needs (debugCompile.ts). */
export const DEBUG_OUTPUT_VERSION = '0.3.6';

/** True when a version major.minor.patch is the minimum or newer; false for a version of another form. */
export function atLeast(version: string, minimum: string): boolean {
  const parts = (text: string) => /^(\d+)\.(\d+)\.(\d+)$/.exec(text)?.slice(1).map(Number);
  const have = parts(version);
  const need = parts(minimum);
  if (!have || !need) return false;
  for (let i = 0; i < 3; i++) if (have[i] !== need[i]) return have[i] > need[i];
  return true;
}

/** The version in the package.json of a folder, if it has one. */
function packageVersion(folder: string): string | undefined {
  try {
    const version: unknown = (JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The ts that a debug session runs: a global ts wins over the ts of the extension, as on the PATH of the terminals,
 * unless it is older than DEBUG_OUTPUT_VERSION: such a ts cannot compile before the session, so the debug type runs the
 * ts of the extension until the global ts is updated.
 */
export function tsCommand(context: vscode.ExtensionContext, global = globalTs()): TsCommand {
  if (global !== undefined && atLeast(packageVersion(global.packageFolder) ?? '', DEBUG_OUTPUT_VERSION)) return global;
  return { command: writeTsScript(context), packageFolder: cliFolder(context) };
}

/** The value of a setting of the TypeScript extension that the user set in the user settings, if any. */
function userSetting(section: string, key: string): string | undefined {
  const value = vscode.workspace.getConfiguration(section).inspect<string>(key)?.globalValue;
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/**
 * The folder of the package typescript that VS Code uses outside a project that pins one: the folder of the user
 * setting js/ts.tsdk.path (or typescript.tsdk), which names its lib/ folder, else the TypeScript of VS Code.
 */
export function vscodeTypeScript(): string {
  const tsdk = userSetting('js/ts', 'tsdk.path') ?? userSetting('typescript', 'tsdk');
  if (tsdk !== undefined && path.isAbsolute(tsdk) && fs.existsSync(path.join(tsdk, 'typescript.js'))) return path.dirname(tsdk);
  return path.join(vscode.env.appRoot, 'extensions', 'node_modules', 'typescript');
}

/** The variables that ts needs in VS Code, for a debug session. */
export function tsVariables(context: vscode.ExtensionContext): Record<string, string> {
  return { [VSCODE_TYPESCRIPT_VARIABLE]: vscodeTypeScript(), [TYPES_VARIABLE]: cliFolder(context) };
}

/** Writes a file only when its text changed, so a start of VS Code writes nothing in most cases. */
function writeIfChanged(file: string, text: string, mode = 0o644): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let current: string | undefined;
  try {
    current = fs.readFileSync(file, 'utf8');
  } catch {
    current = undefined;
  }
  if (current !== text) fs.writeFileSync(file, text, { mode });
  fs.chmodSync(file, mode);
}

/**
 * The zsh of the terminals: the default shell of the terminals of VS Code when it is a zsh, else the zsh of the PATH.
 * On macOS, the zsh of the system and a zsh of Homebrew have other folders of functions.
 */
function terminalZsh(): string {
  const shell: unknown = vscode.env.shell;
  return typeof shell === 'string' && path.basename(shell) === 'zsh' ? shell : 'zsh';
}

/**
 * The default fpath of the zsh of the terminals, without the start files of the user; undefined without zsh. The
 * extension host does not wait for zsh: it goes on, and the promise resolves when zsh has answered.
 */
export function zshFunctionPath(): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(terminalZsh(), ['-fc', 'print -r -- $FPATH'], { encoding: 'utf8', timeout: 5000 }, (error, stdout) => {
      resolve((error ? '' : stdout.trim()) || undefined);
    });
  });
}

/** Sets the variables of the terminals (see the head of this file). */
export function setUpTerminals(context: vscode.ExtensionContext): void {
  const storage = context.globalStorageUri.fsPath;
  const bin = path.dirname(writeTsScript(context));
  const completion = path.join(storage, 'completion');
  writeIfChanged(path.join(completion, 'bash-completion', 'completions', 'ts'), completionScript('bash'));
  writeIfChanged(path.join(completion, 'zsh', '_ts'), completionScript('zsh'));

  const collection = context.environmentVariableCollection;
  // VS Code keeps the collection of the last start; its FPATH stays until zsh names its folders again (below).
  const lastFpath = collection.get('FPATH');
  collection.clear();
  collection.description = 'Adds the command ts of nimblescape TypeScript and its Tab completion.';
  collection.append('PATH', `${path.delimiter}${bin}`);
  for (const [name, value] of Object.entries(tsVariables(context))) collection.replace(name, value);
  // An unset XDG_DATA_DIRS means /usr/local/share:/usr/share, which bash-completion then still has to read.
  const dataDirs = process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share';
  collection.replace('XDG_DATA_DIRS', `${dataDirs}${path.delimiter}${completion}`);
  // FPATH replaces the whole fpath of zsh, so it keeps the folders of zsh itself. Without FPATH in the environment of
  // VS Code, zsh names them a moment later; until then, a new terminal gets the FPATH of the last start.
  const setFpath = (fpath: string | undefined) => {
    if (fpath !== undefined) collection.replace('FPATH', `${fpath}${path.delimiter}${path.join(completion, 'zsh')}`);
    else collection.delete('FPATH');
  };
  if (process.env.FPATH) {
    setFpath(process.env.FPATH);
    return;
  }
  if (lastFpath !== undefined) collection.replace('FPATH', lastFpath.value);
  void zshFunctionPath().then(setFpath);
}
