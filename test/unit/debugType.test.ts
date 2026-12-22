// SPDX-License-Identifier: MIT
// © 2026 Hannes Stauss (scalarion@nimblescape.com)
// Licensed under the MIT License. See LICENSE in the repository root for details.

// The debug type ts without an editor (src/debugType.ts and the search for a global ts in src/environment.ts): the
// configuration of js-debug that a configuration of type ts becomes, the default of cwd, and the ts that a session
// runs. test/vscode/debug.test.ts runs real sessions.

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { realPath } from '../../src/cli/run.ts';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
});

beforeEach(() => {
  vi.resetModules();
  // A test that mocks node:fs or the compile before a session mocks it only for itself.
  vi.doUnmock('node:fs');
  vi.doUnmock('../../src/debugCompile.ts');
  vi.doMock('vscode', () => ({}));
});

const workspace = { uri: { fsPath: '/workspaces/course' }, name: 'course', index: 0 };
const ts = { command: '/usr/local/bin/ts', packageFolder: '/usr/local/lib/node_modules/@nimblescape/typescript' };

describe('the configuration of js-debug', () => {
  it('runs the program with ts in the integrated terminal, with the source maps of the output of ts', async () => {
    const { MARKER, TS_SCRIPT, nodeConfiguration } = await import('../../src/debugType.ts');
    const config = nodeConfiguration({ type: 'ts', request: 'launch', name: 'Run', program: '${file}' }, workspace as never, ts, { A: '1' }, 'linux');
    expect(config).toMatchObject({
      type: 'node',
      request: 'launch',
      name: 'Run',
      runtimeExecutable: ts.command,
      args: ['${file}'],
      cwd: '${fileDirname}',
      console: 'integratedTerminal',
      pauseForSourceMap: false,
      // RunFolderProvider adds the folder of the session, which holds every compiled file of the program.
      outFiles: [],
      killBehavior: 'polite',
      [MARKER]: true,
      // The script of the ts of the session, which compiles before the session.
      [TS_SCRIPT]: path.join(ts.packageFolder, 'dist', 'ts.js'),
    });
    expect(config.resolveSourceMapLocations).toEqual(expect.arrayContaining(['${workspaceFolder}/**', '**/node_modules/.cache/ts/**']));
    expect(config.skipFiles).toEqual(['<node_internals>/**', '**/node_modules/**', '!**/node_modules/.cache/ts/**', `${ts.packageFolder}/**`]);
    expect(config.env).toEqual({ A: '1', NIMBLESCAPE_TS_DEBUG: '1' });
    // ts pauses at the first statement itself (NIMBLESCAPE_TS_DEBUG), so stopOnEntry does not go to js-debug.
    expect('stopOnEntry' in config).toBe(false);
    // js-debug would replace a program by a compiled file of it, which ts does not run.
    expect('program' in config).toBe(false);
  });

  it('skips the files of ts also by their real path when the folder of ts lies behind a symbolic link', async () => {
    const { nodeConfiguration } = await import('../../src/debugType.ts');
    const root = realPath(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-link-')));
    folders.push(root);
    fs.mkdirSync(path.join(root, 'extension', 'cli'), { recursive: true });
    fs.symlinkSync(path.join(root, 'extension'), path.join(root, 'link'));
    const linked = { command: '/usr/local/bin/ts', packageFolder: path.join(root, 'link', 'cli') };
    const config = nodeConfiguration({ type: 'ts', request: 'launch', name: 'Run', program: '${file}' }, workspace as never, linked, {});
    expect(config.skipFiles).toEqual(
      expect.arrayContaining([`${path.join(root, 'link', 'cli')}/**`, `${path.join(root, 'extension', 'cli')}/**`]),
    );
  });

  it('ends ts and the program at once on Windows, which has no SIGTERM', async () => {
    const { nodeConfiguration } = await import('../../src/debugType.ts');
    const run = { type: 'ts', request: 'launch', name: 'Run', program: '${file}' };
    expect(nodeConfiguration(run, workspace as never, ts, {}, 'win32').killBehavior).toBe('forceful');
    expect(nodeConfiguration(run, workspace as never, ts, {}, 'darwin').killBehavior).toBe('polite');
  });

  it('gives ts the program before the arguments of the program', async () => {
    const { nodeConfiguration } = await import('../../src/debugType.ts');
    const config = nodeConfiguration({ type: 'ts', request: 'launch', name: 'Run', program: 'a.ts', args: ['-n', '3'] }, workspace as never, ts, {});
    expect(config.args).toEqual(['a.ts', '-n', '3']);
  });

  it('asks ts for the pause at the first statement with stopOnEntry', async () => {
    const { nodeConfiguration } = await import('../../src/debugType.ts');
    const config = nodeConfiguration({ type: 'ts', request: 'launch', name: 'Run', program: '${file}', stopOnEntry: true }, workspace as never, ts, {});
    expect(config.env).toEqual({ NIMBLESCAPE_TS_DEBUG: 'stop-on-entry' });
    expect('stopOnEntry' in config).toBe(false);
  });

  /** RunFolderProvider with a compile before the session that answers `result` and records its calls. */
  async function providerWith(result: 'compiled' | 'errors' | 'needsTerminal') {
    const calls: { script: string; program: string; folder: string; cwd: string; drop: readonly string[] }[] = [];
    vi.doMock('../../src/debugCompile.ts', () => ({
      CompileDiagnostics: class {},
      compileForSession: (options: (typeof calls)[number]) => {
        calls.push(options);
        // The compile writes into the folder of the session, as ts --debug-output does.
        fs.writeFileSync(path.join(options.folder, 'tsconfig.json'), '{}');
        return Promise.resolve(result);
      },
    }));
    const module = await import('../../src/debugType.ts');
    return { ...module, provider: new module.RunFolderProvider({} as never), calls };
  }

  /** A course with a package.json whose node_modules is a symbolic link to the folder store/. */
  function linkedCourse(): string {
    const root = realPath(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-runs-')));
    folders.push(root);
    fs.mkdirSync(path.join(root, 'store'));
    fs.mkdirSync(path.join(root, 'course'));
    fs.writeFileSync(path.join(root, 'course', 'package.json'), '{}');
    fs.symlinkSync(path.join(root, 'store'), path.join(root, 'course', 'node_modules'));
    return root;
  }

  it('compiles before the session into a new folder of the session, as a real path, and names only it in outFiles', async () => {
    const { MARKER, TS_SCRIPT, SESSION_FOLDER, RESTART, provider, calls } = await providerWith('compiled');
    const root = linkedCourse();
    const config = {
      ...{ type: 'pwa-node', request: 'launch', name: 'Run', args: ['main.ts', 'x'], cwd: path.join(root, 'course') },
      ...{ outFiles: ['/w/**/*.js'], resolveSourceMapLocations: ['/w/**'], env: { A: '1', NIMBLESCAPE_TS_DEBUG: '1' } },
      ...{ [MARKER]: true, [TS_SCRIPT]: '/ts/dist/ts.js', __workspaceFolder: root, preLaunchTask: 'prepare' },
    };
    const resolved = await provider.resolveDebugConfigurationWithSubstitutedVariables(undefined, config);
    const runs = path.join(root, 'store', '.cache', 'ts');
    expect(calls).toHaveLength(1);
    const { folder } = calls[0];
    expect(path.dirname(folder)).toBe(runs);
    expect(fs.statSync(folder).isDirectory()).toBe(true);
    expect(calls[0]).toMatchObject({ script: '/ts/dist/ts.js', program: path.join(root, 'course', 'main.ts'), cwd: path.join(root, 'course') });
    // The compile runs without the variables of the session, so ts does not take it for a run in the session.
    expect(calls[0].drop).toEqual(['NIMBLESCAPE_TS_DEBUG', 'NIMBLESCAPE_TS_FOLDER']);
    expect(resolved).toMatchObject({
      outFiles: ['/w/**/*.js', path.join(folder, '**', '*.(m|c|)js')],
      resolveSourceMapLocations: ['/w/**', path.join(folder, '**')],
      env: { A: '1', NIMBLESCAPE_TS_DEBUG: '1', NIMBLESCAPE_TS_FOLDER: folder },
      // The extension created node_modules/.cache/ts in the store for the session, and deletes it at its end.
      [SESSION_FOLDER]: { folder, created: path.join(root, 'store', '.cache') },
    });
    // A restart starts the configuration as it came, without the attributes of js-debug, and without the task before
    // the session, which VS Code ran for the restart already.
    const { __workspaceFolder: _js, preLaunchTask: _task, ...own } = config;
    expect((resolved as Record<string, unknown>)[RESTART]).toEqual(own);
    // A configuration of js-debug that is not one of the debug type ts stays as it is.
    const other = { type: 'pwa-node', request: 'launch', name: 'Other', args: ['main.js'] };
    expect(await provider.resolveDebugConfigurationWithSubstitutedVariables(undefined, other)).toBe(other);
    expect(calls).toHaveLength(1);
  });

  it('starts no session after errors of tsc, and deletes the folder of the session', async () => {
    const { MARKER, TS_SCRIPT, provider, calls } = await providerWith('errors');
    const root = linkedCourse();
    const config = { type: 'pwa-node', request: 'launch', name: 'Run', args: ['main.ts'], cwd: path.join(root, 'course'), outFiles: [], [MARKER]: true, [TS_SCRIPT]: '/ts.js' };
    expect(await provider.resolveDebugConfigurationWithSubstitutedVariables(undefined, config)).toBeUndefined();
    expect(fs.existsSync(calls[0].folder)).toBe(false);
    expect(fs.readdirSync(path.join(root, 'store'))).toEqual([]);
  });

  it('starts the session as before when ts would have to ask: ts compiles in it, and outFiles names the folder of all runs', async () => {
    const { MARKER, TS_SCRIPT, SESSION_FOLDER, provider, calls } = await providerWith('needsTerminal');
    const root = linkedCourse();
    const config = { type: 'pwa-node', request: 'launch', name: 'Run', args: ['main.ts'], cwd: path.join(root, 'course'), outFiles: [], resolveSourceMapLocations: [], [MARKER]: true, [TS_SCRIPT]: '/ts.js' };
    const resolved = await provider.resolveDebugConfigurationWithSubstitutedVariables(undefined, config);
    const runs = path.join(root, 'store', '.cache', 'ts');
    expect(resolved).toMatchObject({ outFiles: [path.join(runs, '**', '*.(m|c|)js')], resolveSourceMapLocations: [path.join(runs, '**')] });
    expect(resolved && SESSION_FOLDER in resolved).toBe(false);
    expect(fs.existsSync(calls[0].folder)).toBe(false);
  });

  it('creates the folder of the runs before a session without the compile only outside the workspace folder, and leaves an error to ts', async () => {
    const { MARKER, TS_SCRIPT, provider } = await providerWith('needsTerminal');
    const root = realPath(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-runs-')));
    folders.push(root);
    for (const name of ['course/loose', 'course/project', 'other', 'temp']) fs.mkdirSync(path.join(root, name), { recursive: true });
    fs.writeFileSync(path.join(root, 'course', 'project', 'package.json'), '{}');
    fs.writeFileSync(path.join(root, 'other', 'package.json'), '{}');
    // os.tmpdir() reads TMPDIR, and on Windows TEMP and TMP.
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, path.join(root, 'temp'));
    try {
      const course = { uri: { fsPath: path.join(root, 'course') }, name: 'course', index: 0 };
      const resolve = (cwd: string, folder: unknown = course) =>
        provider.resolveDebugConfigurationWithSubstitutedVariables(folder as never, {
          ...{ type: 'pwa-node', request: 'launch', name: 'Run', args: ['main.ts'], cwd },
          ...{ outFiles: [], resolveSourceMapLocations: [], [MARKER]: true, [TS_SCRIPT]: '/ts.js' },
        });
      const user = typeof process.getuid === 'function' ? process.getuid() : os.userInfo().username;
      const shared = path.join(root, 'temp', `nimblescape-ts-${user}`);
      // A program without package.json: the folder of the runs in the temporary folder, for this user only.
      expect((await resolve(path.join(root, 'course', 'loose')))?.outFiles).toEqual([path.join(shared, '**', '*.(m|c|)js')]);
      expect(fs.statSync(shared).isDirectory()).toBe(true);
      if (process.platform !== 'win32') expect(fs.statSync(shared).mode & 0o777).toBe(0o700);
      // A project in the workspace folder keeps no node_modules/ that ts did not need.
      await resolve(path.join(root, 'course', 'project'));
      expect(fs.existsSync(path.join(root, 'course', 'project', 'node_modules'))).toBe(false);
      // A project outside the workspace folder gets its folder of the runs.
      await resolve(path.join(root, 'other'));
      expect(fs.statSync(path.join(root, 'other', 'node_modules', '.cache', 'ts')).isDirectory()).toBe(true);
      // The folder in the temporary folder also when the workspace folder holds the temporary folder (a home folder).
      fs.rmSync(shared, { recursive: true });
      await resolve(path.join(root, 'course', 'loose'), { uri: { fsPath: root }, name: 'home', index: 0 });
      expect(fs.statSync(shared).isDirectory()).toBe(true);
      // A workspace folder that does not exist anymore counts as another folder.
      fs.rmSync(shared, { recursive: true });
      await resolve(path.join(root, 'course', 'loose'), { uri: { fsPath: path.join(root, 'gone') }, name: 'gone', index: 0 });
      expect(fs.statSync(shared).isDirectory()).toBe(true);
      // A symbolic link in the place of the folder in the temporary folder: the session starts without the compile, ts
      // reports it, and js-debug takes no source maps from the folder that the link names.
      if (process.platform !== 'win32') {
        fs.rmSync(shared, { recursive: true });
        fs.symlinkSync(path.join(root, 'other'), shared);
        expect(await resolve(path.join(root, 'course', 'loose'))).toMatchObject({ outFiles: [], resolveSourceMapLocations: [] });
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  describe('the end of a session', () => {
    async function ending() {
      const started: unknown[][] = [];
      vi.doMock('vscode', () => ({ debug: { startDebugging: (...args: unknown[]) => void started.push(args) } }));
      const module = await import('../../src/debugType.ts');
      const root = realPath(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-end-')));
      folders.push(root);
      const folder = path.join(root, 'node_modules', '.cache', 'ts', '1-abcdef01-12345678');
      fs.mkdirSync(path.join(folder, 'out'), { recursive: true });
      const again = { type: 'pwa-node', request: 'launch', name: 'Run', [module.MARKER]: true };
      const session = (parentSession?: unknown) =>
        ({
          parentSession,
          workspaceFolder: workspace,
          configuration: { [module.SESSION_FOLDER]: { folder, created: path.join(root, 'node_modules') }, [module.RESTART]: again },
        }) as never;
      return { ...module, root, folder, again, session, started };
    }

    it('deletes the folder of the session and the folders created for it, and starts nothing', async () => {
      const { endSession, root, folder, session, started } = await ending();
      // The end of a child session (the program) changes nothing.
      endSession(session({}));
      expect(fs.existsSync(folder)).toBe(true);
      endSession(session());
      expect(fs.readdirSync(root)).toEqual([]);
      expect(started).toEqual([]);
    });

    it('starts the configuration again as a new session after a restart, which ts marked in the folder', async () => {
      const { endSession, folder, again, session, started } = await ending();
      fs.writeFileSync(path.join(folder, 'restart'), '');
      endSession(session());
      expect(fs.existsSync(folder)).toBe(false);
      expect(started).toEqual([[workspace, again]]);
    });

    it('ignores a session of another debug type', async () => {
      const { endSession, started } = await ending();
      endSession({ parentSession: undefined, configuration: { type: 'pwa-node' } } as never);
      expect(started).toEqual([]);
    });
  });

  it('keeps every attribute that the configuration sets itself, and names no workspace folder without one', async () => {
    const { MARKER, nodeConfiguration } = await import('../../src/debugType.ts');
    const config = nodeConfiguration(
      { type: 'ts', request: 'launch', name: 'X', program: '/a/main.ts', console: 'internalConsole', cwd: '/b', env: { A: '2' }, skipFiles: [], stopOnEntry: true },
      undefined,
      ts,
      { A: '1' },
    );
    expect(config).toMatchObject({ console: 'internalConsole', cwd: '/b', skipFiles: [], env: { A: '2' }, [MARKER]: true });
    expect(config.resolveSourceMapLocations).not.toContain('${workspaceFolder}/**');
    // Without an open folder, js-debug reads no outFiles, and the pause for the source maps binds the breakpoints.
    expect(config).toMatchObject({ outFiles: [], pauseForSourceMap: true });
  });

  it('runs a program in its own folder by default', async () => {
    const { programFolder } = await import('../../src/debugType.ts');
    expect(programFolder('${file}', workspace as never)).toBe('${fileDirname}');
    expect(programFolder('${workspaceFolder}/10-chapters/main.ts', workspace as never)).toBe('${workspaceFolder}/10-chapters');
    expect(programFolder('/x/y/main.ts', undefined)).toBe('/x/y');
    expect(programFolder('a/main.ts', workspace as never)).toBe(path.join('/workspaces/course', 'a'));
  });
});

describe('the compile before a debug session', () => {
  it('reads the errors of tsc without --pretty, with the lines that belong to them and the errors without a file', async () => {
    const { parseTscOutput } = await import('../../src/debugCompile.ts');
    const output = [
      "main.ts(2,7): error TS2322: Type 'string' is not assignable to type 'number'.",
      'lib/dog.ts(10,3): error TS2345: Argument of type \'{ a: string; }\' is not assignable to parameter of type \'Pet\'.',
      "  Object literal may only specify known properties, and 'a' does not exist in type 'Pet'.",
      '',
      "error TS5023: Unknown compiler option 'x'.",
      'Found 3 errors in 2 files.',
    ].join('\n');
    expect(parseTscOutput(output, '/course')).toEqual([
      { file: path.resolve('/course', 'main.ts'), line: 2, column: 7, category: 'error', code: 2322, message: "Type 'string' is not assignable to type 'number'." },
      {
        file: path.resolve('/course', 'lib/dog.ts'),
        ...{ line: 10, column: 3, category: 'error', code: 2345 },
        message:
          "Argument of type '{ a: string; }' is not assignable to parameter of type 'Pet'.\n" +
          "Object literal may only specify known properties, and 'a' does not exist in type 'Pet'.",
      },
      { line: 1, column: 1, category: 'error', code: 5023, message: "Unknown compiler option 'x'." },
    ]);
    // A path with parentheses and a Windows path with a drive letter.
    expect(parseTscOutput('a (1)/b.ts(3,4): error TS1005: \';\' expected.', '/c')[0]).toMatchObject({ file: path.resolve('/c', 'a (1)/b.ts'), line: 3 });
  });
});

describe('the ts of a debug session', () => {
  // The search splits the PATH at ":", which a folder of Windows holds after its drive letter.
  it.skipIf(process.platform === 'win32')('is a global ts of npm on the PATH, and not another command named ts', async () => {
    const { globalTs } = await import('../../src/environment.ts');
    const root = realPath(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-global-')));
    folders.push(root);
    const script = path.join(root, 'lib', 'node_modules', '@nimblescape', 'typescript', 'dist', 'ts.js');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, '');
    fs.mkdirSync(path.join(root, 'other'));
    fs.writeFileSync(path.join(root, 'other', 'ts'), '#!/bin/sh\n');
    fs.mkdirSync(path.join(root, 'bin'));
    fs.symlinkSync(script, path.join(root, 'bin', 'ts'));
    const PATH = [path.join(root, 'none'), path.join(root, 'other'), path.join(root, 'bin')].join(path.delimiter);
    expect(globalTs({ PATH })).toEqual({ command: path.join(root, 'bin', 'ts'), packageFolder: path.dirname(path.dirname(script)) });
    expect(globalTs({ PATH: path.join(root, 'other') })).toBeUndefined();
  });

  it('is the batch file ts.cmd of a global ts of npm on the PATH of Windows, with the package in node_modules/', async () => {
    const { globalTs } = await import('../../src/environment.ts');
    const root = realPath(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-global-windows-')));
    folders.push(root);
    // npm on Windows: the folder of the prefix holds ts, ts.cmd and ts.ps1, and the packages lie in its node_modules/.
    const npm = path.join(root, 'npm');
    const packageFolder = path.join(npm, 'node_modules', '@nimblescape', 'typescript');
    fs.mkdirSync(path.join(packageFolder, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(packageFolder, 'dist', 'ts.js'), '');
    for (const name of ['ts', 'ts.cmd', 'ts.ps1']) fs.writeFileSync(path.join(npm, name), '');
    // Another command ts.cmd, without the package next to it.
    fs.mkdirSync(path.join(root, 'other'));
    fs.writeFileSync(path.join(root, 'other', 'ts.cmd'), '');
    const PATH = [path.join(root, 'none'), path.join(root, 'other'), npm].join(';');
    expect(globalTs({ PATH }, 'win32')).toEqual({ command: path.join(npm, 'ts.cmd'), packageFolder });
    expect(globalTs({ PATH: path.join(root, 'other') }, 'win32')).toBeUndefined();
  });

  it('is the global ts only from the version with --debug-output on, else the ts of the extension', async () => {
    const { tsCommand, atLeast, DEBUG_OUTPUT_VERSION } = await import('../../src/environment.ts');
    expect([atLeast('0.3.7', '0.3.7'), atLeast('0.10.0', '0.3.7'), atLeast('1.0.0', '0.3.7'), atLeast('0.3.6', '0.3.7')]).toEqual([true, true, true, false]);
    expect([atLeast('0.3.7-beta.1', '0.3.7'), atLeast('', '0.3.7')]).toEqual([false, false]);
    // 0.3.6 is released without --debug-output.
    expect(DEBUG_OUTPUT_VERSION).toBe('0.3.7');
    const root = realPath(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-version-')));
    folders.push(root);
    const packageFolder = path.join(root, 'global');
    fs.mkdirSync(packageFolder);
    const context = { extensionPath: path.join(root, 'extension'), globalStorageUri: { fsPath: path.join(root, 'storage') } } as never;
    const global = { command: path.join(root, 'bin', 'ts'), packageFolder };
    const own = { command: path.join(root, 'storage', 'bin', process.platform === 'win32' ? 'ts.cmd' : 'ts'), packageFolder: path.join(root, 'extension', 'cli') };
    // Without a version, with an older one and with the first one that has --debug-output.
    expect(tsCommand(context, global)).toEqual(own);
    fs.writeFileSync(path.join(packageFolder, 'package.json'), JSON.stringify({ version: '0.3.6' }));
    expect(tsCommand(context, global)).toEqual(own);
    fs.writeFileSync(path.join(packageFolder, 'package.json'), JSON.stringify({ version: DEBUG_OUTPUT_VERSION }));
    expect(tsCommand(context, global)).toEqual(global);
    expect(tsCommand(context, undefined)).toEqual(own);
  });

  it('is on Windows the batch file of the extension next to its shell script', async () => {
    const written = new Map<string, string>();
    vi.doMock('node:fs', async (original) => {
      const real = await original<typeof import('node:fs')>();
      const mocked = {
        ...real,
        mkdirSync: () => undefined,
        chmodSync: () => undefined,
        readFileSync: () => {
          throw new Error('missing');
        },
        writeFileSync: (file: string, text: string) => void written.set(file, text),
      };
      return { ...mocked, default: mocked };
    });
    const { writeTsScript } = await import('../../src/environment.ts');
    const context = { extensionPath: '/x/extension', globalStorageUri: { fsPath: '/x/storage' } } as never;
    expect(writeTsScript(context, 'win32')).toBe(path.join('/x/storage', 'bin', 'ts.cmd'));
    expect([...written.keys()]).toEqual([path.join('/x/storage', 'bin', 'ts'), path.join('/x/storage', 'bin', 'ts.cmd')]);
    expect(written.get(path.join('/x/storage', 'bin', 'ts.cmd'))).toContain(`node "${path.join('/x/extension', 'cli', 'dist', 'ts.js')}" %*`);
    written.clear();
    expect(writeTsScript(context, 'linux')).toBe(path.join('/x/storage', 'bin', 'ts'));
    expect([...written.keys()]).toEqual([path.join('/x/storage', 'bin', 'ts')]);
  });

  it('names the script of the extension in the batch file in double quotes, with %% for each %', async () => {
    const { tsBatchScript, NO_NODE_MESSAGE } = await import('../../src/environment.ts');
    expect(tsBatchScript('C:\\Users\\a&b 100%\\ts.js')).toBe(
      '@echo off\r\nrem ts of the extension nimblescape TypeScript\r\n' +
        'where node >nul 2>nul\r\nif errorlevel 1 goto nonode\r\n' +
        'node "C:\\Users\\a&b 100%%\\ts.js" %*\r\nexit /b %errorlevel%\r\n' +
        `:nonode\r\necho ${NO_NODE_MESSAGE} 1>&2\r\nexit /b 9009\r\n`,
    );
  });

  it('prints a message without a character that cmd or sh reads as syntax when node is not on the PATH', async () => {
    const { NO_NODE_MESSAGE, NODE_HELP } = await import('../../src/environment.ts');
    expect(NO_NODE_MESSAGE).toContain(NODE_HELP);
    expect(NO_NODE_MESSAGE).not.toMatch(/[&|<>^()%'"`$\\]/);
  });

  /** The variables of this process without PATH, whose name is Path on Windows, and `PATH` as the PATH. */
  const withPath = (PATH: string): NodeJS.ProcessEnv => {
    const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'));
    return { ...environment, [process.platform === 'win32' ? 'Path' : 'PATH']: PATH };
  };

  /** A folder with ts.js, which prints its arguments and exits with 3. */
  function tsFolder(prefix: string, name = 'ts.js'): { root: string; script: string } {
    const root = realPath(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    folders.push(root);
    const script = path.join(root, name);
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, 'console.log(JSON.stringify(process.argv.slice(1))); process.exitCode = 3;\n');
    return { root, script };
  }

  // cmd reads the batch file; only Windows has it.
  describe.runIf(process.platform === 'win32')('the batch file', () => {
    /** Runs the batch file through cmd (shell), which takes the command line as it is. */
    const run = (batch: string, PATH?: string) =>
      spawnSync(`"${batch}" main.ts "a b"`, { encoding: 'utf8', shell: true, env: PATH === undefined ? process.env : withPath(PATH) });

    it('runs the script of the extension, also from a folder with spaces and &', async () => {
      const { tsBatchScript } = await import('../../src/environment.ts');
      const { root, script } = tsFolder('ts-batch-', path.join('a & b 100%', 'ts.js'));
      const batch = path.join(root, 'ts.cmd');
      fs.writeFileSync(batch, tsBatchScript(script));
      const result = run(batch);
      expect(JSON.parse(result.stdout)).toEqual([script, 'main.ts', 'a b']);
      expect(result.status).toBe(3);
    });

    it('says where the README helps when the PATH has no node, as after fnm without fnm env', async () => {
      const { tsBatchScript, NO_NODE_MESSAGE } = await import('../../src/environment.ts');
      const { root, script } = tsFolder('ts-batch-');
      const batch = path.join(root, 'ts.cmd');
      fs.writeFileSync(batch, tsBatchScript(script));
      const result = run(batch, path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32'));
      expect(result.stderr.trim()).toBe(NO_NODE_MESSAGE);
      expect(result.status).toBe(9009);
    });
  });

  // The shell script needs a shell; Windows runs the batch file instead.
  describe.skipIf(process.platform === 'win32')('the shell script', () => {
    it('names the folder of the extension in quotes that the shell keeps', async () => {
      const { tsShellScript } = await import('../../src/environment.ts');
      // A folder name with the characters that a shell reads as syntax inside double quotes.
      const { root, script } = tsFolder('ts-script-', path.join(`it's "$HOME" \`$(id)\``, 'ts.js'));
      const shell = path.join(root, 'ts');
      fs.writeFileSync(shell, tsShellScript(script), { mode: 0o755 });
      const result = spawnSync(shell, ['main.ts', 'a b'], { encoding: 'utf8' });
      expect(JSON.parse(result.stdout)).toEqual([script, 'main.ts', 'a b']);
      expect(result.status).toBe(3);
    });

    it('says where the README helps when the PATH has no node', async () => {
      const { tsShellScript, NO_NODE_MESSAGE } = await import('../../src/environment.ts');
      const { root, script } = tsFolder('ts-script-');
      const shell = path.join(root, 'ts');
      fs.writeFileSync(shell, tsShellScript(script), { mode: 0o755 });
      // The kernel starts /bin/sh by the path in the first line; a folder without node as PATH has no node.
      const result = spawnSync(shell, ['main.ts'], { encoding: 'utf8', env: withPath(root) });
      expect(result.stderr.trim()).toBe(NO_NODE_MESSAGE);
      expect(result.status).toBe(127);
    });
  });
});
