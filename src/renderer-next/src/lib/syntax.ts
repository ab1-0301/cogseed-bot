interface SyntaxSegment {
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
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|([a-zA-Z_$][\w$]*)(?=\s*\()|[a-zA-Z_$][\w$]*/g;
const HASH_TOKEN_RE = new RegExp('#[^\\n]*|' + TOKEN_RE.source, 'g');

const HASH_COMMENT_LANGS = new Set(['py', 'python', 'sh', 'bash', 'zsh', 'yaml', 'yml', 'toml', 'rb', 'ruby', 'shell']);

const TOKEN_CACHE_LIMIT = 128;
const tokenCache = new Map<string, SyntaxSegment[]>();

export function tokenizeCode(code: string, lang: string, cacheable = true): SyntaxSegment[] {
  const lower = lang.toLowerCase();
  if (!code || lower === 'text' || lower === 'txt' || lower === 'plain') {
    return [{ text: code }];
  }

  const cacheKey = cacheable ? `${lower}\0${code}` : '';
  const cached = cacheable && tokenCache.get(cacheKey);
  if (cached) {
    tokenCache.delete(cacheKey);
    tokenCache.set(cacheKey, cached);
    return cached;
  }

  const tokens = HASH_COMMENT_LANGS.has(lower) ? HASH_TOKEN_RE : TOKEN_RE;
  const out: SyntaxSegment[] = [];
  let last = 0;

  tokens.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tokens.exec(code)) !== null) {
    const start = match.index;
    const text = match[0];
    if (start > last) out.push({ text: code.slice(last, start) });

    const first = text.charCodeAt(0);
    let cls: string | undefined;
    if (first === 47 || first === 35) {
      cls = 'syn-cmt';
    } else if (first === 34 || first === 39 || first === 96) {
      cls = 'syn-str';
    } else if (first >= 48 && first <= 57) {
      cls = 'syn-num';
    } else if (KEYWORDS.has(text)) {
      cls = 'syn-kw';
    } else if (first >= 65 && first <= 90) {
      cls = 'syn-typ';
    } else if (match[1]) {
      cls = 'syn-fn';
    }

    out.push(cls ? { text, cls } : { text });
    last = start + text.length;
  }

  if (last < code.length) out.push({ text: code.slice(last) });

  if (cacheable) {
    if (tokenCache.size >= TOKEN_CACHE_LIMIT) tokenCache.delete(tokenCache.keys().next().value!);
    tokenCache.set(cacheKey, out);
  }
  return out;
}
