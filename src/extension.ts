import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import {
  commentAtOffset,
  commentSearchSource,
  editFor,
  enabledExcludePatterns,
  excludeGlobs,
  findTabComments,
  isExcluded,
  locateNext,
  normalizeDocumentText,
  parseRgFiles,
  resolveStyle,
  type CommentStyle,
  type FileComments,
  type TabComment,
} from "./tabComments";

const MAX_SCAN_BYTES = 1_048_576;

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("blinkComments.nextOrUncomment", () => nextOrUncomment()),
  );
}

export function deactivate(): void {}

async function nextOrUncomment(): Promise<void> {
  try {
    await uncommentOrJump();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(`Blink Comments: ${message}`);
  }
}

async function uncommentOrJump(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    return;
  }

  const document = editor.document;
  const style = styleFor(document.uri);
  const cursor = document.offsetAt(editor.selection.active);
  const comments = findTabComments(document.getText(), style);
  const inside = commentAtOffset(comments, cursor);
  if (inside) {
    const text = document.getText();
    const replacement = editFor(text, inside);
    const range = new vscode.Range(
      document.positionAt(replacement.start),
      document.positionAt(replacement.end),
    );
    await editor.edit((builder) => builder.replace(range, replacement.text));
    return;
  }

  const later = comments.find((comment) => comment.start > cursor);
  if (later) {
    selectComment(editor, document, later);
    return;
  }

  const inProject = !document.isUntitled && (vscode.workspace.workspaceFolders?.length ?? 0) > 0;
  if (!inProject) {
    const first = comments[0];
    if (!first) {
      void vscode.window.showInformationMessage(missingCommentMessage(style));
      return;
    }
    selectComment(editor, document, first);
    return;
  }

  const currentRel = relativePath(document.uri);
  const others = await commentsInOtherFiles(document.uri);
  const files: FileComments[] = [{ rel: currentRel, comments }, ...others];
  const next = locateNext(currentRel, cursor, files);
  if (!next) {
    void vscode.window.showInformationMessage(missingCommentMessage(style));
    return;
  }
  if (next.rel === currentRel) {
    selectComment(editor, document, next.comment);
    return;
  }

  const uri = others.find((file) => file.rel === next.rel)?.uri;
  if (!uri) {
    void vscode.window.showInformationMessage(missingCommentMessage(style));
    return;
  }
  await revealComment(uri, next.comment);
}

interface FileWithUri extends FileComments {
  uri: vscode.Uri;
}

async function commentsInOtherFiles(current: vscode.Uri): Promise<FileWithUri[]> {
  const uris = await candidateUris(current);
  const files: FileWithUri[] = [];
  const seen = new Set<string>([current.toString()]);

  for (const uri of uris) {
    const key = uri.toString();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const text = await textOf(uri);
    if (text === undefined) {
      continue;
    }
    const comments = findTabComments(text, styleFor(uri));
    if (comments.length === 0) {
      continue;
    }
    const rel = relativePath(uri);
    if (files.some((file) => file.rel === rel)) {
      continue;
    }
    files.push({ rel, comments, uri });
  }
  return files;
}

async function candidateUris(current: vscode.Uri): Promise<vscode.Uri[]> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 0) {
    return [];
  }

  const fromRg = await ripgrepUris(folders);
  const uris = fromRg ?? (await fallbackUris(folders));
  const open = vscode.workspace.textDocuments
    .map((document) => document.uri)
    .filter((uri) => uri.scheme === "file" && !uriExcluded(uri));
  return [...uris, ...open].filter((uri) => uri.scheme === "file" && uri.toString() !== current.toString() && !uriExcluded(uri));
}

async function fallbackUris(folders: readonly vscode.WorkspaceFolder[]): Promise<vscode.Uri[]> {
  const uris: vscode.Uri[] = [];
  for (const folder of folders) {
    const exclude = findFilesExclude(excludePatterns(folder));
    const found = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, "**/*"), exclude);
    uris.push(...found);
  }
  return uris;
}

function findFilesExclude(patterns: readonly string[]): string | undefined {
  const globs = excludeGlobs(patterns).filter((glob) => !/[{},]/.test(glob));
  if (globs.length === 0) {
    return undefined;
  }
  if (globs.length === 1) {
    return globs[0];
  }
  return `{${globs.join(",")}}`;
}

async function ripgrepUris(folders: readonly vscode.WorkspaceFolder[]): Promise<vscode.Uri[] | undefined> {
  const uris: vscode.Uri[] = [];
  for (const folder of folders) {
    const patterns = excludePatterns(folder);
    const style = styleFor(folder.uri);
    const stdout = await runRg(folder.uri.fsPath, patterns, style);
    if (stdout === undefined) {
      return undefined;
    }
    for (const rel of parseRgFiles(stdout)) {
      if (isExcluded(rel, patterns)) {
        continue;
      }
      uris.push(vscode.Uri.joinPath(folder.uri, ...rel.split("/").filter((part) => part.length > 0)));
    }
  }
  return uris;
}

function runRg(cwd: string, patterns: readonly string[], style: CommentStyle): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      rgCommand(),
      rgArgs(patterns, style),
      { cwd, maxBuffer: 32 * 1024 * 1024, encoding: "utf8" },
      (error, stdout) => {
        if (!error) {
          resolve(stdout);
          return;
        }
        if (Number(error.code) === 1) {
          resolve(stdout ?? "");
          return;
        }
        console.error("Blink Comments: ripgrep failed, falling back to workspace scan.", error);
        resolve(undefined);
      },
    );
  });
}

function rgArgs(patterns: readonly string[], style: CommentStyle): string[] {
  const args = ["-n", "--no-heading", "--color", "never"];
  for (const glob of excludeGlobs(patterns)) {
    args.push("-g", `!${glob}`);
  }
  args.push("-e", commentSearchSource(style), ".");
  return args;
}

function styleFor(scope: vscode.Uri): CommentStyle {
  const config = vscode.workspace.getConfiguration("blinkComments", scope);
  const operations = config.inspect("operations");
  const markers = config.inspect("markers");
  const operationsCustom = operations?.workspaceFolderValue ?? operations?.workspaceValue ?? operations?.globalValue;
  const markersCustom = markers?.workspaceFolderValue ?? markers?.workspaceValue ?? markers?.globalValue;
  if (operationsCustom !== undefined) {
    return resolveStyle(undefined, undefined, operationsCustom);
  }
  if (markersCustom !== undefined) {
    return resolveStyle(config.get("format"), markersCustom);
  }
  return resolveStyle(config.get("format"), undefined, config.get("operations"));
}

function missingCommentMessage(style: CommentStyle): string {
  const patterns = style.operations.map((operation) => `${operation.open} ${operation.marker} ${operation.close}`);
  return `No ${patterns.join(" or ")} comment found`;
}

function excludePatterns(folder: vscode.WorkspaceFolder): string[] {
  return enabledExcludePatterns(vscode.workspace.getConfiguration("blinkComments", folder.uri).get("exclude"));
}

function uriExcluded(uri: vscode.Uri): boolean {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  if (!folder) {
    return true;
  }
  const rel = path.relative(folder.uri.fsPath, uri.fsPath).replace(/\\/g, "/");
  if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
    return true;
  }
  return isExcluded(rel, excludePatterns(folder));
}

function rgCommand(): string {
  const name = process.platform === "win32" ? "rg.exe" : "rg";
  const bundled = path.join(vscode.env.appRoot, "node_modules", "@vscode/ripgrep", "bin", name);
  return fs.existsSync(bundled) ? bundled : name;
}

async function textOf(uri: vscode.Uri): Promise<string | undefined> {
  const open = vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri.toString());
  if (open) {
    return open.getText();
  }
  try {
    const bytes = await vscode.workspace.fs.readFile(uri);
    if (bytes.byteLength > MAX_SCAN_BYTES || bytes.includes(0)) {
      return undefined;
    }
    return normalizeDocumentText(Buffer.from(bytes).toString("utf8"));
  } catch {
    return undefined;
  }
}

function relativePath(uri: vscode.Uri): string {
  return vscode.workspace.asRelativePath(uri, true).replace(/\\/g, "/");
}

function selectComment(editor: vscode.TextEditor, document: vscode.TextDocument, comment: TabComment): void {
  const start = document.positionAt(comment.start);
  const end = document.positionAt(comment.end);
  editor.selection = new vscode.Selection(start, end);
  editor.revealRange(new vscode.Range(start, end), vscode.TextEditorRevealType.InCenter);
}

async function revealComment(uri: vscode.Uri, comment: TabComment): Promise<void> {
  const document = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(document);
  selectComment(editor, document, comment);
}
