export function extractJsonAfter(text: string, marker: string): unknown {
  const at = text.indexOf(marker);
  if (at < 0) {
    return undefined;
  }
  const start = text.indexOf('{', at + marker.length);
  if (start < 0) {
    return undefined;
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (c === '\\') {
        escaped = true;
      } else if (c === '"') {
        inString = false;
      }
      continue;
    }
    if (c === '"') {
      inString = true;
    } else if (c === '{') {
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

export function walk(value: unknown, visit: (key: string, node: Record<string, unknown>) => boolean | void): void {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const node = stack.pop();
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) {
        stack.push(node[i]);
      }
    } else if (node && typeof node === 'object') {
      const entries = Object.entries(node as Record<string, unknown>);
      for (let i = entries.length - 1; i >= 0; i--) {
        const [key, child] = entries[i]!;
        if (child && typeof child === 'object' && !Array.isArray(child)) {
          if (visit(key, child as Record<string, unknown>) === false) {
            continue;
          }
        }
        stack.push(child);
      }
    }
  }
}

export function textOf(value: unknown): string {
  if (!value || typeof value !== 'object') {
    return typeof value === 'string' ? value : '';
  }
  const v = value as Record<string, unknown>;
  if (typeof v.simpleText === 'string') {
    return v.simpleText;
  }
  if (typeof v.content === 'string') {
    return v.content;
  }
  if (Array.isArray(v.runs)) {
    return v.runs.map((r) => (r && typeof r === 'object' && typeof r.text === 'string' ? r.text : '')).join('');
  }
  return '';
}
