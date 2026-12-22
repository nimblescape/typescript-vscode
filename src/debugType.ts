// SPDX-License-Identifier: MIT
// © 2026 Hannes Stauss (scalarion@nimblescape.com)
// Licensed under the MIT License. See LICENSE in the repository root for details.

// The debug type ts: F5 runs a TypeScript file with the command ts in VS Code's JavaScript debugger (js-debug).
//
//   { "name": "Run", "type": "ts", "request": "launch", "program": "${file}" }
//
// The extension has no debug adapter of its own. TsConfigurationProvider turns a configuration of type ts into one of
// type node, with the command ts as runtimeExecutable; js-debug resolves it further (to the type pwa-node). Before the
// session starts, RunFolderProvider checks and compiles the program with ts into a new folder for this session
// (debugCompile.ts, ts --debug-output). js-debug then starts ts, which runs the compiled JavaScript with Node.js without
// compiling again (NIMBLESCAPE_TS_FOLDER). js-debug attaches to every Node.js process of the session: to ts itself, as
// the parent session, and to the program, as its child session.
//
// - Why before the session: js-debug reads the compiled files of outFiles and their source maps when a session starts,
//   and sets each breakpoint of a .ts file in the compiled file before the program runs. Since VS Code 1.151, js-debug
//   keeps this list for 15 minutes for every session with the same outFiles, and learns of a later file only from the
//   file events of VS Code; on Linux, VS Code reports no event in a folder that was created together with its parent
//   inside a folder that it watches already, such as a Git repository. outFiles names only the folder of the session,
//   so each session gets its own list, read from disk at its start: no breakpoint depends on a file event.
// - The errors of tsc go to the Problems panel, and no session starts (debugCompile.ts).
// - The Restart button starts the same configuration again, without the extension. ts then runs nothing and ends
//   (RESTART_FILE), and the extension starts a new session, which compiles again into a new folder (endSession).
// - The extension deletes the folder of the session when the session ends. When ts would have to ask a question
//   (missing packages or TypeScript), the session starts without the compile before it: ts compiles and asks in its
//   terminal, and outFiles names the folder of all runs of the project.
// - The output lies in node_modules/.cache/ts/ of the project or in the temporary folder of the system (cli/run.ts),
//   always as a real path, where the defaults of js-debug find neither the compiled files nor their source maps.
//   resolveSourceMapLocations names these folders. pauseForSourceMap stays off: its pause comes for ES modules only,
//   never for CommonJS. Without an open folder, the pause for the source maps also binds the breakpoints, because a
//   program there is an ES module unless a package.json says otherwise.
// - skipFiles leaves out Node.js itself, the packages and the files of ts (polyfills, tsc), but not the compiled
//   files of the program in node_modules/.cache/ts/. The folder of ts is also named by its real path.
// - The program goes to js-debug as the first of the args, not as program: js-debug replaces a program for which
//   outFiles has a compiled file by that file, and ts runs .ts files only. outFiles has the compiled file of the
//   program: the folder of the session holds it.
// - stopOnEntry does not go to js-debug, whose entry breakpoint goes into the first function of the compiled file when
//   the file declares one before its first statement. ts pauses at the first statement itself, as node --inspect-brk
//   does (NIMBLESCAPE_TS_DEBUG=stop-on-entry, src/runtime/stopOnEntry.ts), also after a restart of the session.
// - The program runs in the integrated terminal, where prompt() can read the keyboard, and ts loads a module there
//   that clears the terminal before the program starts (NIMBLESCAPE_TS_DEBUG, src/runtime/debugTerminal.ts).
//
// Every attribute of js-debug that a configuration sets itself wins, for example console, cwd, args, env or skipFiles.
// package.json describes the attributes of the type (contributes.debuggers), so VS Code suggests and checks them in
// launch.json. Without launch.json, F5 offers "Run TypeScript file" for the file of the active editor.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { projectOfFile, type Project } from './cli/compile.ts';
import {
  createCacheFolder,
  createRunFolder,
  DEBUG_VARIABLE,
  FOLDER_VARIABLE,
  realCacheFolder,
  realPath,
  removeRunFolder,
  RESTART_FILE,
  STOP_ON_ENTRY,
} from './cli/run.ts';
import { CompileDiagnostics, compileForSession } from './debugCompile.ts';
import { tsCommand, tsVariables } from './environment.ts';

export const DEBUG_TYPE = 'ts';

/** The type of js-debug for Node.js, which a configuration of type node becomes. */
const JS_DEBUG_TYPE = 'pwa-node';

/** The attribute that marks a configuration of js-debug as one of the debug type ts. */
export const MARKER = '__nimblescapeTs';

/** The attribute with the folder of a debug session, which the extension deletes when the session ends. */
export const SESSION_FOLDER = '__nimblescapeTsFolder';

/** The attribute with the script of the ts of the session, which compiles before the session (debugCompile.ts). */
export const TS_SCRIPT = '__nimblescapeTsScript';

/** The attribute with the configuration that a restart of the session starts again as a new session. */
export const RESTART = '__nimblescapeTsRestart';

/** A launch configuration of type ts (package.json, contributes.debuggers). */
interface TsConfiguration extends vscode.DebugConfiguration {
  program?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string | null>;
  console?: string;
  stopOnEntry?: boolean;
}

/** The configuration of F5 without launch.json and of the list of "Run and Debug". */
export function runFileConfiguration(): TsConfiguration {
  return { type: DEBUG_TYPE, request: 'launch', name: 'Run TypeScript file', program: '${file}' };
}

/** The folder of the program, as the default of cwd: a path or an expression with variables of VS Code. */
export function programFolder(program: string, folder: vscode.WorkspaceFolder | undefined): string {
  if (program === '${file}') return '${fileDirname}';
  const parent = path.dirname(program);
  if (path.isAbsolute(parent) || parent.startsWith('${')) return parent;
  return folder ? path.join(folder.uri.fsPath, parent) : '${fileDirname}';
}

/**
 * A folder and its real path, if that is another one. Node.js names the files of a program by their real paths, so
 * a pattern of js-debug for a folder behind a symbolic link must also name the real path; on Windows, the real path
 * also has the long names of the folders of 8.3 short names (realPath of cli/run.ts), as ts names its folders.
 */
function withRealPath(folder: string): string[] {
  try {
    const real = realPath(folder);
    return real === folder ? [folder] : [folder, real];
  } catch {
    // The folder does not exist (yet).
    return [folder];
  }
}

/** The folders of the temporary folder of the system in which ts writes its output, also as real paths (macOS). */
function temporaryRunFolders(): string[] {
  return withRealPath(os.tmpdir()).map((folder) => path.join(folder, 'nimblescape-ts-*', '**'));
}

/**
 * The configuration of js-debug for a configuration of type ts. `packageFolder` is the folder of the npm package of
 * the ts that runs, whose files (tsc, polyfills) the debugger skips.
 */
export function nodeConfiguration(
  config: TsConfiguration,
  folder: vscode.WorkspaceFolder | undefined,
  ts: { command: string; packageFolder: string },
  variables: Record<string, string>,
  platform = process.platform,
): vscode.DebugConfiguration {
  const { program = '${file}', args = [], stopOnEntry, env, ...attributes } = config;
  return {
    console: 'integratedTerminal',
    cwd: programFolder(program, folder),
    pauseForSourceMap: folder === undefined,
    // Only the folder of the session (RunFolderProvider): the compiled files of the program are all there.
    outFiles: [],
    resolveSourceMapLocations: [
      // ${workspaceFolder} needs an open folder: VS Code stops a launch whose variable it cannot replace.
      ...(folder ? ['${workspaceFolder}/**'] : []),
      '**/node_modules/.cache/ts/**',
      ...temporaryRunFolders(),
    ],
    skipFiles: [
      '<node_internals>/**',
      '**/node_modules/**',
      '!**/node_modules/.cache/ts/**',
      // The extension can lie behind a symbolic link, and Node.js names the files of ts by their real paths.
      ...withRealPath(ts.packageFolder).map((folder) => `${folder}/**`),
    ],
    // SIGTERM ends the program, and ts ends after it. Windows has no SIGTERM: js-debug asks with taskkill without /F,
    // which ends no process without a window, so ts and the program would go on. There, js-debug ends them at once.
    // The extension deletes the folder of the session when the session ends (endSession).
    killBehavior: platform === 'win32' ? 'forceful' : 'polite',
    ...attributes,
    type: 'node',
    request: 'launch',
    runtimeExecutable: ts.command,
    args: [program, ...(Array.isArray(args) ? args : [args])],
    env: { ...variables, [DEBUG_VARIABLE]: stopOnEntry === true ? STOP_ON_ENTRY : '1', ...env },
    [MARKER]: true,
    [TS_SCRIPT]: path.join(ts.packageFolder, 'dist', 'ts.js'),
  };
}

/** Turns a configuration of type ts into one of js-debug. */
export class TsConfigurationProvider implements vscode.DebugConfigurationProvider {
  constructor(private readonly context: vscode.ExtensionContext) {}

  resolveDebugConfiguration(
    folder: vscode.WorkspaceFolder | undefined,
    config: TsConfiguration,
  ): vscode.DebugConfiguration | null {
    // F5 without launch.json gives an empty configuration.
    const c = config.type || config.request || config.name ? config : runFileConfiguration();
    // The debug type ts knows only "request": "launch" (contributes.debuggers), so VS Code marks another value in
    // launch.json. null starts no session and opens launch.json, without a pop-up.
    if (c.request !== 'launch') return null;
    return nodeConfiguration(c, folder, tsCommand(this.context), tsVariables(this.context));
  }
}

/**
 * True when a real path lies in the workspace folder, or is the folder. A workspace folder whose real path cannot be
 * read (it was removed, or it is not on this file system) counts as another folder.
 */
function inWorkspaceFolder(file: string, folder: vscode.WorkspaceFolder): boolean {
  let real: string;
  try {
    real = realPath(folder.uri.fsPath);
  } catch {
    return false;
  }
  const relative = path.relative(real, file);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * Creates the folder of the runs before js-debug starts: always the one in the temporary folder of the system (a
 * program without package.json), also when an open folder holds the temporary folder, and the one of a project when it
 * lies outside the workspace folder of the session (for example in another folder of a multi-root workspace, where
 * ${workspaceFolder} of the configuration names another folder). js-debug 1.151 (VS Code 1.151) reads the
 * folders of outFiles and resolveSourceMapLocations when the session starts: when the folder of the runs does not exist
 * then, js-debug takes no source map from it later, and no breakpoint of a .ts file binds. ts creates the folder only
 * when it starts; it keeps the one in the temporary folder, and deletes another one after the run only when it created
 * it, so the folder stays for the next sessions.
 * Inside the workspace folder, js-debug finds the source maps also without it, and the folder of the project stays as
 * it is (no node_modules/ that ts did not need). False after an error, such as a folder of another user or a symbolic
 * link in the temporary folder: ts reports it and runs nothing, and js-debug gets no source maps from that folder.
 */
function prepareRunFolder(project: Project, runs: string, folder: vscode.WorkspaceFolder | undefined): boolean {
  if (project.packageRoot !== undefined && folder !== undefined && inWorkspaceFolder(runs, folder)) return true;
  try {
    createCacheFolder(project);
    return true;
  } catch {
    return false;
  }
}

/**
 * The configuration of the new session after a restart: the configuration of the session without the attributes that
 * js-debug and this file add to it, and without preLaunchTask, which VS Code ran already for the restart.
 */
function restartConfiguration(config: vscode.DebugConfiguration): vscode.DebugConfiguration {
  const own = new Set([MARKER, TS_SCRIPT]);
  return Object.fromEntries(
    Object.entries(config).filter(([key]) => key !== 'preLaunchTask' && (!key.startsWith('__') || own.has(key))),
  ) as vscode.DebugConfiguration;
}

/**
 * Compiles the program before js-debug starts the session, after VS Code replaced the variables of the configuration
 * (debugCompile.ts), into a new folder for the session, as a real path: a symbolic link named node_modules may point
 * to a folder of another name. js-debug looks for the compiled files there (outFiles; after the patterns of the
 * configuration, so no negation of them leaves out node_modules/.cache/ts/) and takes their source maps
 * (resolveSourceMapLocations). After errors of tsc, no session starts (undefined). When ts would have to ask a
 * question, the session starts as before: ts compiles in it, and outFiles names the folder of all runs.
 */
export class RunFolderProvider implements vscode.DebugConfigurationProvider {
  constructor(private readonly diagnostics: CompileDiagnostics) {}

  async resolveDebugConfigurationWithSubstitutedVariables(
    folder: vscode.WorkspaceFolder | undefined,
    config: vscode.DebugConfiguration,
  ): Promise<vscode.DebugConfiguration | undefined> {
    const program: unknown = Array.isArray(config.args) ? config.args[0] : undefined;
    if (config[MARKER] !== true || typeof program !== 'string') return config;
    const base = typeof config.cwd === 'string' ? config.cwd : (folder?.uri.fsPath ?? process.cwd());
    const file = path.resolve(base, program);
    const project = projectOfFile(file);
    const add = (list: unknown, pattern: string): unknown => (Array.isArray(list) ? [...list, pattern] : list);
    const script: unknown = config[TS_SCRIPT];
    let run: SessionRun | undefined;
    try {
      run = typeof script === 'string' ? createRunFolder(project) : undefined;
    } catch {
      // A folder of another user or a symbolic link in the temporary folder: ts reports it in the session.
    }
    if (run !== undefined) {
      const env = config.env as Record<string, string | null> | undefined;
      const result = await compileForSession({
        script: script as string,
        program: file,
        folder: run.folder,
        cwd: base,
        env,
        drop: [DEBUG_VARIABLE, FOLDER_VARIABLE],
        diagnostics: this.diagnostics,
      });
      if (result === 'compiled') {
        return {
          ...config,
          // Only the folder of this session: js-debug reads a new list of compiled files for each session at its start.
          outFiles: add(config.outFiles, path.join(run.folder, '**', '*.(m|c|)js')),
          resolveSourceMapLocations: add(config.resolveSourceMapLocations, path.join(run.folder, '**')),
          env: { ...env, [FOLDER_VARIABLE]: run.folder },
          [SESSION_FOLDER]: run,
          [RESTART]: restartConfiguration(config),
        };
      }
      try {
        removeRunFolder(run);
      } catch {
        // A file that another program holds open on Windows: the next start of ts deletes the folder (removeStaleRuns).
      }
      if (result === 'errors') return undefined;
    }
    const runs = realCacheFolder(project);
    if (!prepareRunFolder(project, runs, folder)) return config;
    return {
      ...config,
      outFiles: add(config.outFiles, path.join(runs, '**', '*.(m|c|)js')),
      resolveSourceMapLocations: add(config.resolveSourceMapLocations, path.join(runs, '**')),
    };
  }
}

/** The folder of a debug session and the first folder that the extension created for it. */
interface SessionRun {
  folder: string;
  created: string | undefined;
}

/** The folder of a session, from the attribute SESSION_FOLDER of its configuration. */
function sessionRun(value: unknown): SessionRun | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { folder, created } = value as { folder: unknown; created: unknown };
  return typeof folder === 'string' ? { folder, created: typeof created === 'string' ? created : undefined } : undefined;
}

/**
 * Deletes the folder of a debug session when the session ends, and starts a new session after a restart: ts wrote
 * RESTART_FILE into the folder when js-debug started it a second time. A restart after a change of launch.json resolves
 * the configuration again, with a new folder, in the same session; the extension then deletes only one of the two
 * folders, and the next start of ts deletes the other one once the window has ended (removeStaleRuns).
 */
export function endSession(session: vscode.DebugSession): void {
  if (session.parentSession !== undefined) return;
  const run = sessionRun(session.configuration[SESSION_FOLDER]);
  if (run === undefined) return;
  const restart = fs.existsSync(path.join(run.folder, RESTART_FILE));
  try {
    removeRunFolder(run);
  } catch {
    // A file that another program holds open on Windows: the next start of ts deletes the folder (removeStaleRuns).
  }
  const again: unknown = session.configuration[RESTART];
  if (restart && typeof again === 'object' && again !== null) {
    void vscode.debug.startDebugging(session.workspaceFolder, again as vscode.DebugConfiguration);
  }
}

export function registerDebugType(context: vscode.ExtensionContext): void {
  // The list of "Run and Debug" shows the dynamic configuration under the type ts, also without launch.json; a new
  // launch.json gets initialConfigurations of package.json.
  const runFile: vscode.DebugConfigurationProvider = { provideDebugConfigurations: () => [runFileConfiguration()] };
  const diagnostics = new CompileDiagnostics();
  context.subscriptions.push(
    diagnostics,
    vscode.debug.onDidTerminateDebugSession(endSession),
    vscode.debug.registerDebugConfigurationProvider(DEBUG_TYPE, new TsConfigurationProvider(context)),
    vscode.debug.registerDebugConfigurationProvider(DEBUG_TYPE, runFile, vscode.DebugConfigurationProviderTriggerKind.Dynamic),
    vscode.debug.registerDebugConfigurationProvider(JS_DEBUG_TYPE, new RunFolderProvider(diagnostics)),
  );
}
