# Change log

Each section lists the changes of one released version. The release workflow
takes the section of a version as the notes of its GitHub release.

## 0.3.7

**F5 compiles before the debug session, so every breakpoint binds in VS
Code 1.151.** VS Code 1.151 comes with a new version of its JavaScript
debugger. It reads the folders of the compiled files when a debug session
starts, and then learns of a new compiled file only from the file events of
VS Code. On Linux, VS Code sends no file event in a new folder such as
`node_modules/.cache/ts/`. `ts` compiled the program only after the session
started, so a program of the debug type `ts`, also one that Mindbug runs,
often did not stop at a breakpoint on the top level of a `.ts` file, and a
program without `package.json` or outside the open folder stopped at no
breakpoint. Now F5 checks and compiles the program before the session
starts, into a new folder for this session, and the debugger knows every
compiled file when the program starts. The extension deletes the folder
when the session ends. When `ts` would ask a question first, for example
whether to install the missing packages of a project, the session starts as
before, and `ts` asks in its terminal.

**The errors of F5 go to the Problems panel.** When `tsc` finds an error,
the program does not start, and VS Code shows the Problems panel with the
error. Before, `ts` printed it in the terminal of the session and ended. The
editor shows the errors of the open files already, so the panel gets one
entry for each error, also for an imported file that is not open.

**Restart compiles again.** The restart button of the debug toolbar starts a
new session, which compiles the files as they are now, also a new imported
file with its breakpoints.

**A global `ts` older than 0.3.7 is not used for F5.** It cannot compile
before the session, so the debug type `ts` runs the `ts` of the extension
until the global `ts` is updated with `npm install --global
@nimblescape/typescript`.

## 0.3.6

**`ts install --global` runs no npm when nothing changes.** Without a
terminal, for example in a script that updates a computer, `ts install
--global` ran `npm install --global typescript@<version>` each time, some
3 to 4 seconds, also when the global TypeScript had that version already.
Now it prints `TypeScript <version> is installed globally` and runs no npm.
When `ts` cannot read the TypeScript of VS Code, a global TypeScript newer
than the one of the build of `ts` stays, instead of being replaced by an
older one. In a terminal, the list of versions is the same as before.

**`ts install --global --dry-run`.** The new option prints what
`ts install --global` would do without a terminal, and installs nothing:
one line `<state> <version> <installed> (<reason>)`, for example
`install 6.0.4 6.0.3 (the TypeScript of VS Code 1.151.0)` with the exit
code 100, or `current 6.0.3 6.0.3 (the TypeScript of VS Code 1.150.0)` with
the exit code 0. A script can show the change of TypeScript only when there
is one (see [Updates in a script](https://github.com/nimblescape/typescript-vscode/blob/main/cli/README.md#updates-in-a-script)).

## 0.3.5

**The packages of a course install on Windows.** When `package.json`
listed packages that were not installed, `ts` asked whether to run
`npm ci`, and then the program ended without a message on Windows. `ts`
started `npm`, but on Windows npm is the batch file `npm.cmd`, which
Node.js finds and starts only through cmd. Now `ts` starts npm through cmd
on Windows, for `npm ci`, `npm install`, `ts install`, `ts init` and the
search for the global TypeScript. When npm cannot start, `ts` says so
instead of ending without a reason.

## 0.3.4

**`ts` finds the TypeScript of VS Code also after the change of VS Code to
pnpm.** The default version of the install question is the TypeScript of
the newest stable VS Code. Up to 0.3.3, `ts` read it only from the file
`extensions/package-lock.json` of VS Code on GitHub. VS Code now builds
its extensions with pnpm: VS Code 1.146 has the file
`extensions/pnpm-lock.yaml` instead, and the development version of VS
Code keeps the TypeScript of the extensions in the file `pnpm-lock.yaml` of
the whole repository. Since VS Code 1.146, `ts` offered the TypeScript that VS Code
shipped when `ts` was built, and named it "offline". Now `ts` reads the
three files and takes the newest form that names the TypeScript.

## 0.3.3

**A clear message when Node.js is missing.** When `node` was not on the
`PATH`, `ts` and F5 stopped without a clear reason: cmd printed only
"'node' is not recognized", and the program did not start. This happens,
for example, when the version manager fnm puts Node.js only on the `PATH`
of a shell that runs `fnm env`, and VS Code was started from the Start
menu. Now `ts` prints "ts: Node.js was not found on the PATH" with a link
to the README, which explains how to put Node.js on the `PATH` of VS Code.

## 0.3.2

**F5 works directly on Windows.** Up to 0.3.1, the debug type `ts` started
`ts` with a shell script, which cmd and PowerShell cannot run. On Windows,
no program started, and the debug session waited without a pause, also with
`stopOnEntry`; the extension nimblescape Mindbug, which starts programs with
the debug type `ts`, did not pause either. Now the extension also writes the
batch file `ts.cmd` next to the shell script and starts it on Windows, and
it finds a global `ts` of npm by its `ts.cmd`. The terminals of VS Code on
Windows get `ts` too: cmd and PowerShell run `ts.cmd`, and Git Bash runs the
shell script. A new CI job runs the tests of the debug type on Windows.

**Stop and Restart on Windows.** On Windows, Stop and Restart of a debug
session now end `ts` and the program at once. Windows has no signal
`SIGTERM`, and the polite request of the debugger ended neither `ts` nor
the program, so they went on. The next start of `ts` deletes the folder of
the run that ended so.

## 0.3.1

**`ts init` keeps every file an ES module after `npm install`.** Up to
0.3.0, `ts init` wrote only `tsconfig.json`, and the answer yes to its
question "Run npm install --save-dev @types/node now?" let npm write a
`package.json` without `"type"`. TypeScript then read every file of the
folder as CommonJS, and each `import` and `export` was an error (TS1295).
Now `ts init` first writes a `package.json` with `"type": "module"` when
the folder and the folders above have none and the types of Node.js are
missing, as it already did with TypeScript 7; npm adds `@types/node` to
that file. The same holds when you run the command later yourself.

**The cleanup of earlier runs deletes only folders of runs.** At its start,
`ts` deletes the folders that earlier runs left in
`node_modules/.cache/ts/`. Up to 0.3.0, it deleted every folder there whose
name started with a number and a dash, also through a symbolic link
`node_modules/.cache/ts` to another folder, where such a folder, for
example `2024-photos`, is no folder of a run. Now it deletes only real
folders with the name of a run. In the temporary folder of the system,
`ts` stops with a message when its folder `nimblescape-ts-<user ID>` is a
symbolic link.

**Ctrl+C stops a loop of the shell.** When Ctrl+C, `kill` or a closed
terminal ends the program, `ts` now ends by the same signal, as `node`
does. Up to 0.3.0, it ended with the exit code 130, and bash then went on
with a loop such as `for f in *.ts; do ts "$f"; done` or with the next
line of a script.

**A dev container no longer deletes a run of its host.** A dev container
and its host can share the folder of a project, each with its own process
IDs. Up to 0.3.0, a `ts` in the container deleted the folder of a run of
the host whose process ID did not exist in the container, while the
program still ran. Now the name of the folder of a run holds its machine,
and `ts` deletes a folder of another machine only when it is older than one
day.

**No slow editor with a wrong assignment folder.** The plugin lists at most
100 folders below an assignment root. A wrong root with many folders and
few TypeScript files, for example a home folder with a `package.json`, made
the TypeScript server list all its folders after each change of a file.

**The extension no longer starts the TypeScript extension.** Up to 0.3.0,
it started the TypeScript extension of VS Code in every window, also
without a TypeScript or JavaScript file, to give the plugin its settings.
Now it waits until VS Code starts the TypeScript extension for such a
file. At its start, the extension also no longer waits for `zsh`, which
names the folders of its Tab completion, and it asks the zsh of the
terminals, not another zsh on the `PATH`.

**The upgrade of an old global TypeScript asks once.** With a `prefix` in
`~/.npmrc`, npm installs a global package into another folder than the one
next to Node.js. Up to 0.3.0, an old TypeScript next to Node.js stayed the
one that `ts` used after the upgrade, and `ts` asked again, as often as you
answered yes. Now `ts` takes a global TypeScript 6 or newer from any of the
global folders, and after an upgrade it looks once more; when it still
finds the old one, it names its folder and stops.

**No wait for the network without a terminal.** When `ts` finds no
TypeScript and has no terminal, for example in a script, it now prints the
install command at once, with the TypeScript of VS Code when this `ts` was
built. Up to 0.3.0, it first asked GitHub for the newest version, which
could take 8 seconds on a slow network. In a terminal, the list of versions
now asks npm at the same time as GitHub.

**Smaller fixes.** `ts install` installs only a version number of
TypeScript 6 or newer as the default from the network. The script `ts` of
the extension also works when the folder of the extension holds a `$`, a
quote or a backtick. A folder whose name starts with two dots, such as
`..old`, now counts as inside the assignment root. `ts check` no longer
misreads a `tsconfig.json` with `,}` or `,]` inside a string. The plugin
checks that the TypeScript server has every method that it changes, before
it changes a project, so a future TypeScript costs the settings of `ts` in
the editor, not the updates of the project. The README now says that
`ts check` of a project with `references` writes what `tsc --build`
writes.

## 0.3.0

**Commands instead of options (not compatible with 0.2).** `ts` now has
command words, as npm has: `ts check [file]`, `ts init`, `ts install` and
`ts completion <shell>`. A command is the first word; every other first
word is the file to run, so `ts main.ts` works as before, and `ts ./check`
runs a file with the name of a command. `--version` and `--help` stay
options. The options of 0.2.0 to 0.2.2 are gone: `--check` is now
`ts check`, `--init` is `ts init`, `--completion` is `ts completion`, and
`--install-typescript` is `ts install --global`. Scripts and texts that
use them must change.

**`ts install` and `ts install --global`.** The new command `ts install`
(short `ts i`) installs what `ts` uses in the current folder, as
`npm install` does. When the nearest `package.json` lists packages, it
runs `npm ci` in its folder (with a `package-lock.json`, otherwise
`npm install`), without a question. Without such a `package.json`, `ts`
uses the global TypeScript, so `ts install` installs that one.
`ts install --global` (short `ts i -g`) always installs the global
TypeScript, also inside a project. In a terminal, both show the list of
versions, with the TypeScript of the newest VS Code selected, so Enter
installs the same version as `ts --install-typescript` did, and Esc
cancels. Without a terminal, for example in a script, they install the
TypeScript of the newest VS Code without a question.

**Upgrade of a global TypeScript that is too old.** When the global
TypeScript is older than TypeScript 6, which `ts` needs, `ts` no longer
only stops with an error. In a terminal, it asks whether to upgrade the
global TypeScript and then shows the list of versions, with the
recommended version selected. npm replaces the old version. Without a
terminal, `ts` stops with the error as before.

## 0.2.2

**A list for the TypeScript to install.** When `ts` finds no TypeScript,
it no longer asks you to type the version number. It shows the versions of
npm from TypeScript 6 on in a list, newest first, with the recommended
version selected: the TypeScript of the newest stable VS Code. The arrow
keys select a version, which is cyan (without color when the variable
`NO_COLOR` is set), Enter installs it globally with npm, and Esc cancels
and prints the command. A long list scrolls. Without a terminal, `ts`
prints the command as before.

## 0.2.1

**JavaScript files keep the settings of VS Code.** Before, the plugin gave
every file without `tsconfig.json` the settings of `ts`, so the script of
a web page lost the types of the browser: `document.` offered no
completions. Now the settings of `ts` apply only while a TypeScript file
without `tsconfig.json` is open; JavaScript files alone keep the settings
of VS Code. VS Code puts the open files without `tsconfig.json` of one
folder into one project, so a TypeScript file that is open makes its
JavaScript files use the settings of `ts` until it closes. JavaScript
files alone also keep the completions of VS Code: the filter of the
auto-imports applies only with the settings of `ts`, so in a Vite project
with JavaScript, the icons `Map` and `Image` of lucide-react stay
auto-imports.

**`ts` runs JavaScript files.** `ts main.js` checks the syntax of a
JavaScript file with `tsc` and runs it with Node.js, as `ts main.ts` does,
also when a `tsconfig.json` does not allow JavaScript. As in `tsc` and
Deno, `tsc` checks the types of a JavaScript file only with the comment
`// @ts-check`. A TypeScript file may import a JavaScript file.

**Projects of `ts` and standard projects.** A `tsconfig.json` makes its
folder a project of `ts` only when its `compilerOptions.plugins` names the
plugin, as `ts --init` now writes it:
`"plugins": [{ "name": "nimblescape-typescript-plugin" }]`. `tsc` and
Vite ignore the entry. Any other `tsconfig.json` is a standard project,
for example the one of a Vite template: `ts` checks it as `tsc` does, and
the plugin leaves its editor as TypeScript gives it, without the filter of
the auto-imports. So the editor shows the errors that `npm run build`
shows. A folder without `tsconfig.json` is a project of `ts`, as before.
A change of the entry applies in the editor when the TypeScript server
starts again (command "TypeScript: Restart TS Server").

**`prompt()`, `alert()` and `confirm()` in every project of `ts`.**
Before, `ts` and the editor knew the types of the three functions only in
a folder without `tsconfig.json`, so the `tsconfig.json` of `ts --init`
made them unknown names. Now `ts` and the plugin add them to every project
of `ts`, also with a `tsconfig.json`, as Deno has its globals in its
built-in library: the project needs no file for them. A project with the
types of the browser (`"lib"` with `"dom"`, or no `"lib"`) takes them from
the browser types. Plain `tsc` does not know them. In a course with
`@majikmate/ts-utils` and a `tsconfig.json` of `ts --init`, the
auto-import no longer offers its `prompt`, because `prompt` is global.

**Every file is an ES module, also with a `tsconfig.json`.** Without a
`package.json`, `ts` and the plugin now make every file an ES module also
in a project of `ts` with a `tsconfig.json`, as Deno does. Before, `module`
`nodenext` read every file there as CommonJS, so the `tsconfig.json` of
`ts --init` reported error TS1295 for every import. With TypeScript 7,
which cannot use this, such a project needs a real `package.json`.

**`ts --init` gives a project that works.** It writes only the
`tsconfig.json`, with `rewriteRelativeImportExtensions`, so an import names
the `.ts` file also in the editor, and with the entry of the plugin. With
TypeScript 7, it also writes a `package.json` with `"type": "module"` when
the folder and the folders above have none. When the folder cannot find
the types of Node.js, it asks to run `npm install --save-dev @types/node`.
It replaces no existing file.

**`ts --init --browser` is gone.** `ts` is for programs that run in
Node.js. Code for the browser belongs in a Vite project, whose template
brings its own `tsconfig.json`, or in plain JavaScript files.

**A `tsconfig.json` without a `package.json`.** `ts` now finds the type
packages of the project (`node_modules/@types`), as `tsc` and the editor
do; before, it reported error TS2688 for `"types": ["node"]`. A program of
such a project runs, also when its `module` makes `tsc` write CommonJS. A
project with a
`package.json` still finds a package that `"types"` names, such as
`vite/client`. With TypeScript 7,
the check of one file now also reads the declaration files of the project,
as with TypeScript 6.

**The extension shows no pop-up.** The notification "Run npm ci" is
gone: it was made for courses that set `typescript.tsdk`, and it also
appeared in every Vite project before `npm install`. A launch
configuration of type `ts` without `"request": "launch"` now opens
`launch.json` instead of an error message. The extension also no longer
starts for every folder with a `package.json`.

**Smaller fixes.** The message about packages that are not installed says
"in this folder" instead of "in .".

## 0.2.0

**The command `ts`.** `ts main.ts` checks a TypeScript file with `tsc`,
compiles it and runs it with Node.js, in one step; `ts` alone runs
`main.ts`. The words after the file are the arguments of the program. A
program can use `prompt()`, `alert()` and `confirm()` without an import. A
folder needs no `tsconfig.json` and no `package.json`: `ts` uses the
built-in defaults of `tsc` with the types and the module system of Node.js,
and every file is an ES module. `ts --check` only checks, `ts --init`
writes a `tsconfig.json` (`--browser` for code of the browser),
`ts --install-typescript` installs TypeScript globally, and
`ts --completion bash|zsh|fish` prints the Tab completion. `ts` uses the
TypeScript of the project, else the TypeScript of VS Code in its terminals,
else the global TypeScript, and offers to install one when it finds none.
The extension puts `ts` and its Tab completion into the terminals of
VS Code. `ts` is also the npm package `@nimblescape/typescript`, for
Linux and macOS.

**F5 with the debug type `ts`.** A launch configuration
`{ "type": "ts", "request": "launch", "program": "${file}" }` runs a file
with `ts` in the JavaScript debugger of VS Code, with breakpoints in the
`.ts` files, `stopOnEntry` (a pause at the first statement, as with
`node --inspect-brk`), and `prompt()` in the integrated terminal.
Without a `launch.json`, F5 offers "Run TypeScript file" for the file of
the active editor.

**The settings of `ts` in the editor.** A file without `tsconfig.json`
gets the settings of `ts` instead of those of VS Code, so the editor shows
the errors of `ts`: no types of the browser, the types of Node.js and of
`prompt()`, `alert()` and `confirm()`, and imports with the extension
`.ts`. The project of such a file also holds the other TypeScript files of
its assignment, so an auto-import finds a file that is not open.

**The imports of the assignment.** In a course with many assignments, the
auto-imports and the quick fixes "Add import" offer only the files of the
assignment of the file. The settings
`nimblescape.typescript.assignmentFolders` (default `workspace`) and
`nimblescape.typescript.entryFiles` (default `main.ts`) define the
assignment folders.

## 0.1.0

The first version.

**Auto-imports that a program needs.** A plugin of the TypeScript server
hides the auto-import completions of names that the program can use without
an import: an export whose name is a global name of the file, such as
`parseInt` of `es-toolkit/compat` next to the global `parseInt`, and an
export of a module whose only export is a global object, such as `log` of
`node:console` (`console`) and `exit` of `node:process` (`process`). The
plugin reads the program and uses no list of names. The exports of the files
of the project, of the packages and of the modules of Node.js stay, also
`on` and `once` of `node:events`. The plugin works with the TypeScript of
VS Code and with the TypeScript of the workspace (setting `typescript.tsdk`).

**Install hint.** When the `package.json` file of a folder of the workspace
lists `typescript` and `node_modules/typescript/lib/tsserver.js` is missing,
a hint offers **Run npm ci**, which runs `npm ci` (or `npm install` without
`package-lock.json`) in a terminal in the folder. When TypeScript is
installed, a second hint offers **Reload window**. The hint appears only in a
trusted workspace.

---

© 2026 Hannes Stauss (scalarion@nimblescape.com) ·
[MIT License](https://github.com/nimblescape/typescript-vscode/blob/main/LICENSE).
