export interface TabComment {
  start: number;
  end: number;
  body: string;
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

const commentPattern = /\/\*[ \t]*@tab\b([\s\S]*?)\*\//g;

export function findTabComments(text: string): TabComment[] {
  const comments: TabComment[] = [];
  const re = new RegExp(commentPattern.source, "g");
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const raw = match[0];
    comments.push({
      start: match.index,
      end: match.index + raw.length,
      body: match[1] ?? "",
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
