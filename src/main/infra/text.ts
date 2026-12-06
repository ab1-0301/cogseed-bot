const notice = '\n[… truncated …]\n';
export const estimatedTokens = (text: string) => Math.ceil(Buffer.byteLength(text) / 3);

export function utf8Prefix(text: string, bytes: number) {
  const buffer = Buffer.from(text);
  let end = Math.max(0, Math.min(bytes, buffer.length));
  while (end > 0 && end < buffer.length && (buffer[end]! & 0xc0) === 0x80) end--;
  return buffer.subarray(0, end).toString('utf8');
}

export function utf8Suffix(text: string, maxBytes: number) {
  const buffer = Buffer.from(text);
  let start = Math.max(0, buffer.length - Math.max(0, maxBytes));
  while (start < buffer.length && (buffer[start]! & 0xc0) === 0x80) start++;
  return buffer.subarray(start).toString('utf8');
}

export function clipTokens(text: string, budget: number) {
  const bytes = Math.max(0, Math.floor(budget) * 3);
  if (Buffer.byteLength(text) <= bytes) return text;
  if (bytes <= Buffer.byteLength(notice)) return utf8Prefix('[truncated]', bytes);
  const half = Math.floor((bytes - Buffer.byteLength(notice)) / 2);
  return utf8Prefix(text, half) + notice + utf8Suffix(text, half);
}
