export interface SyntaxSegment {
  text: string;
  cls?: string;
}

const KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'def', 'default',
  'delete', 'elif', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'fn', 'for', 'from',
  'func', 'function', 'if', 'impl', 'import', 'in', 'interface', 'let', 'match', 'new', 'none',
  'null', 'of', 'package', 'private', 'pub', 'public', 'readonly', 'return', 'select', 'static',
  'struct', 'switch', 'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void',
  'where', 'while', 'with', 'yield', 'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'UPDATE',
  'DELETE', 'JOIN', 'ORDER', 'BY', 'GROUP', 'LIMIT', 'AS', 'AND', 'OR', 'NOT',
]);

const TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Z][A-Za-z0-9_]*\b|\b[a-zA-Z_$][A-Za-z0-9_$]*(?=\s*\()|\b[a-zA-Z_$][A-Za-z0-9_$]*\b)/g;

const HASH_COMMENT_LANGS = new Set(['py', 'python', 'sh', 'bash', 'zsh', 'yaml', 'yml', 'toml', 'rb', 'ruby', 'shell']);

const TOKEN_CACHE_LIMIT = 128;
const tokenCache = new Map<string, SyntaxSegment[]>();

function isFollowedByParen(code: string, offset: number): boolean {
  const limit = Math.min(code.length, offset + 6);
  for (let j = offset; j < limit; j += 1) {
    const ch = code.charCodeAt(j);
    if (ch === 40) return true; // '('
    if (ch !== 32 && ch !== 9) return false; // space or tab
  }
  return false;
}

export function tokenizeCode(code: string, lang: string): SyntaxSegment[] {
  const lower = lang.toLowerCase();
  if (!code || lower === 'text' || lower === 'txt' || lower === 'plain') {
    return [{ text: code }];
  }

  const cacheKey = `${lower}\0${code}`;
  const cached = tokenCache.get(cacheKey);
  if (cached) {
    tokenCache.delete(cacheKey);
    tokenCache.set(cacheKey, cached);
    return cached;
  }

  const allowHashComment = HASH_COMMENT_LANGS.has(lower);
  const out: SyntaxSegment[] = [];
  let last = 0;

  TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(code)) !== null) {
    const start = match.index;
    const text = match[0];
    if (start > last) out.push({ text: code.slice(last, start) });

    const first = text.charCodeAt(0);
    let cls: string | undefined;
    if (first === 47 && (text.charCodeAt(1) === 47 || text.charCodeAt(1) === 42)) {
      cls = 'syn-cmt';
    } else if (first === 35) {
      cls = allowHashComment ? 'syn-cmt' : undefined;
    } else if (first === 34 || first === 39 || first === 96) {
      cls = 'syn-str';
    } else if (first >= 48 && first <= 57) {
      cls = 'syn-num';
    } else if (KEYWORDS.has(text)) {
      cls = 'syn-kw';
    } else if (first >= 65 && first <= 90) {
      cls = 'syn-typ';
    } else if (isFollowedByParen(code, start + text.length)) {
      cls = 'syn-fn';
    }

    out.push(cls ? { text, cls } : { text });
    last = start + text.length;
  }

  if (last < code.length) out.push({ text: code.slice(last) });

  if (tokenCache.size >= TOKEN_CACHE_LIMIT) {
    const oldest = tokenCache.keys().next().value;
    if (oldest !== undefined) tokenCache.delete(oldest);
  }
  tokenCache.set(cacheKey, out);
  return out;
}
