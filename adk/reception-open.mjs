import { BaseLlm } from '@google/adk';

const endpoints = {
  nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions'
};
const failed = code => Object.assign(new Error('Chat provider request failed'), { code });

async function* events(stream) {
  let pending = '';
  for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
    pending += chunk;
    if (pending.length > 256000) throw failed('format');
    let end;
    while ((end = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, end).trim();
      pending = pending.slice(end + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      if (data) yield JSON.parse(data);
    }
  }
}

// ADK model adapter. The browser cannot supply a base URL, authorization header or tool call.
export class OpenChat extends BaseLlm {
  constructor(desk, key, signal, onRequest, message) {
    super({ model: desk.model });
    this.request = async () => {
      if (!Object.hasOwn(endpoints, desk.provider) || !key) throw failed('credential');
      signal.throwIfAborted();
      if (this.requested) throw failed('execution');
      this.requested = true;
      onRequest?.();
      const response = await fetch(endpoints[desk.provider], {
        method: 'POST', signal, redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify({ model: desk.model, stream: true, max_tokens: 2048,
          ...(desk.provider === 'openrouter' ? { provider: { allow_fallbacks: false } } : {}),
          messages: [{ role: 'system', content: desk.instructions }, { role: 'user', content: message }] })
      });
      if (!response.ok) {
        await response.body?.cancel();
        const seconds = Number(response.headers.get('retry-after'));
        if (response.status === 429 && Number.isInteger(seconds) && seconds > 0 && seconds <= 86400) this.quota = { seconds };
        throw failed(({ 401: 'credential', 403: 'permission', 402: 'model', 404: 'model-missing', 429: 'quota' })[response.status] ??
          (response.status >= 500 ? 'service' : 'model'));
      }
      return response.body;
    };
  }

  async *generateContentAsync() {
    let text = '', complete = false;
    try {
      const stream = await this.request();
      for await (const event of events(stream)) {
        if (event.error) throw failed(({ 401: 'credential', 403: 'permission', 429: 'quota', 404: 'model-missing' })[event.error.code] ?? 'service');
        this.tokens = event.usage?.total_tokens ?? event.x_groq?.usage?.total_tokens ?? this.tokens;
        const choice = event.choices?.[0];
        if (!choice) continue;
        if (choice.delta?.tool_calls || choice.delta?.function_call) throw failed('tool');
        if (choice.finish_reason && choice.finish_reason !== 'stop') throw failed('format');
        if (choice.finish_reason === 'stop') complete = true;
        const delta = choice.delta?.content;
        if (!delta) continue;
        if (typeof delta !== 'string' || text.length + delta.length > 8000) throw failed('format');
        text += delta;
        yield { partial: true, content: { role: 'model', parts: [{ text: delta }] } };
      }
      if (!complete || !text.trim()) throw failed('format');
      yield { partial: false, finishReason: 'STOP', content: { role: 'model', parts: [{ text }] } };
    } catch (error) {
      this.failureCode = error.code ?? 'connection';
      throw failed(this.failureCode);
    }
  }
}
