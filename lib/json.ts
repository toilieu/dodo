/** Robustly extract JSON from LLM output (code fences, prose around it, trailing commas...). */
export function parseLooseJson(text: string): any {
  if (!text) throw new Error('Empty model response');
  let t = text.trim();
  // strip <think>...</think> blocks from reasoning models
  t = t.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();

  const tryParse = (s: string) => {
    try {
      return JSON.parse(s);
    } catch {
      try {
        return JSON.parse(s.replace(/,\s*([}\]])/g, '$1'));
      } catch {
        return undefined;
      }
    }
  };

  let v = tryParse(t);
  if (v !== undefined) return v;

  // find the outermost {...} or [...]
  for (const [open, close] of [
    ['{', '}'],
    ['[', ']'],
  ]) {
    const a = t.indexOf(open);
    const b = t.lastIndexOf(close);
    if (a >= 0 && b > a) {
      v = tryParse(t.slice(a, b + 1));
      if (v !== undefined) return v;
    }
  }
  throw new Error('Could not parse JSON from model response: ' + t.slice(0, 200));
}
