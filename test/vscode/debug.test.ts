// SPDX-License-Identifier: MIT
// © 2026 Hannes Stauss (scalarion@nimblescape.com)
// Licensed under the MIT License. See LICENSE in the repository root for details.

/// <reference types="mocha" />
// Tests in a real VS Code (npm run test:vscode, .vscode-test.mjs, run "loose"): debug sessions of the debug type ts
// with VS Code's JavaScript debugger. The workspace (written by scripts/build-vscode-tests.mjs in the temporary folder
// of the system) has a folder without tsconfig.json and package.json, whose runs lie in the temporary folder, a
// folder with a package.json, whose runs lie in its node_modules/.cache/ts/, a folder with a package.json whose
// node_modules is a symbolic link to the folder store/packages/, and a folder with a package.json without "type", whose
// programs are CommonJS; a project with a package.json lies next to the workspace folder. The workspace is a Git
// repository, as a course is: the Git extension of VS Code watches its folders, and on Linux VS Code then reports no
// file event in a folder that was created together with its parent, such as node_modules/.cache/ts/ (the reason for the
// compile before the session, src/debugType.ts). ts runs with the Node.js of the PATH and the TypeScript of VS Code. A
// tracker records the messages of js-debug: the output with "console": "internalConsole" and "outputCapture": "std",
// and where the program pauses.

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Message {
  type: string;
  event?: string;
  body?: Record<string, unknown>;
}

/** The messages that js-debug sent, with their sessions. */
const messages: { session: vscode.DebugSession; message: Message }[] = [];

let workspace: vscode.WorkspaceFolder;

before(() => {
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, 'the workspace is open');
  workspace = folder;
  vscode.debug.registerDebugAdapterTrackerFactory('pwa-node', {
    createDebugAdapterTracker: (session) => ({ onDidSendMessage: (message: Message) => void messages.push({ session, message }) }),
  });
});

afterEach(async () => {
  await vscode.debug.stopDebugging();
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
  messages.splice(0);
});

/** Waits until `check` returns a value. */
async function waitFor<T>(what: string, check: () => T | undefined, timeout = 60_000): Promise<T> {
  const end = Date.now() + timeout;
  for (;;) {
    const value = check();
    if (value !== undefined) return value;
    assert.ok(Date.now() < end, `waited for ${what}`);
    await sleep(100);
  }
}

/** Starts a configuration and returns the root session and a promise for its end. */
async function start(config: vscode.DebugConfiguration): Promise<{ root: vscode.DebugSession; ended: Promise<void> }> {
  let root: vscode.DebugSession | undefined;
  const started = vscode.debug.onDidStartDebugSession((session) => {
    if (!session.parentSession && !root) root = session;
  });
  assert.ok(await vscode.debug.startDebugging(workspace, config), 'the session starts');
  started.dispose();
  const session = await waitFor('the session', () => root);
  const ended = new Promise<void>((resolve) => {
    const listener = vscode.debug.onDidTerminateDebugSession((s) => {
      if (s.id === session.id) {
        listener.dispose();
        resolve();
      }
    });
  });
  return { root: session, ended };
}

/** A promise for the next root session that starts, and for its end. */
function nextRoot(): Promise<{ root: vscode.DebugSession; ended: Promise<void> }> {
  return new Promise((resolve) => {
    const started = vscode.debug.onDidStartDebugSession((session) => {
      if (session.parentSession) return;
      started.dispose();
      const ended = new Promise<void>((done) => {
        const listener = vscode.debug.onDidTerminateDebugSession((s) => {
          if (s.id === session.id) {
            listener.dispose();
            done();
          }
        });
      });
      resolve({ root: session, ended });
    });
  });
}

/** The errors of a file with a code of TypeScript, from the editor and from the compile before a session. */
const errorsOf = (uri: vscode.Uri, code: number) =>
  vscode.languages.getDiagnostics(uri).filter((diagnostic) => Number(typeof diagnostic.code === 'object' ? diagnostic.code.value : diagnostic.code) === code);

/** The text of the output of the sessions so far. */
const output = () =>
  messages
    .filter(({ message }) => message.event === 'output')
    .map(({ message }) => String(message.body?.output ?? ''))
    .join('');

/** The next pause of a program, with the top frame of its stack. */
async function nextPause(
  after = 0,
): Promise<{ session: vscode.DebugSession; threadId: number; reason: string; file: string; line: number; frameId: number }> {
  const stop = await waitFor('a pause', () => messages.slice(after).find(({ message }) => message.event === 'stopped'));
  const threadId = stop.message.body?.threadId as number;
  const trace = (await stop.session.customRequest('stackTrace', { threadId, startFrame: 0, levels: 1 })) as {
    stackFrames: { id: number; line: number; source?: { path?: string } }[];
  };
  const frame = trace.stackFrames[0];
  return {
    session: stop.session,
    threadId,
    reason: String(stop.message.body?.reason),
    file: frame?.source?.path ?? '',
    line: frame?.line ?? 0,
    frameId: frame?.id ?? 0,
  };
}

/**
 * Continues a pause after which the program runs to its end, and waits for the end of the session. When Node.js ends
 * right after the resume, its answer to the resume of js-debug can be lost; js-debug then answers "continue" with
 * "Unable to resume", although the program ran on (VS Code does not show this answer to the user). The output of the
 * program and the end of the session show that it ran on.
 */
async function continueToEnd(pause: { session: vscode.DebugSession; threadId: number }, ended: Promise<void>): Promise<void> {
  try {
    await pause.session.customRequest('continue', { threadId: pause.threadId });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'Unable to resume') throw error;
  }
  await ended;
}

/**
 * The frames of the stack that js-debug does not skip (skipFiles, or a place without a place in a .ts file), by the
 * path of their source. The labels between the parts of an asynchronous stack are no frames.
 */
async function ownFrames(session: vscode.DebugSession, threadId: number): Promise<string[]> {
  const { stackFrames } = (await session.customRequest('stackTrace', { threadId, startFrame: 0, levels: 50 })) as {
    stackFrames: { presentationHint?: string; source?: { path?: string; presentationHint?: string } }[];
  };
  return stackFrames
    .filter(({ presentationHint, source }) => !['deemphasize', 'label'].includes(presentationHint ?? '') && source?.presentationHint !== 'deemphasize')
    .map((frame) => frame.source?.path ?? '');
}

/** The scopes of a frame, each with the names of its variables. */
async function scopes(session: vscode.DebugSession, frameId: number): Promise<[string, string[]][]> {
  const { scopes } = (await session.customRequest('scopes', { frameId })) as { scopes: { name: string; variablesReference: number }[] };
  return Promise.all(
    scopes.map(async ({ name, variablesReference }): Promise<[string, string[]]> => {
      const { variables } = (await session.customRequest('variables', { variablesReference })) as { variables: { name: string }[] };
      return [name, variables.map((variable) => variable.name)];
    }),
  );
}

const file = (...parts: string[]) => path.join(workspace.uri.fsPath, ...parts);

/** A configuration of type ts whose output the tracker sees. */
const config = (program: string, more: Record<string, unknown> = {}): vscode.DebugConfiguration => ({
  name: 'Run',
  type: 'ts',
  request: 'launch',
  program,
  console: 'internalConsole',
  outputCapture: 'std',
  ...more,
});

describe('the debug type ts', () => {
  it('runs a file of a folder without tsconfig.json and package.json, in the folder of the file, with its arguments', async () => {
    const { root, ended } = await start(config(file('loose', 'main.ts'), { args: ['Bello'] }));
    await ended;
    assert.match(output(), /Bello: Woof/);
    // Windows gives the drive letter of the folder in upper case, VS Code in lower case.
    const cwd = fs.realpathSync(file('loose')).replace(/[/\\.]/g, '\\$&');
    assert.match(output(), new RegExp(`cwd ${cwd}`, process.platform === 'win32' ? 'i' : ''));
    // js-debug turns the configuration of type node into one of type pwa-node, with the command ts: on Windows, the
    // batch file ts.cmd.
    assert.equal(root.type, 'pwa-node');
    assert.match(String(root.configuration.runtimeExecutable), process.platform === 'win32' ? /ts\.cmd$/ : /ts$/);
  });

  it('shows a type error in the Problems panel, and starts no session', async () => {
    const broken = vscode.Uri.file(file('loose', 'broken.ts'));
    assert.equal(await vscode.debug.startDebugging(workspace, config(broken.fsPath)), false, 'no session starts');
    const [error] = await waitFor('the error of tsc', () => (errorsOf(broken, 2322).length > 0 ? errorsOf(broken, 2322) : undefined));
    assert.deepEqual([error.range.start.line, error.range.start.character, error.severity], [0, 6, vscode.DiagnosticSeverity.Error]);
    assert.match(error.message, /Type 'string' is not assignable to type 'number'/);
    assert.equal(messages.length, 0, 'js-debug sent nothing');
  });

  it('shows the error of an imported file that is not open once, also after the file opens and after another start', async () => {
    const main = vscode.Uri.file(file('errors', 'main.ts'));
    const helper = vscode.Uri.file(file('errors', 'helper.ts'));
    assert.equal(await vscode.debug.startDebugging(workspace, config(main.fsPath)), false);
    await waitFor('the error of the closed file', () => (errorsOf(helper, 2322).length === 1 ? true : undefined));
    // The editor shows the errors of an open file itself, so the entry of the compile goes when the file opens.
    await vscode.window.showTextDocument(helper);
    await waitFor('the error of the editor', () => (errorsOf(helper, 2322).length === 1 ? true : undefined));
    assert.equal(await vscode.debug.startDebugging(workspace, config(main.fsPath)), false);
    await sleep(2000);
    assert.equal(errorsOf(helper, 2322).length, 1, 'one entry for the error');
  });

  it('starts the session without the compile before it when ts would have to ask, and ts asks in the session', async () => {
    const { ended } = await start(config(file('missing', 'main.ts')));
    await ended;
    assert.match(output(), /The packages of this course are not installed \(shout\)/);
  });

  // ts pauses itself, as node --inspect-brk does, so js-debug reports the reason "pause". In CommonJS, the first
  // statement is Object.defineProperty(exports, "__esModule", ...) of tsc, which has no place in the .ts file; js-debug
  // steps over it (smartStep), as after node --inspect-brk, and reports the reason "step".
  const reason = (folder: string) => (folder === 'commonjs' ? 'step' : 'pause');

  for (const folder of ['loose', 'linked', 'commonjs']) {
    it(`pauses at the first statement of the program with stopOnEntry, in the folder "${folder}"`, async () => {
      const { ended } = await start(config(file(folder, 'main.ts'), { stopOnEntry: true }));
      const pause = await nextPause();
      assert.equal(pause.reason, reason(folder));
      assert.equal(fs.realpathSync(pause.file), fs.realpathSync(file(folder, 'main.ts')));
      // An ES module runs its imports before its first statement; in CommonJS, the import is the first statement.
      assert.equal(pause.line, folder === 'commonjs' ? 2 : 3);
      await continueToEnd(pause, ended);
      assert.match(output(), /Rex: Woof/);
    });
  }

  for (const folder of ['loose', 'commonjs']) {
    it(`pauses at the first statement and not in the function before it with stopOnEntry, in the folder "${folder}"`, async () => {
      const { ended } = await start(config(file(folder, 'sort.ts'), { stopOnEntry: true }));
      const pause = await nextPause();
      assert.deepEqual([pause.reason, fs.realpathSync(pause.file), pause.line], [reason(folder), fs.realpathSync(file(folder, 'sort.ts')), 5]);
      // The variables of the file are in the same scopes as without stopOnEntry: in an ES module, the scope of the
      // module; in CommonJS, the local scope of the function of Node.js, with its parameters.
      const found = await scopes(pause.session, pause.frameId);
      const globals = folder === 'commonjs' ? ['exports', 'require', 'module', '__filename', '__dirname', 'sort'] : ['sort'];
      assert.deepEqual(
        found.map(([name]) => name),
        [folder === 'commonjs' ? 'Local' : 'Module', 'Global'],
      );
      assert.deepEqual(globals.filter((name) => !found[0][1].includes(name)), [], found[0][1].join(' '));
      // The frames of ts below the program are skipped, also when the extension lies behind a symbolic link.
      const own = await ownFrames(pause.session, pause.threadId);
      assert.deepEqual(own.map((source) => fs.realpathSync(source)), [fs.realpathSync(file(folder, 'sort.ts'))]);
      const count = messages.length;
      await continueToEnd(pause, ended);
      assert.equal(messages.slice(count).some(({ message }) => message.event === 'stopped'), false, 'no second pause');
      assert.match(output(), /1 2 3/);
    });
  }

  // Each session has its own folder: the second compile does not touch the files of the paused run.
  it('runs a program while another run of it pauses', async () => {
    const first = await start(config(file('loose', 'sort.ts'), { stopOnEntry: true }));
    const pause = await nextPause();
    const count = messages.length;
    const second = await start(config(file('loose', 'sort.ts'), { name: 'Run again' }));
    await second.ended;
    const text = messages
      .slice(count)
      .filter(({ message }) => message.event === 'output')
      .map(({ message }) => String(message.body?.output ?? ''))
      .join('');
    assert.match(text, /1 2 3/);
    assert.doesNotMatch(text, /error TS/);
    await continueToEnd(pause, first.ended);
  });

  it('pauses at the first statement again after a restart, in a new session with a new compile', async () => {
    const { root, ended } = await start(config(file('commonjs', 'sort.ts'), { stopOnEntry: true }));
    const first = await nextPause();
    assert.deepEqual([first.reason, first.line], ['step', 5]);
    const count = messages.length;
    const restarted = nextRoot();
    await vscode.commands.executeCommand('workbench.action.debug.restart');
    // The Restart button starts the configuration again; ts runs nothing then, and the extension starts a new session.
    await ended;
    const next = await restarted;
    assert.notEqual(next.root.id, root.id);
    const second = await nextPause(count);
    assert.deepEqual([second.reason, fs.realpathSync(second.file), second.line], ['step', fs.realpathSync(file('commonjs', 'sort.ts')), 5]);
    await continueToEnd(second, next.ended);
    // The extension deletes the folder of each session, and the folders that it created for it.
    assert.equal(fs.existsSync(file('commonjs', 'node_modules')), false);
  });

  // The case that VS Code 1.151 broke on Linux: a .ts file that the program imports only since the last start. Its
  // compiled file lies in a folder that did not exist when the first session started, inside the Git repository of the
  // workspace, whose folders VS Code watches.
  it('stops at a breakpoint in a file that the program imports only since a restart, and runs the changed program', async () => {
    const main = vscode.Uri.file(file('restart', 'main.ts'));
    const added = vscode.Uri.file(file('restart', 'added.ts'));
    const text = fs.readFileSync(main.fsPath, 'utf8');
    try {
      vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(main, new vscode.Position(1, 0)))]);
      const { ended } = await start(config(main.fsPath));
      const first = await nextPause();
      assert.deepEqual([first.reason, first.line], ['breakpoint', 2]);
      const changed = 'import "./added.ts";\nconsole.log("second");\n';
      fs.writeFileSync(added.fsPath, 'const word = "added";\nconsole.log(word);\nexport {};\n');
      fs.writeFileSync(main.fsPath, changed);
      // VS Code shows the paused file in an editor, reads the new text of the file, and moves the breakpoints of the file
      // with it; the test sets them again on the lines that it means, after the editor has the new text.
      await waitFor('the new text in the editor', () => {
        const document = vscode.workspace.textDocuments.find((open) => open.uri.fsPath === main.fsPath);
        return document === undefined || document.getText() === changed ? true : undefined;
      });
      vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
      vscode.debug.addBreakpoints([
        new vscode.SourceBreakpoint(new vscode.Location(main, new vscode.Position(1, 0))),
        new vscode.SourceBreakpoint(new vscode.Location(added, new vscode.Position(0, 0))),
      ]);
      // The two breakpoints, where the test set them, for one second.
      const places = () =>
        JSON.stringify(
          vscode.debug.breakpoints.map((breakpoint) =>
            breakpoint instanceof vscode.SourceBreakpoint ? `${path.basename(breakpoint.location.uri.fsPath)}:${breakpoint.location.range.start.line}` : '',
          ),
        );
      const wanted = JSON.stringify(['main.ts:1', 'added.ts:0']);
      let since = Date.now();
      await waitFor(`the breakpoints ${wanted}`, () => {
        if (places() !== wanted) since = Date.now();
        return Date.now() - since >= 1000 ? true : undefined;
      });
      const count = messages.length;
      const restarted = nextRoot();
      await vscode.commands.executeCommand('workbench.action.debug.restart');
      await ended;
      const next = await restarted;
      // An ES module runs its imports first: the top level of added.ts, then the breakpoint of main.ts.
      const second = await nextPause(count);
      assert.deepEqual([second.reason, fs.realpathSync(second.file), second.line], ['breakpoint', fs.realpathSync(added.fsPath), 1]);
      const after = messages.length;
      await second.session.customRequest('continue', { threadId: second.threadId });
      const third = await nextPause(after);
      assert.deepEqual([third.reason, fs.realpathSync(third.file), third.line], ['breakpoint', fs.realpathSync(main.fsPath), 2]);
      await continueToEnd(third, next.ended);
      assert.match(output(), /added\n[^]*second/);
    } finally {
      fs.writeFileSync(main.fsPath, text);
      fs.rmSync(added.fsPath, { force: true });
    }
  });

  // ../outside is a project outside the workspace folder (scripts/build-vscode-tests.mjs).
  for (const folder of ['loose', 'project', 'linked', 'commonjs', path.join('..', 'outside')]) {
    it(`stops at the breakpoints of the .ts files, in the folder "${folder}"`, async () => {
      const main = vscode.Uri.file(file(folder, 'main.ts'));
      const dog = vscode.Uri.file(file(folder, 'dog.ts'));
      vscode.debug.addBreakpoints([
        new vscode.SourceBreakpoint(new vscode.Location(main, new vscode.Position(3, 0))),
        new vscode.SourceBreakpoint(new vscode.Location(dog, new vscode.Position(3, 0))),
      ]);
      const { ended } = await start(config(main.fsPath));
      const first = await nextPause();
      assert.deepEqual([first.reason, fs.realpathSync(first.file), first.line], ['breakpoint', fs.realpathSync(main.fsPath), 4]);
      const count = messages.length;
      await first.session.customRequest('continue', { threadId: first.threadId });
      const second = await nextPause(count);
      assert.deepEqual([second.reason, fs.realpathSync(second.file), second.line], ['breakpoint', fs.realpathSync(dog.fsPath), 4]);
      await continueToEnd(second, ended);
      assert.match(output(), /Rex: Woof/);
      // The extension deletes the folder of the session, and the folders that it created for it.
      if (folder === 'linked') assert.deepEqual(fs.readdirSync(file('store', 'packages')), ['.keep']);
      else assert.equal(fs.existsSync(file(folder, 'node_modules')), false);
    });
  }

  // The case that VS Code 1.151 broke on Linux (knownBugs.test.ts): outFiles of the configuration names no folder that
  // exists when the session starts, and the project has no node_modules/ yet. Before, ts created node_modules/.cache/ts/
  // in the session, and js-debug learned of it only from a file event, which VS Code did not send.
  it('stops at a breakpoint of the top level when outFiles of the configuration is empty, in a project without node_modules', async () => {
    const main = vscode.Uri.file(file('project', 'main.ts'));
    assert.equal(fs.existsSync(file('project', 'node_modules')), false);
    vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(main, new vscode.Position(3, 0)))]);
    const { ended } = await start(config(main.fsPath, { outFiles: [] }));
    const pause = await nextPause();
    assert.deepEqual([pause.reason, fs.realpathSync(pause.file), pause.line], ['breakpoint', fs.realpathSync(main.fsPath), 4]);
    await continueToEnd(pause, ended);
    assert.match(output(), /Rex: Woof/);
  });

  it('runs the program in the integrated terminal, where prompt() reads the keyboard, as a child session of ts', async () => {
    const answer = file('loose', 'answer.txt');
    fs.rmSync(answer, { force: true });
    const children: vscode.DebugSession[] = [];
    const started = vscode.debug.onDidStartDebugSession((session) => void (session.parentSession && children.push(session)));
    const { root, ended } = await start({ name: 'Run', type: 'ts', request: 'launch', program: file('loose', 'ask.ts') });
    // The terminal of the session appears when ts starts, and the session of the program when ts has compiled it.
    const terminal = await waitFor('the terminal', () => vscode.window.terminals.find((t) => t.name.includes('Run')));
    await waitFor('the session of the program', () => children[0]);
    // The program waits in prompt(); what the terminal gets before is not lost either.
    await sleep(500);
    terminal.sendText('Fido');
    await ended;
    started.dispose();
    assert.equal(fs.readFileSync(answer, 'utf8'), 'Fido');
    assert.ok(children.some((child) => child.parentSession?.id === root.id), 'the program is a child session of the session of ts');
  });

  it('runs the file of the active editor without a program, as F5 without launch.json does', async () => {
    await vscode.window.showTextDocument(vscode.Uri.file(file('project', 'main.ts')));
    const { name, type, request } = config('');
    const { ended } = await start({ name, type, request, console: 'internalConsole', outputCapture: 'std' });
    await ended;
    assert.match(output(), /Rex: Woof/);
  });
});
