export type CommentAction = "uncomment" | "delete";

export interface MarkerRule {
  marker: string;
  action: CommentAction;
}

export interface CommentStyle {
  open: string;
  close: string;
  markers: MarkerRule[];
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
    open: tokens.slice(0, -2).join(" "),
    marker: tokens[tokens.length - 2],
    close: tokens[tokens.length - 1],
  };
}

function splitHead(head: string, close: string): CommentFormat | undefined {
  const splitAt = Math.max(head.lastIndexOf(" "), head.lastIndexOf("\t"));
  if (splitAt <= 0 || !close) {
    return undefined;
  }
  const open = head.slice(0, splitAt).trim();
  const marker = head.slice(splitAt + 1).trim();
  if (!open || !marker) {
    return undefined;
  }
  return { open, marker, close };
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

export function resolveStyle(formatConfigured: unknown, markersConfigured: unknown): CommentStyle {
  const fallback = commentFormat(undefined);
  const delimiters = typeof formatConfigured === "string" ? parseDelimiters(formatConfigured) : undefined;
  const configured = normalizeMarkers(markersConfigured);
  const markers = configured.length > 0
    ? configured
    : [{ marker: delimiters?.marker ?? fallback.marker, action: "uncomment" as const }];
  return {
    open: delimiters?.open ?? fallback.open,
    close: delimiters?.close ?? fallback.close,
    markers: [...markers].sort((a, b) => b.marker.length - a.marker.length),
  };
}

function markerSource(marker: string): string {
  const boundary = /\w$/.test(marker) ? "\\b" : "";
  return `${escapeRegExp(marker)}${boundary}`;
}

export function commentSearchSource(style: CommentStyle): string {
  const markers = style.markers.map((rule) => markerSource(rule.marker)).join("|");
  return `${escapeRegExp(style.open)}[ \\t]*(?:${markers})`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[|\\{}()[\]^$+*?.]/g, "\\$&");
}

export function findTabComments(text: string, style: CommentStyle = resolveStyle(undefined, undefined)): TabComment[] {
  const comments: TabComment[] = [];
  const markers = style.markers.map((rule) => markerSource(rule.marker)).join("|");
  const re = new RegExp(
    `${escapeRegExp(style.open)}[ \\t]*(${markers})([\\s\\S]*?)${escapeRegExp(style.close)}`,
    "g",
  );
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const raw = match[0];
    const marker = match[1] ?? "";
    const rule = style.markers.find((item) => item.marker === marker);
    if (!rule) {
      if (match.index === re.lastIndex) {
        re.lastIndex += 1;
      }
      continue;
    }
    comments.push({
      start: match.index,
      end: match.index + raw.length,
      body: match[2] ?? "",
      marker,
      action: rule.action,
    });
    if (match.index === re.lastIndex) {
      re.lastIndex += 1;
    }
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
