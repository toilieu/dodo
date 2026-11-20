import type { Endpoint } from './types';

export type ChatContent =
  | string
  | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: ChatContent;
}

function url(base: string, path: string) {
  return base.replace(/\/+$/, '') + path;
}

function headers(ep: Endpoint): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (ep.apiKey) h.Authorization = `Bearer ${ep.apiKey}`;
  return h;
}

/** Minimal OpenAI-compatible /chat/completions client (llama.cpp, Ollama, LM Studio, OpenAI, OpenRouter, Gemini...). */
export async function chat(ep: Endpoint, messages: ChatMessage[], opts: { json?: boolean } = {}): Promise<string> {
  if (!ep.baseUrl) throw new Error('Endpoint base URL is not configured');
  const body: any = {
    model: ep.model || 'local',
    messages,
    temperature: ep.temperature,
    max_tokens: ep.maxTokens,
    stream: false,
  };
  if (opts.json && ep.jsonMode) body.response_format = { type: 'json_object' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(10, ep.timeoutSec) * 1000);
  try {
    const res = await fetch(url(ep.baseUrl, '/chat/completions'), {
      method: 'POST',
      headers: headers(ep),
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const txt = await res.text();
    if (!res.ok) {
      let hint = '';
      if (res.status === 403 && /11434/.test(ep.baseUrl))
        hint = ' (Ollama: set OLLAMA_ORIGINS="chrome-extension://*,moz-extension://*")';
      throw new Error(`HTTP ${res.status}${hint}: ${txt.slice(0, 300)}`);
    }
    const data = JSON.parse(txt);
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map((c: any) => c?.text ?? '').join('');
    throw new Error('Unexpected response: ' + txt.slice(0, 300));
  } catch (e: any) {
    if (e?.name === 'AbortError') throw new Error(`Request timed out after ${ep.timeoutSec}s`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** GET /models — used by "Test connection" in options. */
export async function listModels(ep: Endpoint): Promise<string[]> {
  const res = await fetch(url(ep.baseUrl, '/models'), { headers: headers(ep) });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return (data?.data ?? data?.models ?? []).map((m: any) => m.id ?? m.name ?? String(m));
}
