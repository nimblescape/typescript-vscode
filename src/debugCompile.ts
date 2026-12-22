// SPDX-License-Identifier: MIT
// © 2026 Hannes Stauss (scalarion@nimblescape.com)
// Licensed under the MIT License. See LICENSE in the repository root for details.

// The compile before a debug session of the debug type ts: the extension runs `ts --debug-output=<folder> -- <file>`,
// which checks and compiles the program into a new folder for this session, before js-debug starts. js-debug reads the
// compiled files and their source maps from outFiles when the session starts, so it sets every breakpoint of a .ts
// file before the program runs, without the file events of VS Code.
//
// The errors of tsc go to the Problems panel, and the program does not start. The editor already shows the errors of
// the open files (the TypeScript extension of VS Code with the plugin of ts), so the compile adds only the errors that
// the editor does not show, for example those of an imported file that is not open. When such a file opens, the
// editor takes over, and the compile removes its entries of the file.

import { execFile } from 'node:child_process';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { NEEDS_TERMINAL } from './cli/run.ts';
import { NO_NODE_MESSAGE } from './environment.ts';

/**
 * The result of the compile before a session: compiled, errors (shown in the Problems panel or in a message), or a
 * question of ts (missing packages or TypeScript), which ts can ask only in the terminal of a session.
 */
export type CompileResult = 'compiled' | 'errors' | 'needsTerminal';

/** One error of tsc, as tsc writes it without --pretty. */
export interface TscDiagnostic {
  file?: string;
  line: number;
  column: number;
  category: 'error' | 'warning' | 'message';
  code: number;
  message: string;
}

const LOCATED = /^(.+)\((\d+),(\d+)\): (error|warning|message) TS(\d+): (.*)$/;
const GENERAL = /^(error|warning|message) TS(\d+): (.*)$/;

/** Reads the errors of tsc from its output without --pretty; the lines below an error that start with a space belong to it. */
export function parseTscOutput(output: string, cwd: string): TscDiagnostic[] {
  const diagnostics: TscDiagnostic[] = [];
  for (const line of output.split(/\r?\n/)) {
    const located = LOCATED.exec(line);
    if (located) {
      const [, file, row, column, category, code, message] = located;
      diagnostics.push({ file: path.resolve(cwd, file), line: Number(row), column: Number(column), category: category as TscDiagnostic['category'], code: Number(code), message });
      continue;
    }
    const general = GENERAL.exec(line);
    if (general) {
      const [, category, code, message] = general;
      diagnostics.push({ line: 1, column: 1, category: category as TscDiagnostic['category'], code: Number(code), message });
      continue;
    }
    const last = diagnostics.at(-1);
    if (last && /^\s/.test(line) && line.trim() !== '') last.message += `\n${line.trim()}`;
  }
  return diagnostics;
}

/** The severity in VS Code of a category of tsc. */
function severity(category: TscDiagnostic['category']): vscode.DiagnosticSeverity {
  if (category === 'error') return vscode.DiagnosticSeverity.Error;
  return category === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information;
}

/** The code of a diagnostic of the TypeScript extension of VS Code, as a number. */
function codeOf(diagnostic: vscode.Diagnostic): number | undefined {
  const code = typeof diagnostic.code === 'object' ? diagnostic.code.value : diagnostic.code;
  return code === undefined ? undefined : Number(code);
}

/** The errors of the compiles before debug sessions in the Problems panel. */
export class CompileDiagnostics implements vscode.Disposable {
  private readonly collection = vscode.languages.createDiagnosticCollection('ts');
  private readonly opened = vscode.workspace.onDidOpenTextDocument((document) => this.collection.delete(document.uri));

  /** Shows the errors that the editor does not show already; returns how many errors the Problems panel has for this compile. */
  show(diagnostics: readonly TscDiagnostic[]): number {
    this.collection.clear();
    const byFile = new Map<string, vscode.Diagnostic[]>();
    let shown = 0;
    for (const item of diagnostics) {
      if (item.file === undefined) continue;
      const uri = vscode.Uri.file(item.file);
      const position = new vscode.Position(item.line - 1, item.column - 1);
      const already = vscode.languages.getDiagnostics(uri).some((existing) => existing.range.start.line === position.line && codeOf(existing) === item.code);
      if (already) {
        shown++;
        continue;
      }
      // Also an open file whose error the editor does not show (yet) gets the entry: no error may stay hidden.
      const diagnostic = new vscode.Diagnostic(new vscode.Range(position, position), item.message, severity(item.category));
      diagnostic.code = item.code;
      diagnostic.source = 'ts';
      const list = byFile.get(uri.toString()) ?? [];
      list.push(diagnostic);
      byFile.set(uri.toString(), list);
      shown++;
    }
    for (const [uri, list] of byFile) this.collection.set(vscode.Uri.parse(uri), list);
    return shown;
  }

  clear(): void {
    this.collection.clear();
  }

  dispose(): void {
    this.opened.dispose();
    this.collection.dispose();
  }
}

/** The environment of the compile: the one of the session, without the variable that marks the session itself. */
function compileEnvironment(env: Record<string, string | null> | undefined, drop: readonly string[]): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { ...process.env };
  for (const [name, value] of Object.entries(env ?? {})) {
    if (value === null) delete result[name];
    else result[name] = value;
  }
  for (const name of drop) delete result[name];
  return result;
}

/**
 * Runs `node <script of ts> --debug-output=<folder> -- <program>` with the Node.js of the PATH, as the command ts does,
 * without a shell, so no character of a path counts as syntax, also on Windows, where the command ts is a batch file.
 */
export async function compileForSession(options: {
  script: string;
  program: string;
  folder: string;
  cwd: string;
  env: Record<string, string | null> | undefined;
  drop: readonly string[];
  diagnostics: CompileDiagnostics;
}): Promise<CompileResult> {
  const { script, program, folder, cwd, env, drop, diagnostics } = options;
  const output = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: `Compiling ${path.basename(program)}` },
    () =>
      new Promise<{ code: number | string; text: string }>((resolve) => {
        execFile(
          'node',
          [script, `--debug-output=${folder}`, '--', program],
          { cwd, env: compileEnvironment(env, drop), maxBuffer: 64 * 1024 * 1024, windowsHide: true },
          (error, stdout, stderr) => resolve({ code: error === null ? 0 : (error.code ?? 1), text: `${stdout}${stderr}` }),
        );
      }),
  );
  if (output.code === 0) {
    diagnostics.clear();
    return 'compiled';
  }
  if (output.code === NEEDS_TERMINAL) return 'needsTerminal';
  if (output.code === 'ENOENT') {
    void vscode.window.showErrorMessage(NO_NODE_MESSAGE);
    return 'errors';
  }
  const shown = diagnostics.show(parseTscOutput(output.text, cwd));
  if (shown > 0) {
    await vscode.commands.executeCommand('workbench.actions.view.problems');
  } else {
    // An error without a file, for example a broken tsconfig.json.
    void vscode.window.showErrorMessage(output.text.trim() || `ts ended with the exit code ${output.code}.`);
  }
  return 'errors';
}
