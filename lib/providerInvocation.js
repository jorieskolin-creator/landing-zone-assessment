import https from 'node:https';
import { PROVIDER_DEADLINE_MS } from './providerExecutionTiming.js';
import { GovernanceError } from './governance.js';
import { structuredOutputForPacket } from './outputContracts.js';
import { providerCapabilities } from './providerCapabilities.js';
import { providerCredentialConfigured } from './modelRoutingPolicy.js';

const compatibleUsage = usage => usage ? {
  input_tokens: usage.prompt_tokens,
  output_tokens: usage.completion_tokens,
  reasoning_tokens: usage.completion_tokens_details?.reasoning_tokens,
} : null;

const googleUsage = usage => usage ? {
  input_tokens: usage.promptTokenCount,
  output_tokens: usage.candidatesTokenCount,
  reasoning_tokens: usage.thoughtsTokenCount,
} : null;

const safeDiagnosticString = value => typeof value === 'string' && /^[A-Za-z0-9_.:/-]{1,128}$/.test(value)
  ? value
  : undefined;

const providerRequestId = response => safeDiagnosticString(
  response?.headers?.get?.('x-request-id')
  || response?.headers?.get?.('request-id')
);

// Only log fixed request-field categories, never a provider's raw parameter or message.
const providerErrorParameter = value => {
  if (typeof value !== 'string') return undefined;
  if (value === 'text.format.schema' || value.startsWith('text.format.schema.')) return 'STRUCTURED_OUTPUT_SCHEMA';
  if (value === 'text.format') return 'STRUCTURED_OUTPUT_FORMAT';
  if (value === 'reasoning.effort') return 'REASONING_EFFORT';
  if (value === 'max_output_tokens') return 'OUTPUT_TOKEN_LIMIT';
  if (value === 'model') return 'MODEL';
  return undefined;
};

const providerErrorDiagnostics = async response => {
  try {
    const payload = await response.json();
    const code = payload?.error?.code;
    return {
      providerErrorCode: safeDiagnosticString(payload?.error?.status)
        || safeDiagnosticString(payload?.error?.type)
        || safeDiagnosticString(payload?.status)
        || safeDiagnosticString(typeof code === 'string' ? code : undefined),
      providerErrorParameter: providerErrorParameter(payload?.error?.param),
    };
  } catch {
    return {};
  }
};

const chatCompletionsBody = (packet, structuredOutput) => ({
  model: packet.model,
  stream: true,
  stream_options: { include_usage: true },
  messages: [
    ...(packet.system_instruction ? [{ role: 'system', content: packet.system_instruction }] : []),
    { role: 'user', content: packet.parts.map(p => p.text).join('\n') },
  ],
  max_completion_tokens: packet.settings.max_tokens,
  ...(packet.settings.reasoning_effort ? { reasoning_effort: packet.settings.reasoning_effort } : {}),
  ...(structuredOutput ? {
    response_format: {
      type: 'json_schema',
      json_schema: { name: structuredOutput.name, strict: true, schema: structuredOutput.schema },
    },
  } : { response_format: { type: 'json_object' } }),
});

const googleThinkingLevel = effort => {
  if (effort === 'low' || effort === 'medium' || effort === 'high') return effort;
  return undefined;
};

const googleCandidateText = payload => (payload?.candidates?.[0]?.content?.parts || [])
  .filter(part => part?.text && !part.thought)
  .map(part => part.text)
  .join('');

const normalizeHeaderGetter = rawHeaders => ({
  get(name) {
    if (!rawHeaders) return null;
    if (typeof rawHeaders.get === 'function') return rawHeaders.get(name);
    const value = rawHeaders[String(name).toLowerCase()];
    if (Array.isArray(value)) return value.join(', ');
    return value ?? null;
  },
});

const collectStreamText = async stream => {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
};

async function* responseChunks(response) {
  if (response.stream && typeof response.stream[Symbol.asyncIterator] === 'function') {
    const decoder = new TextDecoder('utf-8');
    for await (const chunk of response.stream) {
      yield typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    }
    const tail = decoder.decode();
    if (tail) yield tail;
    return;
  }
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        yield typeof value === 'string' ? value : decoder.decode(value, { stream: true });
      }
      const tail = decoder.decode();
      if (tail) yield tail;
    } finally {
      reader.releaseLock?.();
    }
    return;
  }
  if (response.body && typeof response.body[Symbol.asyncIterator] === 'function') {
    const decoder = new TextDecoder('utf-8');
    for await (const chunk of response.body) {
      yield typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    }
    const tail = decoder.decode();
    if (tail) yield tail;
    return;
  }
  if (typeof response.text === 'function') {
    yield await response.text();
  }
}

async function* parseSseEvents(chunks) {
  let buffer = '';
  let eventName = '';
  let dataLines = [];

  const flush = () => {
    if (!dataLines.length && !eventName) return null;
    const item = { event: eventName || 'message', data: dataLines.join('\n') };
    eventName = '';
    dataLines = [];
    return item;
  };

  for await (const chunk of chunks) {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const rawLine = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (!line) {
        const item = flush();
        if (item) yield item;
        continue;
      }
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        const value = line.slice(5);
        dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
      }
    }
  }
  if (buffer) {
    const line = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
    if (line.startsWith('data:')) {
      const value = line.slice(5);
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
    }
  }
  const trailing = flush();
  if (trailing) yield trailing;
}

const httpsStreamRequest = (requestFn = https.request) => (url, options) => new Promise((resolve, reject) => {
  const parsedUrl = new URL(url);
  const payload = options.body || '';
  const bodyBytes = Buffer.byteLength(payload, 'utf8');
  let settled = false;
  const finishReject = error => {
    if (settled) return;
    settled = true;
    reject(error);
  };
  const finishResolve = value => {
    if (settled) return;
    settled = true;
    resolve(value);
  };

  if (options.signal?.aborted) {
    finishReject(options.signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    return;
  }

  const req = requestFn({
    protocol: parsedUrl.protocol,
    hostname: parsedUrl.hostname,
    port: parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80),
    path: `${parsedUrl.pathname}${parsedUrl.search}`,
    method: options.method || 'POST',
    headers: {
      Accept: 'text/event-stream, application/json',
      ...options.headers,
      'Content-Length': String(bodyBytes),
    },
  }, res => {
    const status = res.statusCode || 0;
    const headers = normalizeHeaderGetter(res.headers);
    const onAbort = () => {
      res.destroy(options.signal?.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    res.once('end', () => options.signal?.removeEventListener('abort', onAbort));
    res.once('close', () => options.signal?.removeEventListener('abort', onAbort));

    finishResolve({
      ok: status >= 200 && status < 300,
      status,
      headers,
      stream: res,
      text: () => collectStreamText(res),
      json: async () => JSON.parse(await collectStreamText(res)),
    });
  });

  const onReqAbort = () => {
    const reason = options.signal?.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' });
    req.destroy(reason);
    finishReject(reason);
  };
  options.signal?.addEventListener('abort', onReqAbort, { once: true });
  req.once('error', error => {
    options.signal?.removeEventListener('abort', onReqAbort);
    finishReject(error);
  });
  req.once('response', () => {
    options.signal?.removeEventListener('abort', onReqAbort);
  });

  req.end(payload);
});

const transportCategories = new Map([
  ['UND_ERR_HEADERS_TIMEOUT', 'HEADERS_TIMEOUT'],
  ['UND_ERR_BODY_TIMEOUT', 'BODY_TIMEOUT'],
  ['UND_ERR_CONNECT_TIMEOUT', 'CONNECT_TIMEOUT'],
  ['ETIMEDOUT', 'CONNECT_TIMEOUT'],
  ['ECONNRESET', 'NETWORK_ERROR'],
  ['EPIPE', 'NETWORK_ERROR'],
]);
const transportError = (error, abortCategory) => Object.assign(new GovernanceError('PROVIDER_TRANSPORT_FAILURE', 502), {
  transportCategory: abortCategory || transportCategories.get(error?.cause?.code || error?.code) || 'NETWORK_ERROR',
});

const ensureNonEmptyResult = ({ text, usage }) => {
  if (typeof text !== 'string' || !text.trim()) {
    throw Object.assign(new GovernanceError('INCOMPLETE_RESPONSE', 400, 'EMPTY_MODEL_OUTPUT'), {
      ...(usage ? { usage } : {}),
    });
  }
  return { text, usage: usage || null };
};

const parseNonStreamingPayload = (provider, payload) => {
  if (provider === 'openai' && (payload.status === 'incomplete' || payload.incomplete_details)) {
    const reason = payload.incomplete_details?.reason === 'max_output_tokens'
      ? 'MAX_OUTPUT_TOKENS'
      : 'PROVIDER_INCOMPLETE';
    throw new GovernanceError('INCOMPLETE_RESPONSE', 400, reason);
  }
  if (provider === 'anthropic' && payload.stop_reason === 'max_tokens') {
    throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'MAX_OUTPUT_TOKENS');
  }
  if (provider === 'anthropic' && payload.stop_reason === 'model_context_window_exceeded') {
    throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'CONTEXT_WINDOW_EXCEEDED');
  }
  if (provider === 'xai' && payload.choices?.[0]?.finish_reason === 'length') {
    throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'MAX_OUTPUT_TOKENS');
  }
  if (provider === 'xai' && payload.choices?.[0]?.message?.refusal) {
    throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'PROVIDER_REFUSAL');
  }
  if (provider === 'google') {
    const finishReason = payload.candidates?.[0]?.finishReason;
    if (finishReason === 'MAX_TOKENS') {
      throw Object.assign(new GovernanceError('INCOMPLETE_RESPONSE', 400, 'MAX_OUTPUT_TOKENS'), {
        usage: googleUsage(payload.usageMetadata),
      });
    }
    if (finishReason === 'SAFETY' || finishReason === 'BLOCKLIST' || finishReason === 'PROHIBITED_CONTENT' || finishReason === 'SPII') {
      throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'PROVIDER_REFUSAL');
    }
    if (payload.promptFeedback?.blockReason) {
      throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'PROVIDER_REFUSAL');
    }
    if (!payload.candidates?.length) {
      throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'PROVIDER_INCOMPLETE');
    }
  }

  if (provider === 'openai') {
    return ensureNonEmptyResult({
      text: payload.output_text || (payload.output || []).flatMap(x => x.content || []).map(x => x.text || x.output_text || '').join(''),
      usage: payload.usage || null,
    });
  }
  if (provider === 'xai') {
    return ensureNonEmptyResult({
      text: payload.choices?.[0]?.message?.content || '',
      usage: compatibleUsage(payload.usage),
    });
  }
  if (provider === 'google') {
    return ensureNonEmptyResult({
      text: googleCandidateText(payload),
      usage: googleUsage(payload.usageMetadata),
    });
  }
  return ensureNonEmptyResult({
    text: (payload.content || []).filter(x => x.type === 'text').map(x => x.text).join(''),
    usage: payload.usage || null,
  });
};

async function consumeOpenAiStream(events) {
  let deltaText = '';
  let completedPayload = null;
  let usage = null;
  let sawEvent = false;

  for await (const sse of events) {
    if (!sse.data || sse.data === '[DONE]') continue;
    let payload;
    try { payload = JSON.parse(sse.data); } catch { continue; }
    sawEvent = true;
    const type = payload.type || sse.event;
    if (type === 'response.output_text.delta' && typeof payload.delta === 'string') {
      deltaText += payload.delta;
    } else if (type === 'response.refusal.delta' || type === 'response.refusal.done') {
      throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'PROVIDER_REFUSAL');
    } else if (type === 'response.incomplete') {
      const resp = payload.response || payload;
      const reason = resp?.incomplete_details?.reason === 'max_output_tokens'
        ? 'MAX_OUTPUT_TOKENS'
        : 'PROVIDER_INCOMPLETE';
      throw Object.assign(new GovernanceError('INCOMPLETE_RESPONSE', 400, reason), {
        ...(resp?.usage ? { usage: resp.usage } : {}),
      });
    } else if (type === 'response.failed' || type === 'error') {
      throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'PROVIDER_INCOMPLETE');
    } else if (type === 'response.completed') {
      completedPayload = payload.response || payload;
      usage = completedPayload?.usage || usage;
    }
  }

  if (!sawEvent) throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'PROVIDER_INCOMPLETE');
  if (completedPayload && (completedPayload.status === 'incomplete' || completedPayload.incomplete_details)) {
    const reason = completedPayload.incomplete_details?.reason === 'max_output_tokens'
      ? 'MAX_OUTPUT_TOKENS'
      : 'PROVIDER_INCOMPLETE';
    throw Object.assign(new GovernanceError('INCOMPLETE_RESPONSE', 400, reason), {
      ...(usage ? { usage } : {}),
    });
  }
  const completedText = completedPayload
    ? (completedPayload.output_text || (completedPayload.output || []).flatMap(x => x.content || []).map(x => x.text || x.output_text || '').join(''))
    : '';
  return ensureNonEmptyResult({ text: deltaText || completedText, usage });
}

async function consumeXaiStream(events) {
  let text = '';
  let usage = null;
  let finishReason = null;
  let sawChunk = false;

  for await (const sse of events) {
    if (!sse.data || sse.data === '[DONE]') continue;
    let payload;
    try { payload = JSON.parse(sse.data); } catch { continue; }
    sawChunk = true;
    if (payload.usage) usage = compatibleUsage(payload.usage);
    const choice = payload.choices?.[0];
    if (!choice) continue;
    if (choice.delta?.refusal || choice.message?.refusal) {
      throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'PROVIDER_REFUSAL');
    }
    if (typeof choice.delta?.content === 'string') {
      text += choice.delta.content;
    } else if (typeof choice.message?.content === 'string') {
      text += choice.message.content;
    }
    if (choice.finish_reason) finishReason = choice.finish_reason;
  }

  if (!sawChunk) throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'PROVIDER_INCOMPLETE');
  if (finishReason === 'length') {
    throw Object.assign(new GovernanceError('INCOMPLETE_RESPONSE', 400, 'MAX_OUTPUT_TOKENS'), {
      ...(usage ? { usage } : {}),
    });
  }
  return ensureNonEmptyResult({ text, usage });
}

async function consumeAnthropicStream(events) {
  let text = '';
  let stopReason = null;
  let usage = null;
  let sawEvent = false;

  for await (const sse of events) {
    if (!sse.data || sse.data === '[DONE]') continue;
    let payload;
    try { payload = JSON.parse(sse.data); } catch { continue; }
    sawEvent = true;
    const type = payload.type || sse.event;
    if (type === 'message_start' && payload.message?.usage) {
      usage = { ...(usage || {}), ...payload.message.usage };
    } else if (type === 'content_block_delta' && payload.delta?.type === 'text_delta' && typeof payload.delta.text === 'string') {
      text += payload.delta.text;
    } else if (type === 'message_delta') {
      if (payload.delta?.stop_reason) stopReason = payload.delta.stop_reason;
      if (payload.usage) usage = { ...(usage || {}), ...payload.usage };
    } else if (type === 'error') {
      throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'PROVIDER_INCOMPLETE');
    }
  }

  if (!sawEvent) throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'PROVIDER_INCOMPLETE');
  if (stopReason === 'max_tokens') {
    throw Object.assign(new GovernanceError('INCOMPLETE_RESPONSE', 400, 'MAX_OUTPUT_TOKENS'), {
      ...(usage ? { usage } : {}),
    });
  }
  if (stopReason === 'model_context_window_exceeded') {
    throw Object.assign(new GovernanceError('INCOMPLETE_RESPONSE', 400, 'CONTEXT_WINDOW_EXCEEDED'), {
      ...(usage ? { usage } : {}),
    });
  }
  return ensureNonEmptyResult({ text, usage });
}

async function consumeGoogleStream(events) {
  let text = '';
  let usage = null;
  let finishReason = null;
  let sawCandidate = false;

  for await (const sse of events) {
    if (!sse.data || sse.data === '[DONE]') continue;
    let payload;
    try { payload = JSON.parse(sse.data); } catch { continue; }
    if (payload.usageMetadata) usage = googleUsage(payload.usageMetadata);
    if (payload.promptFeedback?.blockReason) {
      throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'PROVIDER_REFUSAL');
    }
    if (payload.candidates?.length) {
      sawCandidate = true;
      text += googleCandidateText(payload);
      const chunkFinish = payload.candidates[0]?.finishReason;
      if (chunkFinish) finishReason = chunkFinish;
    }
  }

  if (finishReason === 'MAX_TOKENS') {
    throw Object.assign(new GovernanceError('INCOMPLETE_RESPONSE', 400, 'MAX_OUTPUT_TOKENS'), {
      usage,
    });
  }
  if (finishReason === 'SAFETY' || finishReason === 'BLOCKLIST' || finishReason === 'PROHIBITED_CONTENT' || finishReason === 'SPII') {
    throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'PROVIDER_REFUSAL');
  }
  if (!sawCandidate) {
    throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'PROVIDER_INCOMPLETE');
  }
  return ensureNonEmptyResult({ text, usage });
}

const isSseResponse = response => {
  const contentType = response?.headers?.get?.('content-type') || '';
  return typeof contentType === 'string' && contentType.toLowerCase().includes('text/event-stream');
};

async function parseStreamingResponse(provider, response) {
  const events = parseSseEvents(responseChunks(response));
  if (provider === 'openai') return consumeOpenAiStream(events);
  if (provider === 'xai') return consumeXaiStream(events);
  if (provider === 'anthropic') return consumeAnthropicStream(events);
  if (provider === 'google') return consumeGoogleStream(events);
  throw new GovernanceError('PROVIDER_NOT_CONFIGURED');
}

export async function invokeProvider(packet, { fetchFn, httpsRequestFn, env = process.env, timeoutMs = PROVIDER_DEADLINE_MS, signal } = {}) {
  const transport = fetchFn || httpsStreamRequest(httpsRequestFn);
  const controller = new AbortController();
  let abortCategory;
  const abort = category => {
    if (controller.signal.aborted) return;
    abortCategory = category;
    controller.abort();
  };
  const timer = setTimeout(() => abort('PROVIDER_DEADLINE'), timeoutMs);
  const cancel = () => abort('WORKER_CANCELLED');
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();

  try {
    let url;
    let headers;
    let body;
    const structuredOutput = structuredOutputForPacket(packet);
    const capabilities = providerCapabilities(packet.provider);
    if (!capabilities
      || packet.settings.max_tokens > capabilities.max_output_tokens
      || (packet.settings.reasoning_effort && !capabilities.reasoning_effort_support.includes(packet.settings.reasoning_effort))
      || (structuredOutput && !capabilities.supports_strict_schema)
      || (structuredOutput && packet.settings.reasoning_effort && !capabilities.supports_reasoning_with_structured_output)) {
      throw new GovernanceError('PROVIDER_NOT_CONFIGURED');
    }

    if (packet.provider === 'openai') {
      const key = env.OPENAI_API_KEY || env.GPT_API_KEY;
      if (!key) throw new GovernanceError('PROVIDER_NOT_CONFIGURED');
      url = 'https://api.openai.com/v1/responses';
      headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` };
      body = {
        model: packet.model,
        stream: true,
        input: [{ role: 'user', content: packet.parts.map(p => ({ type: 'input_text', text: p.text })) }],
        instructions: packet.system_instruction,
        max_output_tokens: packet.settings.max_tokens,
        ...(packet.settings.reasoning_effort ? { reasoning: { effort: packet.settings.reasoning_effort } } : {}),
        ...(structuredOutput ? { text: { format: { type: 'json_schema', name: structuredOutput.name, strict: true, schema: structuredOutput.schema } } } : {}),
      };
    } else if (packet.provider === 'xai') {
      const key = env.XAI_API_KEY;
      if (!key) throw new GovernanceError('PROVIDER_NOT_CONFIGURED');
      url = 'https://api.x.ai/v1/chat/completions';
      headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` };
      body = chatCompletionsBody(packet, structuredOutput);
    } else if (packet.provider === 'google') {
      const key = env.GEMINI_API_KEY || env.GOOGLE_API_KEY;
      if (!key) throw new GovernanceError('PROVIDER_NOT_CONFIGURED');
      const thinkingLevel = googleThinkingLevel(packet.settings.reasoning_effort);
      if (packet.settings.reasoning_effort && !thinkingLevel) throw new GovernanceError('PROVIDER_NOT_CONFIGURED');
      url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(packet.model)}:streamGenerateContent?alt=sse`;
      headers = { 'Content-Type': 'application/json', 'x-goog-api-key': key };
      body = {
        systemInstruction: packet.system_instruction
          ? { parts: [{ text: packet.system_instruction }] }
          : undefined,
        contents: [{ role: 'user', parts: packet.parts.map(p => ({ text: p.text })) }],
        generationConfig: {
          maxOutputTokens: packet.settings.max_tokens,
          ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
          ...(structuredOutput ? {
            responseMimeType: 'application/json',
            responseJsonSchema: structuredOutput.schema,
          } : {}),
        },
      };
      if (!body.systemInstruction) delete body.systemInstruction;
    } else if (packet.provider === 'anthropic') {
      const key = env.ANTHROPIC_API_KEY;
      if (!key) throw new GovernanceError('PROVIDER_NOT_CONFIGURED');
      url = 'https://api.anthropic.com/v1/messages';
      headers = { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' };
      body = {
        model: packet.model,
        stream: true,
        max_tokens: packet.settings.max_tokens,
        system: packet.system_instruction,
        messages: [{ role: 'user', content: packet.parts }],
        ...(structuredOutput ? { output_config: { format: { type: 'json_schema', schema: structuredOutput.schema } } } : {}),
      };
    } else {
      throw new GovernanceError('PROVIDER_NOT_CONFIGURED');
    }

    if (!providerCredentialConfigured(packet.provider, env)) {
      throw new GovernanceError('PROVIDER_NOT_CONFIGURED');
    }

    controller.signal.throwIfAborted();
    const response = await transport(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new GovernanceError('UPSTREAM_HTTP_ERROR', 502, undefined, {
        providerHttpStatus: response.status,
        ...await providerErrorDiagnostics(response),
        providerRequestId: providerRequestId(response),
      });
    }

    if (isSseResponse(response)) {
      return await parseStreamingResponse(packet.provider, response);
    }

    const payload = await response.json();
    return parseNonStreamingPayload(packet.provider, payload);
  } catch (error) {
    if (error instanceof GovernanceError) throw error;
    throw transportError(error, abortCategory);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
