import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { invokeProvider } from '../lib/providerInvocation.js';
import { getOutputContract, OUTPUT_CONTRACT_IDS, structuredOutputForPacket } from '../lib/outputContracts.js';

const packet = {
  provider: 'xai',
  model: 'grok-4.7',
  system_instruction: 'Return valid JSON only.',
  parts: [{ type: 'text', text: 'Return {"ok":true}.' }],
  settings: { max_tokens: 16384, reasoning_effort: 'medium' },
};

let request;
const result = await invokeProvider(packet, {
  env: { XAI_API_KEY: 'test-key-not-a-real-secret' },
  fetchFn: async (url, options) => {
    request = { url, options, body: JSON.parse(options.body) };
    return {
      ok: true,
      json: async () => ({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
        usage: {
          prompt_tokens: 12,
          completion_tokens: 4,
          completion_tokens_details: { reasoning_tokens: 0 },
        },
      }),
    };
  },
});

assert.equal(request.url, 'https://api.x.ai/v1/chat/completions');
assert.equal(request.options.headers.Authorization, 'Bearer test-key-not-a-real-secret');
assert.equal(request.body.model, 'grok-4.7');
assert.equal(request.body.stream, true);
assert.deepEqual(request.body.stream_options, { include_usage: true });
assert.equal(request.body.max_completion_tokens, 16384);
assert.equal(request.body.reasoning_effort, 'medium');
assert.deepEqual(request.body.response_format, { type: 'json_object' });
assert.match(request.body.messages.map(message => message.content).join('\n'), /JSON/i);
assert.equal(result.text, '{"ok":true}');
assert.deepEqual(result.usage, { input_tokens: 12, output_tokens: 4, reasoning_tokens: 0 });

await assert.rejects(
  invokeProvider(packet, { env: {}, fetchFn: async () => { throw new Error('must not dispatch'); } }),
  /PROVIDER_NOT_CONFIGURED/,
);

await assert.rejects(
  invokeProvider({ ...packet, provider: 'openai', model: 'gpt-6.2-sol' }, {
    env: { OPENAI_API_KEY: 'test-key' },
    fetchFn: async () => ({
      ok: false,
      status: 400,
      headers: { get: name => name === 'x-request-id' ? 'req_safe-123' : null },
      json: async () => ({
        error: {
          code: 'unsupported_parameter',
          param: 'text.format.schema',
          message: 'raw provider response must never propagate',
        },
      }),
    }),
  }),
  error => error?.code === 'UPSTREAM_HTTP_ERROR'
    && error?.providerHttpStatus === 400
    && error?.providerErrorCode === 'unsupported_parameter'
    && error?.providerRequestId === 'req_safe-123'
    && error?.providerErrorParameter === 'STRUCTURED_OUTPUT_SCHEMA'
    && !String(error?.message).includes('raw provider response'),
);

await assert.rejects(
  invokeProvider(packet, {
    env: { XAI_API_KEY: 'test-key' },
    fetchFn: async () => ({
      ok: false,
      status: 429,
      headers: { get: () => 'invalid request id with spaces and source text' },
      json: async () => ({ error: { code: 'invalid code with spaces', param: 'customer_source', message: 'private response content' } }),
    }),
  }),
  error => error?.code === 'UPSTREAM_HTTP_ERROR'
    && error?.providerHttpStatus === 429
    && error?.providerErrorParameter === undefined
    && error?.providerErrorCode === undefined
    && error?.providerRequestId === undefined,
);

await assert.rejects(
  invokeProvider(packet, {
    env: { XAI_API_KEY: 'test-key' },
    fetchFn: async () => ({
      ok: true,
      json: async () => ({ choices: [{ finish_reason: 'length', message: { content: '{"ok"' } }] }),
    }),
  }),
  error => error?.code === 'INCOMPLETE_RESPONSE' && error?.terminationReason === 'MAX_OUTPUT_TOKENS',
);

await assert.rejects(
  invokeProvider(packet, {
    env: { XAI_API_KEY: 'test-key' },
    fetchFn: async () => ({
      ok: true,
      json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: '', refusal: 'cannot comply' } }] }),
    }),
  }),
  error => error?.code === 'INCOMPLETE_RESPONSE' && error?.terminationReason === 'PROVIDER_REFUSAL',
);

await assert.rejects(
  invokeProvider({ ...packet, provider: 'anthropic', model: 'claude-sonnet-5', settings: { max_tokens: 16384 } }, {
    env: { ANTHROPIC_API_KEY: 'test-key' },
    fetchFn: async () => ({ ok: true, json: async () => ({ stop_reason: 'max_tokens', content: [] }) }),
  }),
  error => error?.code === 'INCOMPLETE_RESPONSE' && error?.terminationReason === 'MAX_OUTPUT_TOKENS',
);

await assert.rejects(
  invokeProvider({ ...packet, provider: 'anthropic', model: 'claude-sonnet-5', settings: { max_tokens: 16384 } }, {
    env: { ANTHROPIC_API_KEY: 'test-key' },
    fetchFn: async () => ({ ok: true, json: async () => ({ stop_reason: 'model_context_window_exceeded', content: [] }) }),
  }),
  error => error?.code === 'INCOMPLETE_RESPONSE' && error?.terminationReason === 'CONTEXT_WINDOW_EXCEEDED',
);

for (const provider of ['openai', 'anthropic', 'xai']) {
  let structuredRequest;
  const structuredPacket = {
    ...packet,
    stage: 'synthesis',
    provider,
    model: provider === 'openai' ? 'gpt-6.2-sol' : provider === 'xai' ? 'grok-4.7' : 'claude-sonnet-5',
    output_contract: OUTPUT_CONTRACT_IDS.evidenceSynthesis,
    settings: { max_tokens: 8192 },
  };
  await invokeProvider(structuredPacket, {
    env: provider === 'openai'
      ? { OPENAI_API_KEY: 'test-key' }
      : provider === 'xai'
        ? { XAI_API_KEY: 'test-key' }
        : { ANTHROPIC_API_KEY: 'test-key' },
    fetchFn: async (_url, options) => {
      structuredRequest = JSON.parse(options.body);
      return {
        ok: true,
        json: async () => provider === 'openai'
          ? { status: 'completed', output_text: '{"phase_3_strategy":{}}' }
          : provider === 'xai'
            ? { choices: [{ finish_reason: 'stop', message: { content: '{"phase_3_strategy":{}}' } }] }
            : { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"phase_3_strategy":{}}' }] },
      };
    },
  });
  const format = provider === 'openai'
    ? structuredRequest.text.format
    : provider === 'xai'
      ? structuredRequest.response_format
      : structuredRequest.output_config.format;
  const schema = provider === 'xai' ? format.json_schema.schema : format.schema;
  assert.equal(format.type, 'json_schema');
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ['phase_3_strategy']);
  if (provider === 'openai' || provider === 'xai') {
    const namedFormat = provider === 'xai' ? format.json_schema : format;
    assert.equal(namedFormat.name, OUTPUT_CONTRACT_IDS.evidenceSynthesis);
    assert.equal(namedFormat.strict, true);
  }
}

let anthropicFindingsRequest;
await invokeProvider({
  ...packet,
  stage: 'synthesis',
  provider: 'anthropic',
  model: 'claude-sonnet-5',
  output_contract: OUTPUT_CONTRACT_IDS.findingsSynthesis,
  settings: { max_tokens: 8192 },
}, {
  env: { ANTHROPIC_API_KEY: 'test-key' },
  fetchFn: async (_url, options) => {
    anthropicFindingsRequest = JSON.parse(options.body);
    return {
      ok: true,
      json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{}' }] }),
    };
  },
});
const anthropicSchemaText = JSON.stringify(anthropicFindingsRequest.output_config.format.schema);
assert.doesNotMatch(anthropicSchemaText, /"(?:minimum|maximum|maxItems|minLength|maxLength)"/);
assert.doesNotMatch(anthropicSchemaText, /"minItems"/);

let googleRequest;
const googleResult = await invokeProvider({
  ...packet,
  stage: 'synthesis',
  provider: 'google',
  model: 'gemini-3.8-flash',
  output_contract: OUTPUT_CONTRACT_IDS.evidenceSynthesis,
  settings: { max_tokens: 8192, reasoning_effort: 'medium' },
}, {
  env: { GEMINI_API_KEY: 'test-gemini-key' },
  fetchFn: async (url, options) => {
    googleRequest = { url, headers: options.headers, body: JSON.parse(options.body) };
    return {
      ok: true,
      json: async () => ({
        candidates: [{
          finishReason: 'STOP',
          content: { parts: [{ thought: true, text: 'hidden' }, { text: '{"phase_3_strategy":{}}' }] },
        }],
        usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 5, thoughtsTokenCount: 3 },
      }),
    };
  },
});
assert.equal(googleRequest.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse');
assert.equal(googleRequest.headers['x-goog-api-key'], 'test-gemini-key');
assert.equal(googleRequest.body.generationConfig.thinkingConfig.thinkingLevel, 'medium');
assert.equal(googleRequest.body.generationConfig.maxOutputTokens, 8192);
assert.equal(googleRequest.body.generationConfig.responseMimeType, 'application/json');
assert.equal(googleRequest.body.generationConfig.responseJsonSchema.additionalProperties, false);
assert.deepEqual(googleRequest.body.generationConfig.responseJsonSchema.required, ['phase_3_strategy']);
assert.equal(googleRequest.body.systemInstruction.parts[0].text, packet.system_instruction);
assert.equal(googleResult.text, '{"phase_3_strategy":{}}');
assert.deepEqual(googleResult.usage, { input_tokens: 9, output_tokens: 5, reasoning_tokens: 3 });

await invokeProvider({
  ...packet,
  provider: 'google',
  model: 'gemini-3.8-flash',
  settings: { max_tokens: 8192, reasoning_effort: 'low' },
}, {
  env: { GOOGLE_API_KEY: 'alias-google-key' },
  fetchFn: async (_url, options) => {
    assert.equal(options.headers['x-goog-api-key'], 'alias-google-key');
    return {
      ok: true,
      json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{}' }] } }] }),
    };
  },
});

await assert.rejects(
  invokeProvider({
    ...packet,
    provider: 'google',
    model: 'gemini-3.8-flash',
    settings: { max_tokens: 8192, reasoning_effort: 'medium' },
  }, {
    env: { GEMINI_API_KEY: 'test-key' },
    fetchFn: async () => ({
      ok: true,
      json: async () => ({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"ok"' }] } }] }),
    }),
  }),
  error => error?.code === 'INCOMPLETE_RESPONSE' && error?.terminationReason === 'MAX_OUTPUT_TOKENS',
);


await assert.rejects(
  invokeProvider({
    ...packet,
    stage: 'fact_check',
    provider: 'meta',
    model: 'muse-spark-1.1',
    output_contract: OUTPUT_CONTRACT_IDS.summaryFactCheck,
    settings: { max_tokens: 8192, reasoning_effort: 'medium' },
  }, {
    env: {},
    fetchFn: async () => { throw new Error('must not dispatch removed Meta provider'); },
  }),
  /PROVIDER_NOT_CONFIGURED/,
);

let carbonRequest;
await invokeProvider({
  ...packet,
  stage: 'roadmap_synthesis',
  provider: 'google',
  model: 'gemini-4-carbon',
  output_contract: OUTPUT_CONTRACT_IDS.roadmapSynthesis,
  settings: { max_tokens: 49152, reasoning_effort: 'high' },
}, {
  env: { ['GEMINI_' + 'API_KEY']: 'synthetic-key' },
  fetchFn: async (url, options) => {
    carbonRequest = { url, body: JSON.parse(options.body) };
    return {
      ok: true,
      json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"phase_3_strategy":{}}' }] } }] }),
    };
  },
});
assert.equal(carbonRequest.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse');
assert.equal(carbonRequest.body.generationConfig.thinkingConfig.thinkingLevel, 'high');
assert.equal(carbonRequest.body.generationConfig.maxOutputTokens, 49152);

let terraRequest;
await invokeProvider({
  ...packet,
  stage: 'evidence_check',
  provider: 'openai',
  model: 'gpt-6.1-terra',
  output_contract: OUTPUT_CONTRACT_IDS.evidenceCheck,
  settings: { max_tokens: 32768, reasoning_effort: 'medium' },
}, {
  env: { ['OPENAI_' + 'API_KEY']: 'synthetic-key' },
  fetchFn: async (url, options) => {
    terraRequest = { url, body: JSON.parse(options.body) };
    return {
      ok: true,
      json: async () => ({ status: 'completed', output_text: '{"items":[]}' }),
    };
  },
});
assert.equal(terraRequest.url, 'https://api.openai.com/v1/responses');
assert.equal(terraRequest.body.model, 'gpt-6.1-terra');
assert.equal(terraRequest.body.max_output_tokens, 32768);
assert.deepEqual(terraRequest.body.reasoning, { effort: 'medium' });
let googleFactCheckRequest;
await invokeProvider({
  ...packet,
  stage: 'fact_check',
  provider: 'google',
  model: 'gemini-3.8-flash',
  output_contract: OUTPUT_CONTRACT_IDS.summaryFactCheck,
  settings: { max_tokens: 16384, reasoning_effort: 'medium' },
}, {
  env: { GEMINI_API_KEY: 'test-gemini-key' },
  fetchFn: async (_url, options) => {
    googleFactCheckRequest = JSON.parse(options.body);
    return {
      ok: true,
      json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"claims":[]}' }] } }] }),
    };
  },
});
assert.equal(googleFactCheckRequest.generationConfig.responseJsonSchema.properties.claims.maxItems, undefined);
assert.equal(googleFactCheckRequest.generationConfig.responseJsonSchema.properties.claims.minItems, 1);

await assert.rejects(
  invokeProvider({
    ...packet,
    provider: 'google',
    model: 'gemini-3.8-flash',
    settings: { max_tokens: 8192, reasoning_effort: 'medium' },
  }, {
    env: { GEMINI_API_KEY: 'test-key' },
    fetchFn: async () => ({
      ok: false,
      status: 400,
      headers: { get: () => null },
      json: async () => ({
        error: {
          code: 400,
          message: 'Invalid JSON payload with optional properties must never propagate',
          status: 'INVALID_ARGUMENT',
        },
      }),
    }),
  }),
  error => error?.code === 'UPSTREAM_HTTP_ERROR'
    && error?.providerHttpStatus === 400
    && error?.providerErrorCode === 'INVALID_ARGUMENT'
    && !String(error?.message).includes('optional properties'),
);

for (const [stage, contractId] of [
  ['forensic_audit', OUTPUT_CONTRACT_IDS.forensicAudit],
  ['targeted_rescan', OUTPUT_CONTRACT_IDS.targetedRescan],
]) {
  const batchPacket = {
    ...packet,
    stage,
    provider: 'google',
    model: 'gemini-3.8-flash',
    system_instruction: 'Batch E: Security baseline. Return valid JSON only.',
    output_contract: contractId,
    settings: { max_tokens: 32768, reasoning_effort: 'medium' },
  };
  let googleRequestBody;
  await invokeProvider(batchPacket, {
    env: { GEMINI_API_KEY: 'test-gemini-key' },
    fetchFn: async (_url, options) => {
      googleRequestBody = JSON.parse(options.body);
      return {
        ok: true,
        json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"items":[]}' }] } }] }),
      };
    },
  });
  const googleQuotes = googleRequestBody.generationConfig.responseJsonSchema
    .properties.items.items.properties.evidence_quotes;
  assert.equal(googleQuotes.maxItems, 1, `Gemini ${stage} must allow only one quote per item`);
  assert.equal(googleQuotes.items.properties.page_number, undefined);
  assert.deepEqual(Object.keys(googleQuotes.items.properties).sort(), [...googleQuotes.items.required].sort());

  let openaiRequest;
  await invokeProvider({ ...batchPacket, provider: 'openai', model: 'gpt-6.1-terra' }, {
    env: { OPENAI_API_KEY: 'synthetic-key' },
    fetchFn: async (_url, options) => {
      openaiRequest = JSON.parse(options.body);
      return { ok: true, json: async () => ({ status: 'completed', output_text: '{"items":[]}' }) };
    },
  });
  const strictFormat = openaiRequest.text.format;
  const openaiQuote = strictFormat.schema.properties.items.items.properties.evidence_quotes.items;
  assert.equal(strictFormat.strict, true);
  assert.deepEqual(openaiQuote.required, Object.keys(openaiQuote.properties));
  assert.deepEqual(openaiQuote.properties.derived_evidence_id.type, ['string', 'null']);
  assert.deepEqual(openaiQuote.properties.page_number.type, ['integer', 'null']);
  assert.equal(openaiQuote.properties.source_id.type, 'string');

  const sharedQuotes = getOutputContract(contractId).schema.properties.items.items.properties.evidence_quotes;
  const xaiQuotes = structuredOutputForPacket({ ...batchPacket, provider: 'xai', model: 'grok-4.7' }).schema
    .properties.items.items.properties.evidence_quotes;
  assert.equal(sharedQuotes.maxItems, 3, `Worker ${stage} must retain the full evidence contract`);
  assert.equal(xaiQuotes.maxItems, 3, `Grok ${stage} must retain the full evidence contract`);
}

await assert.rejects(
  invokeProvider({
    ...packet,
    provider: 'google',
    model: 'gemini-3.8-flash',
    settings: { max_tokens: 8192, reasoning_effort: 'xhigh' },
  }, {
    env: { GEMINI_API_KEY: 'test-key' },
    fetchFn: async () => { throw new Error('must not dispatch'); },
  }),
  /PROVIDER_NOT_CONFIGURED/,
);

for (const [cause, category] of [
  ['UND_ERR_HEADERS_TIMEOUT', 'HEADERS_TIMEOUT'],
  ['UND_ERR_BODY_TIMEOUT', 'BODY_TIMEOUT'],
  ['UND_ERR_CONNECT_TIMEOUT', 'CONNECT_TIMEOUT'],
]) {
  const err = Object.assign(new Error('private upstream content'), { code: cause });
  await assert.rejects(invokeProvider(packet, {
    env: { XAI_API_KEY: 'test-key' },
    fetchFn: async () => { throw new TypeError('fetch failed', { cause: err }); },
  }), error => error.code === 'PROVIDER_TRANSPORT_FAILURE'
    && error.transportCategory === category
    && !error.message.includes('private upstream content'));
}

await assert.rejects(invokeProvider(packet, {
  env: { XAI_API_KEY: 'test-key' },
  timeoutMs: 1,
  fetchFn: async (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }),
}), error => error.transportCategory === 'PROVIDER_DEADLINE');

// SSE streaming over node:https transport across all 4 LZ providers.
const envKey = name => `${name}_API_KEY`;
const makeHttpsRequestMock = ({ statusCode = 200, headers = { 'content-type': 'text/event-stream' }, chunks = [] }) => {
  const captured = [];
  const httpsRequestFn = (options, onResponse) => {
    const req = new EventEmitter();
    req.destroy = err => { req.destroyed = true; if (err) req.emit('error', err); };
    req.end = payload => {
      captured.push({ options, body: JSON.parse(String(payload || '')) });
      const res = new PassThrough();
      res.statusCode = statusCode;
      res.headers = headers;
      process.nextTick(() => {
        onResponse(res);
        for (const chunk of chunks) res.write(chunk);
        res.end();
      });
    };
    return req;
  };
  return { httpsRequestFn, captured };
};

// OpenAI SSE streaming
{
  const { httpsRequestFn, captured } = makeHttpsRequestMock({
    chunks: [
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"{\\"ok\\":"}\n\n',
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"true}"}\n\n',
      'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":20,"output_tokens":6}}}\n\n',
    ],
  });
  const streamed = await invokeProvider({ ...packet, provider: 'openai', model: 'gpt-6.2-sol' }, {
    env: { [envKey('OPENAI')]: 'synthetic-openai' },
    httpsRequestFn,
  });
  assert.equal(captured[0].options.hostname, 'api.openai.com');
  assert.equal(captured[0].options.path, '/v1/responses');
  assert.equal(captured[0].body.stream, true);
  assert.equal(streamed.text, '{"ok":true}');
  assert.deepEqual(streamed.usage, { input_tokens: 20, output_tokens: 6 });
}

// xAI SSE streaming
{
  const { httpsRequestFn, captured } = makeHttpsRequestMock({
    chunks: [
      'data: {"choices":[{"delta":{"content":"{\\"ok\\":"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"true}"},"finish_reason":"stop"}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":14,"completion_tokens":5,"completion_tokens_details":{"reasoning_tokens":2}}}\n\n',
      'data: [DONE]\n\n',
    ],
  });
  const streamed = await invokeProvider(packet, {
    env: { [envKey('XAI')]: 'synthetic-xai' },
    httpsRequestFn,
  });
  assert.equal(captured[0].options.hostname, 'api.x.ai');
  assert.equal(captured[0].body.stream, true);
  assert.equal(streamed.text, '{"ok":true}');
  assert.deepEqual(streamed.usage, { input_tokens: 14, output_tokens: 5, reasoning_tokens: 2 });
}

// Anthropic SSE streaming
{
  const { httpsRequestFn, captured } = makeHttpsRequestMock({
    chunks: [
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":30}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"{\\"ok\\":"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"true}"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ],
  });
  const streamed = await invokeProvider({ ...packet, provider: 'anthropic', model: 'claude-sonnet-5', settings: { max_tokens: 16384 } }, {
    env: { [envKey('ANTHROPIC')]: 'synthetic-anthropic' },
    httpsRequestFn,
  });
  assert.equal(captured[0].options.hostname, 'api.anthropic.com');
  assert.equal(captured[0].body.stream, true);
  assert.equal(streamed.text, '{"ok":true}');
  assert.deepEqual(streamed.usage, { input_tokens: 30, output_tokens: 7 });
}

// Google Gemini SSE streaming (:streamGenerateContent?alt=sse)
{
  const { httpsRequestFn, captured } = makeHttpsRequestMock({
    chunks: [
      'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"internal thinking"},{"text":"{\\"ok\\":"}]}}]}\n\n',
      'data: {"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"true}"}]}}],"usageMetadata":{"promptTokenCount":18,"candidatesTokenCount":6,"thoughtsTokenCount":4}}\n\n',
    ],
  });
  const streamed = await invokeProvider({ ...packet, provider: 'google', model: 'gemini-4-carbon', settings: { max_tokens: 32768, reasoning_effort: 'low' } }, {
    env: { [envKey('GEMINI')]: 'synthetic-gemini' },
    httpsRequestFn,
  });
  assert.equal(captured[0].options.hostname, 'generativelanguage.googleapis.com');
  assert.equal(captured[0].options.path, '/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse');
  assert.equal(streamed.text, '{"ok":true}');
  assert.deepEqual(streamed.usage, { input_tokens: 18, output_tokens: 6, reasoning_tokens: 4 });
}

// Empty completed stream produces INCOMPLETE_RESPONSE / EMPTY_MODEL_OUTPUT (distinct from DLP rejection).
{
  const { httpsRequestFn } = makeHttpsRequestMock({
    chunks: [
      'data: {"choices":[{"delta":{"content":"   "},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ],
  });
  await assert.rejects(
    invokeProvider(packet, { env: { [envKey('XAI')]: 'synthetic-xai' }, httpsRequestFn }),
    error => error?.code === 'INCOMPLETE_RESPONSE' && error?.terminationReason === 'EMPTY_MODEL_OUTPUT',
  );
}

// Google SSE MAX_TOKENS preserves usage diagnostics.
{
  const { httpsRequestFn } = makeHttpsRequestMock({
    chunks: [
      'data: {"candidates":[{"finishReason":"MAX_TOKENS","content":{"parts":[{"text":"{\\"partial\\":"}]}}],"usageMetadata":{"promptTokenCount":100,"candidatesTokenCount":32768,"thoughtsTokenCount":20000}}\n\n',
    ],
  });
  await assert.rejects(
    invokeProvider({ ...packet, provider: 'google', model: 'gemini-4-carbon', settings: { max_tokens: 32768, reasoning_effort: 'low' } }, {
      env: { [envKey('GEMINI')]: 'synthetic-gemini' },
      httpsRequestFn,
    }),
    error => error?.code === 'INCOMPLETE_RESPONSE'
      && error?.terminationReason === 'MAX_OUTPUT_TOKENS'
      && error?.usage?.reasoning_tokens === 20000,
  );
}

console.log('provider invocation behavioral tests passed');
