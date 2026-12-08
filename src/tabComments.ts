export type CommentAction = "uncomment" | "delete";

export interface MarkerRule {
  marker: string;
  action: CommentAction;
}

export interface OperationRule {
  action: CommentAction;
  open: string;
  marker: string;
  close: string;
}

export interface CommentStyle {
  operations: OperationRule[];
}

export interface TabComment {
  start: number;
  end: number;
  body: string;
  marker: string;
  action: CommentAction;
}

export interface FileComments {
  rel: string;
  comments: TabComment[];
}

export interface Replacement {
  start: number;
  end: number;
  text: string;
}

export interface CommentFormat {
  open: string;
  marker: string;
  close: string;
}

export const DEFAULT_COMMENT_FORMAT = "/* @blink */";

export function commentFormat(configured: unknown): CommentFormat {
  const parsed = typeof configured === "string" ? parseCommentFormat(configured) : undefined;
  return parsed ?? parseCommentFormat(DEFAULT_COMMENT_FORMAT)!;
}

export function parseCommentFormat(format: string): CommentFormat | undefined {
  const trimmed = format.trim();
  if (!trimmed) {
    return undefined;
  }
  const ellipsis = trimmed.indexOf("...");
  if (ellipsis !== -1) {
    if (trimmed.indexOf("...", ellipsis + 3) !== -1) {
      return undefined;
    }
    return splitHead(trimmed.slice(0, ellipsis).trim(), trimmed.slice(ellipsis + 3).trim());
  }
  const tokens = trimmed.split(/[ \t]+/).filter((token) => token.length > 0);
  if (tokens.length < 3) {
    return undefined;
  }
  return {
    open: tokens[0],
    marker: tokens.slice(1, -1).join(" "),
    close: tokens[tokens.length - 1],
  };
}

function splitHead(head: string, close: string): CommentFormat | undefined {
  const tokens = head.split(/[ \t]+/).filter((token) => token.length > 0);
  if (tokens.length < 2 || !close) {
    return undefined;
  }
  return { open: tokens[0], marker: tokens.slice(1).join(" "), close };
}

export function parseDelimiters(format: string): { open: string; close: string; marker?: string } | undefined {
  const withMarker = parseCommentFormat(format);
  if (withMarker) {
    return withMarker;
  }
  const trimmed = format.trim();
  const ellipsis = trimmed.indexOf("...");
  if (ellipsis === -1 || trimmed.indexOf("...", ellipsis + 3) !== -1) {
    return undefined;
  }
  const open = trimmed.slice(0, ellipsis).trim();
  const close = trimmed.slice(ellipsis + 3).trim();
  if (!open || !close) {
    return undefined;
  }
  return { open, close };
}

export function normalizeMarkers(configured: unknown): MarkerRule[] {
  if (!Array.isArray(configured)) {
    return [];
  }
  const rules: MarkerRule[] = [];
  const seen = new Set<string>();
  for (const item of configured) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const record = item as { marker?: unknown; action?: unknown };
    const marker = typeof record.marker === "string" ? record.marker.trim() : "";
    const action = record.action;
    if (!marker || seen.has(marker) || (action !== "uncomment" && action !== "delete")) {
      continue;
    }
    seen.add(marker);
    rules.push({ marker, action });
  }
  return rules;
}

export function resolveStyle(
  formatConfigured: unknown,
  markersConfigured: unknown,
  operationsConfigured?: unknown,
): CommentStyle {
  const fromOperations = operationRules(operationsConfigured);
  if (fromOperations.length > 0) {
    return { operations: fromOperations };
  }
  const fallback = commentFormat(undefined);
  const delimiters = typeof formatConfigured === "string" ? parseDelimiters(formatConfigured) : undefined;
  const configured = normalizeMarkers(markersConfigured);
  const markers = configured.length > 0
    ? configured
    : [{ marker: delimiters?.marker ?? fallback.marker, action: "uncomment" as const }];
  const open = delimiters?.open ?? fallback.open;
  const close = delimiters?.close ?? fallback.close;
  return {
    operations: markers.map((rule) => ({ action: rule.action, open, marker: rule.marker, close })),
  };
}

function operationFormats(value: unknown): CommentFormat[] {
  const parsed: CommentFormat[] = [];
  const seen = new Set<string>();
  for (const format of formatStrings(value)) {
    const rule = parseCommentFormat(format);
    if (!rule) {
      continue;
    }
    const key = `${rule.open}\0${rule.marker}\0${rule.close}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    parsed.push(rule);
  }
  return parsed;
}

function formatStrings(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  if (!value || typeof value !== "object") {
    return [];
  }
  return formatStrings((value as { format?: unknown }).format);
}

export function operationRules(configured: unknown): OperationRule[] {
  if (!configured || typeof configured !== "object" || Array.isArray(configured)) {
    return [];
  }
  const record = configured as Record<string, unknown>;
  const rules: OperationRule[] = [];
  for (const action of ["delete", "uncomment"] as const) {
    for (const parsed of operationFormats(record[action])) {
      rules.push({ action, ...parsed });
    }
  }
  return rules;
}

function markerSource(marker: string): string {
  const boundary = /\w$/.test(marker) ? "\\b" : "";
  return `${escapeRegExp(marker)}${boundary}`;
}

export function commentSearchSource(style: CommentStyle): string {
  return style.operations
    .map((operation) => `${escapeRegExp(operation.open)}[ \\t]*${markerSource(operation.marker)}`)
    .join("|");
}

function escapeRegExp(value: string): string {
  return value.replace(/[|\\{}()[\]^$+*?.]/g, "\\$&");
}

export function findTabComments(text: string, style: CommentStyle = resolveStyle(undefined, undefined)): TabComment[] {
  const found: TabComment[] = [];
  for (const operation of style.operations) {
    const re = new RegExp(
      `${escapeRegExp(operation.open)}[ \\t]*${markerSource(operation.marker)}([\\s\\S]*?)${escapeRegExp(operation.close)}`,
      "g",
    );
    let match: RegExpExecArray | null;
    while ((match = re.exec(text))) {
      const raw = match[0];
      found.push({
        start: match.index,
        end: match.index + raw.length,
        body: match[1] ?? "",
        marker: operation.marker,
        action: operation.action,
      });
      if (match.index === re.lastIndex) {
        re.lastIndex += 1;
      }
    }
  }
  found.sort((a, b) => a.start - b.start || b.marker.length - a.marker.length || b.end - a.end);
  const comments: TabComment[] = [];
  let occupiedUntil = -1;
  for (const comment of found) {
    if (comment.start < occupiedUntil) {
      continue;
    }
    comments.push(comment);
    occupiedUntil = comment.end;
  }
  return comments;
}

export function commentAtOffset(comments: TabComment[], offset: number): TabComment | undefined {
  return comments.find((comment) => offset >= comment.start && offset <= comment.end);
}

export function normalizeDocumentText(text: string): string {
  const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return withoutBom.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function replacementFor(text: string, comment: TabComment): Replacement {
  let start = comment.start;
  let body = comment.body;
  const markerBreak = /^[ \t]*\r?\n/.exec(body);

  if (markerBreak) {
    const from = start === 0 ? -1 : start - 1;
    const lineStart = from < 0 ? 0 : text.lastIndexOf("\n", from) + 1;
    const before = text.slice(lineStart, start);
    if (/^[ \t]*$/.test(before)) {
      start = lineStart;
      body = body.slice(markerBreak[0].length);
    } else {
      body = `\n${body.slice(markerBreak[0].length)}`;
    }
  } else if (body.startsWith(" ") || body.startsWith("\t")) {
    body = body.slice(1);
  }

  body = body.replace(/[ \t]+$/, "");
  if (closerIsLastOnLine(text, comment.end)) {
    body = body.replace(/\r?\n$/, "");
  }
  return { start, end: comment.end, text: body };
}

export function deletionFor(text: string, comment: TabComment): Replacement {
  let start = comment.start;
  let end = comment.end;
  if (closerIsLastOnLine(text, end)) {
    const from = start === 0 ? -1 : start - 1;
    const lineStart = from < 0 ? 0 : text.lastIndexOf("\n", from) + 1;
    const before = text.slice(lineStart, start);
    if (/^[ \t]*$/.test(before)) {
      start = lineStart;
    }
    if (text.startsWith("\r\n", end)) {
      end += 2;
    } else if (text[end] === "\n" || text[end] === "\r") {
      end += 1;
    }
  }
  return { start, end, text: "" };
}

export function editFor(text: string, comment: TabComment): Replacement {
  return comment.action === "delete" ? deletionFor(text, comment) : replacementFor(text, comment);
}

function closerIsLastOnLine(text: string, commentEnd: number): boolean {
  if (commentEnd >= text.length) {
    return true;
  }
  const next = text[commentEnd];
  return next === "\n" || next === "\r";
}

export function locateNext(
  currentRel: string,
  cursorOffset: number,
  files: FileComments[],
): { rel: string; comment: TabComment } | undefined {
  const sorted = [...files]
    .map((file) => ({
      rel: file.rel,
      comments: [...file.comments].sort((a, b) => a.start - b.start),
    }))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const current = sorted.find((file) => file.rel === currentRel);
  const later = current?.comments.find((comment) => comment.start > cursorOffset);
  if (current && later) {
    return { rel: current.rel, comment: later };
  }

  const rest = [
    ...sorted.filter((file) => file.rel > currentRel && file.comments.length > 0),
    ...sorted.filter((file) => file.rel < currentRel && file.comments.length > 0),
  ];
  if (rest.length > 0) {
    return { rel: rest[0].rel, comment: rest[0].comments[0] };
  }

  if (current && current.comments.length > 0) {
    return { rel: current.rel, comment: current.comments[0] };
  }
  return undefined;
}

export function enabledExcludePatterns(configured: unknown): string[] {
  if (configured === undefined || configured === null) {
    return ["**/node_modules/**", "**/.git/**"];
  }
  if (typeof configured !== "object" || Array.isArray(configured)) {
    return ["**/node_modules/**", "**/.git/**"];
  }
  return Object.entries(configured as Record<string, unknown>)
    .filter(([, enabled]) => enabled === true)
    .map(([pattern]) => pattern);
}

export function excludeGlobs(patterns: readonly string[]): string[] {
  const globs: string[] = [];
  const seen = new Set<string>();
  const add = (glob: string) => {
    if (!seen.has(glob)) {
      seen.add(glob);
      globs.push(glob);
    }
  };

  for (const raw of patterns) {
    if (typeof raw !== "string") {
      continue;
    }
    const pattern = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (!pattern || pattern === ".") {
      continue;
    }
    const directoryOnly = pattern.endsWith("/");
    const stripped = pattern.replace(/\/+$/, "");
    const hasSlash = stripped.includes("/");
    const hasWildcard = /[*?[]/.test(stripped);
    if (!hasSlash && !hasWildcard && !directoryOnly) {
      add(`**/${stripped}`);
      add(`**/${stripped}/**`);
      continue;
    }
    if (!hasSlash && !hasWildcard && directoryOnly) {
      add(stripped);
      add(`${stripped}/**`);
      continue;
    }
    if (!hasSlash && hasWildcard) {
      add(`**/${stripped}`);
      continue;
    }
    if (pattern.endsWith("/")) {
      add(`${stripped}/**`);
      continue;
    }
    add(pattern);
    if (!hasWildcard && !pattern.endsWith("/**")) {
      add(`${stripped}/**`);
    }
  }
  return globs;
}

export function isExcluded(relPath: string, patterns: readonly string[]): boolean {
  const rel = relPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
  if (!rel || rel === ".") {
    return false;
  }
  return excludeGlobs(patterns).some((glob) => globToRegExp(glob).test(rel));
}

function globToRegExp(glob: string): RegExp {
  let source = "";
  let index = 0;
  while (index < glob.length) {
    if (glob.startsWith("**/", index)) {
      source += "(?:.*/)?";
      index += 3;
      continue;
    }
    if (glob.startsWith("**", index)) {
      source += ".*";
      index += 2;
      continue;
    }
    const char = glob[index];
    if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
    }
    index += 1;
  }
  return new RegExp(`^${source}$`);
}

export function parseRgFiles(stdout: string): string[] {
  const files: string[] = [];
  const seen = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    if (!line) {
      continue;
    }
    const match = /^(.*?):(\d+):/.exec(line);
    if (!match) {
      continue;
    }
    const file = match[1].replace(/\\/g, "/").replace(/^\.\//, "");
    if (!seen.has(file)) {
      seen.add(file);
      files.push(file);
    }
  }
  return files;
}
