// SPDX-License-Identifier: MIT
// © 2026 Hannes Stauss (scalarion@nimblescape.com)
// Licensed under the MIT License. See LICENSE in the repository root for details.

/// <reference types="mocha" />
// Known bugs of VS Code (npm run test:vscode with NIMBLESCAPE_TEST_KNOWN_BUGS=1, .vscode-test.mjs, run "known-bugs"):
// the tests expect the bugs, so they pass while VS Code has them and fail when a version of VS Code fixes them. The
// workflow "VS Code versions" runs them once per week on VS Code Insiders, on Linux; no other run of the tests does.
//
// Since VS Code 1.151, js-debug keeps the list of the compiled files of outFiles for every session with the same
// outFiles, and learns of a later file only from the file events of VS Code. On Linux, VS Code sends no file event in a
// folder of the workspace that was created together with its parent after VS Code started (mkdir -p), also not to a
// watcher that starts after the folder exists. So js-debug mostly does not find a compiled file that a program writes
// into a new folder during the session, and does not stop at the breakpoints of its .ts file. VS Code 1.150 (js-debug
// 1.140) read the folders of outFiles again for each Node.js process of a session. The debug type ts compiles before the session for this reason
// (src/debugType.ts), and does not need the file events; its tests in debug.test.ts run with every version.
//
// A failure here means that this version of VS Code behaves differently: check the message, and remove the test of a
// bug that is fixed. The workspace is the one of the run "loose" (scripts/build-vscode-tests.mjs), a Git repository
// as a course is; each test works in a new folder in known/ and deletes it.

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A new folder for one test in the folder known/ of the workspace, and its removal. */
function newFolder(name: string): { folder: string; remove: () => void } {
  const workspace = vscode.workspace.workspaceFolders?.[0];
  assert.ok(workspace, 'the workspace is open');
  const folder = path.join(fs.realpathSync(workspace.uri.fsPath), 'known', `${name}-${Date.now()}`);
  fs.mkdirSync(folder, { recursive: true });
  return { folder, remove: () => fs.rmSync(folder, { recursive: true, force: true }) };
}

/** Collects the paths of the files and folders that a watcher of VS Code reports as created, relative to `base`. */
function watch(root: string, base: string): { created: string[]; dispose: () => void } {
  const created: string[] = [];
  const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(root), '**'));
  const listener = watcher.onDidCreate((uri) => void created.push(path.relative(base, uri.fsPath)));
  return {
    created,
    dispose: () => {
      listener.dispose();
      watcher.dispose();
    },
  };
}

/** The JavaScript of tsc for a main.ts of two lines, with its source map, by file name. */
function compiled(source: string): Record<string, string> {
  const map = { version: 3, file: 'main.js', sources: [source.replace(/\\/g, '/')], names: [], mappings: 'AAAA;AACA' };
  return {
    'main.js.map': JSON.stringify(map),
    'main.js': 'const word = "hello";\nconsole.log(word);\n//# sourceMappingURL=main.js.map\n',
  };
}

/**
 * Debugs a launcher that runs a compiled main.ts as ts runs a program: in a child process of Node.js, a child session
 * of js-debug. With `compileInSession`, the launcher writes the compiled files into `output` first, as ts did before
 * the compile before the session; otherwise they exist before the session starts. outFiles names only `output`.
 * Returns whether the program paused at the breakpoint on the second line of main.ts.
 */
async function pausesAtBreakpoint(folder: string, compileInSession: boolean): Promise<boolean> {
  fs.mkdirSync(folder);
  const source = path.join(folder, 'main.ts');
  fs.writeFileSync(source, 'const word = "hello";\nconsole.log(word);\n');
  // A folder with a new parent, as node_modules/.cache/ts/ of ts.
  const output = path.join(folder, 'cache', 'run');
  const files = compiled(source);
  const writeOutput = [
    'fs.mkdirSync(output, { recursive: true });',
    'for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(output, name), text);',
  ];
  const launcher = path.join(folder, 'launcher.cjs');
  fs.writeFileSync(
    launcher,
    [
      'const { spawnSync } = require("node:child_process");',
      'const fs = require("node:fs");',
      'const path = require("node:path");',
      `const output = ${JSON.stringify(output)};`,
      `const files = ${JSON.stringify(files)};`,
      ...(compileInSession ? writeOutput : []),
      'spawnSync(process.execPath, [path.join(output, "main.js")], { stdio: "inherit" });',
      '',
    ].join('\n'),
  );
  if (!compileInSession) {
    fs.mkdirSync(output, { recursive: true });
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(output, name), text);
  }
  const workspace = vscode.workspace.workspaceFolders?.[0];
  const reasons: string[] = [];
  const tracker = vscode.debug.registerDebugAdapterTrackerFactory('pwa-node', {
    createDebugAdapterTracker: () => ({
      onDidSendMessage: (message: { event?: string; body?: { reason?: string } }) => void (message.event === 'stopped' && reasons.push(String(message.body?.reason))),
    }),
  });
  let ended = false;
  const listener = vscode.debug.onDidTerminateDebugSession((session) => void (session.parentSession === undefined && (ended = true)));
  vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(source), new vscode.Position(1, 0)))]);
  try {
    assert.ok(
      await vscode.debug.startDebugging(workspace, {
        type: 'node',
        request: 'launch',
        name: 'Known bug',
        program: launcher,
        console: 'internalConsole',
        outFiles: [path.join(output, '**', '*.js')],
        resolveSourceMapLocations: [path.join(output, '**')],
      }),
      'the session starts',
    );
    // The program ends at once, unless it pauses.
    for (let waited = 0; waited < 30_000 && !ended && !reasons.includes('breakpoint'); waited += 100) await sleep(100);
    return reasons.includes('breakpoint');
  } finally {
    await vscode.debug.stopDebugging();
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
    listener.dispose();
    tracker.dispose();
  }
}

describe('known bugs of VS Code on Linux, which the debug type ts does not depend on', function () {
  before(async function () {
    if (process.platform !== 'linux') this.skip();
    // As in a window that a student opened before: VS Code watches the workspace, and the Git extension has opened the
    // repository of the course. Right after the start of VS Code, a watcher can still report a new folder.
    const git = await vscode.extensions.getExtension<{ getAPI(version: 1): { repositories: unknown[] } }>('vscode.git')?.activate();
    for (let waited = 0; waited < 60_000 && (git?.getAPI(1).repositories.length ?? 0) === 0; waited += 100) await sleep(100);
    assert.equal(git?.getAPI(1).repositories.length, 1, 'the Git extension opened the repository of the workspace');
    await sleep(3000);
  });

  it('VS Code sends no file event in a folder that was created together with its parent after VS Code started', async () => {
    const { folder, remove } = newFolder('watch');
    // The control: a folder that existed when VS Code started (scripts/build-vscode-tests.mjs). The other folder appears
    // together with its parent, as ts created node_modules/.cache/ts/runs/; its watcher starts after it exists.
    const existing = path.join(path.dirname(folder), 'existing');
    const created = path.join(folder, 'cache', 'runs');
    fs.mkdirSync(created, { recursive: true });
    const control = watch(existing, path.dirname(folder));
    const watched = watch(created, folder);
    try {
      await sleep(2000);
      // A new file each second for 10 seconds: a late event counts too.
      for (let i = 0; i < 10; i++) {
        fs.writeFileSync(path.join(existing, `${path.basename(folder)}-${i}.js`), '');
        fs.writeFileSync(path.join(created, `${i}.js`), '');
        await sleep(1000);
      }
      await sleep(2000);
      assert.notDeepEqual(control.created, [], 'VS Code reports the new files of a folder that existed when it started');
      assert.deepEqual(
        watched.created,
        [],
        'VS Code now reports the files of a folder that was created together with its parent after it started: remove this test',
      );
    } finally {
      control.dispose();
      watched.dispose();
      for (const name of fs.readdirSync(existing)) if (name.startsWith(path.basename(folder))) fs.rmSync(path.join(existing, name));
      remove();
    }
  });

  it('js-debug misses the breakpoint of a program whose compiled files appear in a new folder during the session', async () => {
    const { folder, remove } = newFolder('debug');
    try {
      // The control: the compiled files exist before the session, as the debug type ts does it.
      assert.equal(await pausesAtBreakpoint(path.join(folder, 'before'), false), true, 'the program pauses at the breakpoint');
      // ts before: the program compiled in the session, into a new folder with a new parent. About one session in three
      // still pauses (VS Code reports the new folder now and then), so only a pause in each of five sessions means that
      // the bug is fixed.
      const pauses: boolean[] = [];
      for (const attempt of [1, 2, 3, 4, 5]) pauses.push(await pausesAtBreakpoint(path.join(folder, `during${attempt}`), true));
      assert.ok(
        pauses.includes(false),
        'js-debug now stops at the breakpoint of a compiled file that appeared in a new folder during the session: remove this test',
      );
    } finally {
      remove();
    }
  });
});
