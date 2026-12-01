import { Agent, fetch as undiciFetch } from 'undici';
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

const providerDispatcher = new Agent({
  headersTimeout: PROVIDER_DEADLINE_MS,
  bodyTimeout: PROVIDER_DEADLINE_MS,
  connectTimeout: 10_000,
});
const providerFetch = (url, options) => undiciFetch(url, { ...options, dispatcher: providerDispatcher });

const transportCategories = new Map([
  ['UND_ERR_HEADERS_TIMEOUT', 'HEADERS_TIMEOUT'],
  ['UND_ERR_BODY_TIMEOUT', 'BODY_TIMEOUT'],
  ['UND_ERR_CONNECT_TIMEOUT', 'CONNECT_TIMEOUT'],
]);
const transportError = (error, abortCategory) => Object.assign(new GovernanceError('PROVIDER_TRANSPORT_FAILURE', 502), {
  transportCategory: abortCategory || transportCategories.get(error?.cause?.code || error?.code) || 'NETWORK_ERROR',
});

export async function invokeProvider(packet, { fetchFn = providerFetch, env = process.env, timeoutMs = PROVIDER_DEADLINE_MS, signal } = {}) {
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
      url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(packet.model)}:generateContent`;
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
    const response = await fetchFn(url, {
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
    const payload = await response.json();

    if (packet.provider === 'openai' && (payload.status === 'incomplete' || payload.incomplete_details)) {
      const reason = payload.incomplete_details?.reason === 'max_output_tokens'
        ? 'MAX_OUTPUT_TOKENS'
        : 'PROVIDER_INCOMPLETE';
      throw new GovernanceError('INCOMPLETE_RESPONSE', 400, reason);
    }
    if (packet.provider === 'anthropic' && payload.stop_reason === 'max_tokens') {
      throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'MAX_OUTPUT_TOKENS');
    }
    if (packet.provider === 'anthropic' && payload.stop_reason === 'model_context_window_exceeded') {
      throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'CONTEXT_WINDOW_EXCEEDED');
    }
    if (packet.provider === 'xai' && payload.choices?.[0]?.finish_reason === 'length') {
      throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'MAX_OUTPUT_TOKENS');
    }
    if (packet.provider === 'xai' && payload.choices?.[0]?.message?.refusal) {
      throw new GovernanceError('INCOMPLETE_RESPONSE', 400, 'PROVIDER_REFUSAL');
    }
    if (packet.provider === 'google') {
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

    if (packet.provider === 'openai') {
      return {
        text: payload.output_text || (payload.output || []).flatMap(x => x.content || []).map(x => x.text || x.output_text || '').join(''),
        usage: payload.usage || null,
      };
    }
    if (packet.provider === 'xai') {
      return {
        text: payload.choices?.[0]?.message?.content || '',
        usage: compatibleUsage(payload.usage),
      };
    }
    if (packet.provider === 'google') {
      return {
        text: googleCandidateText(payload),
        usage: googleUsage(payload.usageMetadata),
      };
    }
    return {
      text: (payload.content || []).filter(x => x.type === 'text').map(x => x.text).join(''),
      usage: payload.usage || null,
    };
  } catch (error) {
    if (error instanceof GovernanceError) throw error;
    throw transportError(error, abortCategory);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
