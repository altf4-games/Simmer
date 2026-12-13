export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface Usage {
  input: number;
  output: number;
  /** Total billed/counted tokens. Gemini counts thinking tokens here beyond input + output. */
  total: number;
}

export interface HttpRequestSpec {
  url: string;
  method: 'POST' | 'GET';
  headers: Record<string, string>;
  body: string;
}

export interface LimitEvent {
  scope: 'session' | 'weekly' | 'rate' | 'unknown';
  resetAt: number | null;
  text: string;
}

/** What every adapter returns to the loop (CLAUDE.md §7). */
export interface AdapterResult {
  text: string | null;
  /** claude_code_cli returns a unified diff instead of text. */
  patch?: string | null;
  usage: Usage | null;
  status: number;
  headers: Record<string, string>;
  body: string;
  limitEvent?: LimitEvent | null;
}

export interface ProviderAdapter {
  call(req: { messages: ChatMessage[]; maxTokens: number; model: string }): Promise<AdapterResult>;
}
