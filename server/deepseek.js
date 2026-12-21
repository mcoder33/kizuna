import { CliRunnerError } from './cli-runner.js';

// Flash принимает JSON-режим. Схему передаём в инструкции, а результат
// проверяем теми же валидаторами, что и для остальных провайдеров.
function requestBody(model, tuning, system, user, schema) {
  return JSON.stringify({
    model,
    messages: [
      { role: 'system', content: `${system}\nReturn a JSON object matching this JSON Schema: ${schema}` },
      { role: 'user', content: user },
    ],
    response_format: { type: 'json_object' },
    max_tokens: tuning.maxTokens,
    ...(tuning.reasoning === 'off'
      ? { thinking: { type: 'disabled' }, temperature: tuning.temperature }
      : { reasoning_effort: tuning.reasoning }),
  });
}

function statusError(status) {
  if (status === 429) return new CliRunnerError('rate_limited');
  return Object.assign(new CliRunnerError('unavailable'), { permanent: status < 500 });
}

async function request(send, apiKey, body, signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const response = await send('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body,
    });
    if (!response.ok) throw statusError(response.status);
    return await response.json();
  } catch (error) {
    if (error instanceof CliRunnerError) throw error;
    if (signal?.aborted) throw new CliRunnerError('aborted');
    if (timeout.aborted) throw new CliRunnerError('timeout');
    throw new CliRunnerError(error instanceof SyntaxError ? 'malformed_output' : 'unavailable');
  }
}

function parseContent(payload, maximumBytes, usage) {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw Object.assign(new CliRunnerError('absent_output'), { usage });
  if (Buffer.byteLength(content) > maximumBytes) throw Object.assign(new CliRunnerError('oversize_output'), { usage });
  try { return JSON.parse(content); }
  catch { throw Object.assign(new CliRunnerError('malformed_output'), { usage }); }
}

export function createDeepSeekProvider({ config, fetch: send = globalThis.fetch }) {
  const settings = config.providers.deepseek;
  async function invoke({ schema, system, user, model, signal, maximumContentBytes = 200_000 }) {
    if (!settings.apiKey) throw Object.assign(new Error('not configured'), { code: 'not_configured' });
    if (model && model !== settings.model) throw Object.assign(new Error('invalid model'), { code: 'invalid_provider' });
    if (signal?.aborted) throw new CliRunnerError('aborted');
    const body = requestBody(settings.model, config.tuning, system, user, schema);
    const payload = await request(send, settings.apiKey, body, signal, config.remoteTimeoutMs);
    // Провайдер отдаёт токены, но не сумму списания.
    const usage = payload?.usage ? {
      inputTokens: payload.usage.prompt_tokens,
      outputTokens: payload.usage.completion_tokens,
      costUsd: null,
    } : null;
    const candidate = parseContent(payload, maximumContentBytes, usage);
    return { candidate, model: payload.model || settings.model, usage };
  }
  return { invoke };
}
