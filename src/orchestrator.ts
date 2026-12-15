
import { generateBatchSystemInstruction, generateBatchUserPrompt, generateTargetedBatchUserPrompt } from './prompts';
import { BATCH_DEFINITIONS, BATCH_IDS, expectedBatchOutputIdsFor, knowledgeBaseService } from './knowledge_base';
import { runStage, serverLog, RunContext, isNonRetryableGovernanceError, isUncertainProviderAttempt, StageExecutionError, StageExhaustedError } from './services/modelRouter';
import { StageId } from './models';
// @ts-expect-error Pure JS contracts are also consumed by the server-side worker.
import { OUTPUT_CONTRACT_IDS, assertForensicBatchIds, forensicBucketsFromContract, forensicClientFailureCode, validateOutputContractText } from '../lib/outputContracts.js';
import { EvidenceCheckItem, EvidenceCheckResult, EvidenceLaneStagePacket, ImageInput, SemanticGapRetrievalPassTrace, SemanticGapRetrievalTrace } from './types';
import { assertEvidenceLaneStagePacket } from './services/evidenceStagePacketService';
import {
  applyEvidenceCheckToBatch,
  BatchAuditResult,
  evidenceItemsNeedingRescan,
  inspectBatchCitations,
  mergeEvidenceCheckResults,
  runEvidenceCheck,
  summarizeEvidenceCheck
} from './services/evidenceCheckService';

export interface Phase1SourcePackets {
  packets: Record<string, EvidenceLaneStagePacket>;
  recovered?: ReadonlyMap<string, Phase1DomainResult>;
  resetExpandedPacket?: (domain: string) => void;
  saveDomain?: (domain: string, result: Phase1DomainResult) => Promise<void>;
  expandWeakEvidence?: (input: {
    batchId: string;
    ctx: RunContext;
    items: EvidenceCheckItem[];
    pass: 1 | 2;
    seenTerms: Set<string>;
    packet: EvidenceLaneStagePacket;
  }) => Promise<{
    packet: EvidenceLaneStagePacket;
    trace: Omit<SemanticGapRetrievalPassTrace, 'evidence_status_after' | 'verdict_change'>;
  }>;
}

export interface Phase1Result {
  phase_1_audit_logs: {
    maturity: Record<string, any>;
    antipattern: Record<string, any>;
  };
  evidence_check: EvidenceCheckResult;
  failed_batches: string[];
  models_used: string[];
  targeted_rescan_models_used: string[];
  evidence_check_models_used: string[];
  evidence_adjudication_models_used: string[];
  evidence_gap_analysis_models_used: string[];
  semantic_gap_retrieval: SemanticGapRetrievalTrace;
  meta?: Record<string, any>;
}

export interface Phase1DomainResult {
  audit: BatchAuditResult;
  evidenceCheck: EvidenceCheckResult;
  passes: SemanticGapRetrievalTrace['passes'];
  citations: NonNullable<SemanticGapRetrievalTrace['citation_recovery']>;
  models: string[];
  rescanModels: string[];
  evidenceModels: string[];
  adjudicationModels: string[];
  gapModels: string[];
  uncertainAttempt: boolean;
}

const runSingleBatch = async (
  batchId: string,
  text: string,
  images: ImageInput[],
  ctx: RunContext,
  userPromptOverride?: string,
  stage: StageId = 'forensic_audit',
  expectedIds?: { maturity: string[]; antipattern: string[] },
): Promise<BatchAuditResult & { model_used?: string }> => {
  const definitions = BATCH_DEFINITIONS[batchId];
  const systemInstruction = generateBatchSystemInstruction(batchId, definitions.title);
  const userPrompt = userPromptOverride || generateBatchUserPrompt(batchId, definitions);
  const kbStage = stage === 'targeted_rescan' ? 'targeted_rescan' : 'forensic_audit';
  const criterionIds = stage === 'targeted_rescan' && expectedIds
    ? [...expectedIds.maturity, ...expectedIds.antipattern]
    : undefined;
  const referenceKbContext = await knowledgeBaseService.fetchReferenceKnowledgeBaseContext({
    batchId,
    stage: kbStage,
    criterionIds,
    label: kbStage,
  });

  const userText = `${userPrompt}

<KNOWLEDGE_CONTEXT source_role="GOVERNED_KNOWLEDGE">
${referenceKbContext}
</KNOWLEDGE_CONTEXT>

<EVIDENCE_CONTEXT source_role="CUSTOMER_EVIDENCE">
${text}
</EVIDENCE_CONTEXT>`;

  const expected = expectedIds || expectedBatchOutputIdsFor(batchId);
  const contractId = stage === 'targeted_rescan' ? OUTPUT_CONTRACT_IDS.targetedRescan : OUTPUT_CONTRACT_IDS.forensicAudit;
  const validateBatchOutput = (value: string): void => {
    try {
      assertForensicBatchIds(validateOutputContractText(contractId, value), expected);
    } catch (error: any) {
      const code = forensicClientFailureCode(error);
      throw Object.assign(new Error(code), { code });
    }
  };
  const response = await runStage(stage, {
    userText,
    systemInstruction,
    images,
    outputContract: contractId,
    validateOutput: validateBatchOutput,
  }, ctx);
  const parsed = forensicBucketsFromContract(validateOutputContractText(contractId, response.text));
  return { ...parsed, model_used: response.modelUsed.id };
};

const packetForBatch = (
  batchId: string,
  sourcePackets?: Phase1SourcePackets
): { text: string; images: ImageInput[]; packet: EvidenceLaneStagePacket } => {
  if (!sourcePackets) {
    throw new Error(`Governed source packets are required for batch ${batchId}.`);
  }
  const packet = sourcePackets?.packets?.[batchId];
  if (!packet) {
    throw new Error(`Governed source packet is missing for batch ${batchId}.`);
  }
  assertEvidenceLaneStagePacket(packet);
  if (packet.domain_id !== batchId) throw new Error('EVIDENCE_STAGE_PACKET_SCOPE_MISMATCH');
  return { text: packet.text, images: packet.images, packet };
};

const mergeBatchResult = (base: BatchAuditResult, patch: BatchAuditResult): BatchAuditResult => ({
  maturity: { ...(base.maturity || {}), ...(patch.maturity || {}) },
  antipattern: { ...(base.antipattern || {}), ...(patch.antipattern || {}) },
});

const batchFailureFields = (error: unknown): { error_code: string; failed_models?: string; failed_codes?: string } => {
  if (error instanceof StageExhaustedError) {
    return {
      error_code: error.code,
      failed_models: error.failed_models || undefined,
      failed_codes: error.failed_codes || undefined,
    };
  }
  if (error instanceof StageExecutionError) return { error_code: error.code };
  const named = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : '';
  if (named.startsWith('INVALID_BATCH_OUTPUT_') || named === 'INVALID_OUTPUT_CONTRACT') return { error_code: named };
  const message = error instanceof Error ? error.message : '';
  if (message.includes('All models exhausted')) return { error_code: 'MODELS_EXHAUSTED' };
  if (message.includes('not valid JSON')) return { error_code: 'INVALID_MODEL_OUTPUT' };
  if (message.includes('empty result')) return { error_code: 'EMPTY_MODEL_OUTPUT' };
  if (message.includes('INVALID_BATCH_OUTPUT_IDS')) return { error_code: 'INVALID_BATCH_OUTPUT_IDS' };
  if (message.includes('INVALID_BATCH_OUTPUT_SCHEMA')) return { error_code: 'INVALID_BATCH_OUTPUT_SCHEMA' };
  if (message.includes('INVALID_BATCH_OUTPUT_PROVENANCE')) return { error_code: 'INVALID_BATCH_OUTPUT_PROVENANCE' };
  return { error_code: 'BATCH_PROCESSING_FAILED' };
};

const batchFailureCode = (error: unknown): string => batchFailureFields(error).error_code;

const unavailableEvidenceCheck = (batchId: string, failureCode: string): EvidenceCheckResult => {
  const expected = expectedBatchOutputIdsFor(batchId);
  const items: EvidenceCheckItem[] = (['maturity', 'antipattern'] as const).flatMap(stream =>
    expected[stream].map(id => ({
      stream,
      id,
      status: 'missing' as const,
      original_count: 0,
      verified_count: 0,
      rationale: 'Domain analysis was unavailable after retry; no evidence verdict was produced.',
      rescan_recommended: false,
      quote_supported: false,
      verification_unresolved: true,
      ...(stream === 'antipattern' ? {
        antipattern_absence_status: 'unknown_absent' as const,
        coverage_reason: 'Domain analysis was unavailable, so neither presence nor tested absence can be claimed.',
      } : {}),
    }))
  );
  return {
    ...summarizeEvidenceCheck(batchId, items, []),
    failed: true,
    failure_reason: `Domain analysis unavailable (${failureCode}).`,
  };
};

// Deterministically records a silent domain as Not assessed without dispatching
// LLM forensic_audit or evidence_check calls when zero eligible customer chunks
// were routed for the design area.
const buildDeterministicSilentDomainResult = (batchId: string): Phase1DomainResult => {
  const expected = expectedBatchOutputIdsFor(batchId);
  const reason = 'No domain-relevant customer evidence chunks were routed for this design area.';
  const maturity: Record<string, any> = {};
  const antipattern: Record<string, any> = {};
  const items: EvidenceCheckItem[] = [];
  for (const id of expected.maturity) {
    maturity[id] = {
      count: 0,
      assessment_status: 'not_assessed',
      question_results: ['unknown', 'unknown', 'unknown'],
      status: 'NOK',
      evidence: reason,
      evidence_quotes: [],
      reasoning: `Domain ${batchId} skipped deterministically: ${reason}`,
      evidence_check_status: 'missing',
      verification_unresolved: false,
    };
    items.push({
      stream: 'maturity',
      id,
      status: 'missing',
      assessment_status: 'not_assessed',
      original_count: 0,
      verified_count: 0,
      rationale: reason,
      rescan_recommended: false,
      quote_supported: false,
      verification_unresolved: false,
    });
  }
  for (const id of expected.antipattern) {
    antipattern[id] = {
      count: 0,
      assessment_status: 'not_assessed',
      question_results: ['unknown', 'unknown', 'unknown'],
      status: 'OK',
      evidence: reason,
      evidence_quotes: [],
      reasoning: `Domain ${batchId} skipped deterministically: ${reason}`,
      evidence_check_status: 'missing',
      verification_unresolved: false,
      antipattern_absence_status: 'unknown_absent',
      coverage_reason: `${reason} Anti-pattern absence cannot be verified.`,
    };
    items.push({
      stream: 'antipattern',
      id,
      status: 'missing',
      assessment_status: 'not_assessed',
      original_count: 0,
      verified_count: 0,
      rationale: reason,
      rescan_recommended: false,
      quote_supported: false,
      verification_unresolved: false,
      antipattern_absence_status: 'unknown_absent',
      coverage_reason: `${reason} Anti-pattern absence cannot be verified.`,
    });
  }
  return {
    audit: { maturity, antipattern },
    evidenceCheck: {
      ...summarizeEvidenceCheck(batchId, items, []),
      failed: false,
    },
    passes: [],
    citations: [],
    models: [],
    rescanModels: [],
    evidenceModels: [],
    adjudicationModels: [],
    gapModels: [],
    uncertainAttempt: false,
  };
};

const feedbackForRescan = (items: EvidenceCheckItem[]): string => {
  return items
    .map(item => `${item.stream}.${item.id}: scanner=${item.original_count}, verifier=${item.verified_count}, status=${item.status}. ${item.rationale}`)
    .join('\n');
};

const runTargetedRescan = async (
  batchId: string,
  text: string,
  images: ImageInput[],
  ctx: RunContext,
  items: EvidenceCheckItem[]
): Promise<BatchAuditResult & { model_used?: string }> => {
  const definitions = BATCH_DEFINITIONS[batchId];
  const maturityIds = items.filter(i => i.stream === 'maturity').map(i => i.id);
  const antipatternIds = items.filter(i => i.stream === 'antipattern').map(i => i.id);
  const prompt = generateTargetedBatchUserPrompt(
    batchId,
    definitions,
    maturityIds,
    antipatternIds,
    feedbackForRescan(items)
  );
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await runSingleBatch(batchId, text, images, ctx, prompt, 'targeted_rescan', { maturity: maturityIds, antipattern: antipatternIds });
    } catch (error) {
      lastError = error;
      if (isUncertainProviderAttempt(error) || isNonRetryableGovernanceError(error)) break;
    }
  }
  throw lastError;
};

export const runPhase1Audit = async (
  text: string,
  images: ImageInput[],
  onProgress: (completed: number, total: number, batchId?: string) => void,
  ctx: RunContext,
  sourcePackets?: Phase1SourcePackets,
  batchIds: string[] = BATCH_IDS,
): Promise<Phase1Result> => {
  const batches = batchIds.length > 0 ? batchIds : BATCH_IDS;
  const totalBatches = batches.length;

  const aggregated: Phase1Result = {
    phase_1_audit_logs: { maturity: {}, antipattern: {} },
    evidence_check: mergeEvidenceCheckResults([]),
    failed_batches: [],
    models_used: [],
    targeted_rescan_models_used: [],
    evidence_check_models_used: [],
    evidence_adjudication_models_used: [],
    evidence_gap_analysis_models_used: [],
    semantic_gap_retrieval: {
      schema_version: 'semantic_gap_retrieval_trace_v1',
      policy_version: 'weak_evidence_semantic_retrieval_v1',
      mode: 'active',
      scoring_authority: false,
      max_passes: 2,
      passes: [],
      citation_recovery: [],
    },
  };

  let completedCount = 0;
  const modelsSeen = new Set<string>();
  const targetedRescanModelsSeen = new Set<string>();
  const evidenceModelsSeen = new Set<string>();
  const evidenceAdjudicationModelsSeen = new Set<string>();
  const evidenceGapAnalysisModelsSeen = new Set<string>();
  const evidenceResults: EvidenceCheckResult[] = [];

  const mergeDomain = (result: Phase1DomainResult) => {
    Object.assign(aggregated.phase_1_audit_logs.maturity, result.audit.maturity);
    Object.assign(aggregated.phase_1_audit_logs.antipattern, result.audit.antipattern);
    evidenceResults.push(result.evidenceCheck);
    aggregated.semantic_gap_retrieval.passes.push(...result.passes);
    aggregated.semantic_gap_retrieval.citation_recovery!.push(...result.citations);
    result.models.forEach(model => modelsSeen.add(model));
    result.rescanModels.forEach(model => targetedRescanModelsSeen.add(model));
    result.evidenceModels.forEach(model => evidenceModelsSeen.add(model));
    result.adjudicationModels.forEach(model => evidenceAdjudicationModelsSeen.add(model));
    result.gapModels.forEach(model => evidenceGapAnalysisModelsSeen.add(model));
  };

  onProgress(0, totalBatches);

  const auditPromises = batches.map(async (batchId) => {
    const recovered = sourcePackets?.recovered?.get(batchId);
    if (recovered) {
      mergeDomain(recovered);
      onProgress(++completedCount, totalBatches, batchId);
      return;
    }
    const batchStarted = Date.now();
    let lastError: unknown = null;
    let uncertainAttempt = false;
    const batchContext = { ...ctx, onUncertainAttempt: () => {
      uncertainAttempt = true;
      ctx.onUncertainAttempt?.();
    } };
    for (let attempt = 1; attempt <= 2; attempt++) {
      const passes: Phase1DomainResult['passes'] = [];
      const models = new Set<string>();
      const rescanModels = new Set<string>();
      const evidenceModels = new Set<string>();
      const adjudicationModels = new Set<string>();
      const gapModels = new Set<string>();
      try {
        const packetInput = packetForBatch(batchId, sourcePackets);
        serverLog(ctx.runId, packetInput.packet.coverage.weak ? 'warn' : 'info', 'source_packet_used', {
          batch: batchId,
          chunks: packetInput.packet.coverage.included_chunks,
          candidates: packetInput.packet.coverage.candidate_chunks,
          weak_coverage: packetInput.packet.coverage.weak,
          fallback: 'none',
          chars: packetInput.text.length,
          images: packetInput.images.length,
          evidence_stage_packet_hash: packetInput.packet.integrity_hash,
        });

        if (packetInput.packet.coverage.included_chunks === 0 && packetInput.images.length === 0) {
          const silentDomain = buildDeterministicSilentDomainResult(batchId);
          serverLog(ctx.runId, 'info', 'domain_audit_skipped', {
            batch: batchId,
            reason_code: 'NO_ELIGIBLE_CHUNKS',
            candidates: packetInput.packet.coverage.candidate_chunks,
          });
          await sourcePackets?.saveDomain?.(batchId, silentDomain);
          mergeDomain(silentDomain);
          lastError = null;
          break;
        }

        let batchResult = await runSingleBatch(batchId, packetInput.text, packetInput.images, batchContext);
        if (!batchResult.maturity && !batchResult.antipattern) {
          throw new Error('Batch returned empty result (no maturity or antipattern keys).');
        }
        if (batchResult.model_used) models.add(batchResult.model_used);

        const citationCheck = inspectBatchCitations(batchResult, packetInput.packet);
        batchResult = { ...citationCheck.batch, model_used: batchResult.model_used };
        const { rejected, repairs } = citationCheck;
        const unresolved = new Set(rejected.keys());
        const keyFor = (item: EvidenceCheckItem) => `${item.stream}.${item.id}`;
        const initialAdjudicationKeys = new Set(Object.entries(expectedBatchOutputIdsFor(batchId))
          .flatMap(([stream, ids]) => ids.map(id => `${stream}.${id}`)).filter(key => !unresolved.has(key)));
        let evidenceCheck = await runEvidenceCheck(batchId, batchResult, packetInput.text, packetInput.images, batchContext, initialAdjudicationKeys);
        if (evidenceCheck.model_used) evidenceModels.add(evidenceCheck.model_used);
        if (evidenceCheck.adjudication_model_used) adjudicationModels.add(evidenceCheck.adjudication_model_used);
        const rescannedKeys = new Set<string>();
        const preRescanCounts = new Map<string, number>();
        const seenTerms = new Set<string>();
        let currentPacket = packetInput.packet;
        for (let pass = 1 as 1 | 2; pass <= 2; pass = (pass + 1) as 1 | 2) {
          const weak = new Set(evidenceItemsNeedingRescan(evidenceCheck).map(keyFor));
          const candidates = evidenceCheck.items.filter(item => weak.has(keyFor(item)) || unresolved.has(keyFor(item)));
          if (evidenceCheck.failed || candidates.length === 0 || !sourcePackets?.expandWeakEvidence) break;
          const expansion = await sourcePackets.expandWeakEvidence({ batchId, ctx: batchContext, items: candidates, pass, seenTerms, packet: currentPacket });
          const trace = expansion.trace;
          if (trace.gap_analysis_model) gapModels.add(trace.gap_analysis_model);
          const expanded = trace.selected_chunk_ids.length > 0;
          // Re-read an unchanged packet only for deterministically rejected citations,
          // never for general silence. This still consumes a regular rescan pass.
          const needsRescan = expanded ? candidates : candidates.filter(item => unresolved.has(keyFor(item)));
          const recordPass = (after: Record<string, EvidenceCheckItem['status']>, change: SemanticGapRetrievalPassTrace['verdict_change']) => {
            passes.push({ ...trace, evidence_status_after: after, verdict_change: change });
          };
          if (needsRescan.length === 0) {
            recordPass({ ...trace.evidence_status_before }, 'unchanged');
            break;
          }
          if (expanded) {
            assertEvidenceLaneStagePacket(expansion.packet);
            if (expansion.packet.domain_id !== batchId) throw new Error('EVIDENCE_STAGE_PACKET_SCOPE_MISMATCH');
            currentPacket = expansion.packet;
          }
          const targetKeys = new Set(needsRescan.map(keyFor));
          for (const item of needsRescan) {
            const key = keyFor(item);
            rescannedKeys.add(key);
            if (!preRescanCounts.has(key)) preRescanCounts.set(key, item.original_count);
            if (unresolved.has(key)) Object.assign(rejected.get(key)!, {
              rescan_packet_hash: currentPacket.integrity_hash,
              outcome: 'rescan_unavailable',
            });
          }
          serverLog(ctx.runId, 'warn', 'evidence_check_targeted_rescan', {
            batch: batchId,
            criteria_count: needsRescan.length,
            semantic_pass: pass,
            new_chunks: trace.selected_chunk_ids.length,
          });
          try {
            const rescanResult = await runTargetedRescan(batchId, currentPacket.text, currentPacket.images, batchContext, needsRescan.map(item =>
              unresolved.has(keyFor(item)) ? { ...item, rationale: `Citation rejected (${rejected.get(keyFor(item))!.reason}). Recheck the criterion in the approved packet and cite exact chunks.` } : item));
            if (rescanResult.model_used) {
              rescanModels.add(rescanResult.model_used);
              serverLog(ctx.runId, 'info', 'targeted_rescan_model_used', {
                batch: batchId,
                model: rescanResult.model_used,
                criteria_count: needsRescan.length,
                semantic_pass: pass,
              });
            }
            const checkedPatch = inspectBatchCitations(rescanResult, currentPacket);
            const rescannedBatchResult = mergeBatchResult(batchResult, checkedPatch.batch);
            const rescannedEvidenceCheck = await runEvidenceCheck(batchId, rescannedBatchResult, currentPacket.text, currentPacket.images, batchContext,
              new Set([...targetKeys].filter(key => !checkedPatch.rejected.has(key))));
            if (rescannedEvidenceCheck.model_used) evidenceModels.add(rescannedEvidenceCheck.model_used);
            if (rescannedEvidenceCheck.adjudication_model_used) adjudicationModels.add(rescannedEvidenceCheck.adjudication_model_used);
            if (rescannedEvidenceCheck.failed) {
              recordPass({ ...trace.evidence_status_before }, 'verification_unavailable');
              serverLog(ctx.runId, 'warn', 'targeted_rescan_verification_unavailable', {
                batch: batchId,
                criteria_count: needsRescan.length,
                semantic_pass: pass,
                error_code: 'EVIDENCE_CHECK_FAILED',
                fallback: 'previous_verified_result',
              });
              break;
            }
            const nextItems = new Map(rescannedEvidenceCheck.items.map(item => [keyFor(item), item]));
            evidenceCheck.items = evidenceCheck.items.map(item => {
              const key = keyFor(item);
              if (!targetKeys.has(key)) return item;
              const next = nextItems.get(key)!;
              const issue = unresolved.has(key) ? rejected.get(key)! : undefined;
              const candidateIssue = checkedPatch.rejected.get(key);
              const reverified = next.assessment_status === 'assessed' && next.quote_supported
                && (next.status === 'supported' || next.status === 'weak');
              if (candidateIssue || (issue && !reverified)) {
                if (issue) issue.outcome = 'rescan_rejected';
                else if (candidateIssue) repairs.push({ ...candidateIssue, outcome: 'rescan_rejected' });
                return item;
              }
              if (issue) {
                issue.outcome = 'rescan_reverified';
                unresolved.delete(key);
              }
              batchResult[item.stream]![item.id] = checkedPatch.batch[item.stream]![item.id];
              return next;
            });
            repairs.push(...checkedPatch.repairs);
            const after = new Map(evidenceCheck.items.map(item => [keyFor(item), unresolved.has(keyFor(item)) ? 'unsupported' as const : item.status]));
            const evidenceStatusAfter = Object.fromEntries(Object.entries(trace.evidence_status_before).map(([key, before]) => [key, after.get(key) || before]));
            const statusRank = { missing: 0, unsupported: 1, weak: 2, supported: 3 } as const;
            const statusDeltas = Object.entries(trace.evidence_status_before).map(([key, before]) =>
              statusRank[evidenceStatusAfter[key]] - statusRank[before]);
            recordPass(evidenceStatusAfter, statusDeltas.some(delta => delta > 0) ? 'improved'
              : statusDeltas.some(delta => delta < 0) ? 'regressed' : 'unchanged');
            if (!expanded) break;
          } catch (error) {
            recordPass({ ...trace.evidence_status_before }, 'verification_unavailable');
            serverLog(ctx.runId, 'warn', 'targeted_rescan_unavailable', {
              batch: batchId,
              criteria_count: needsRescan.length,
              semantic_pass: pass,
              error_code: batchFailureCode(error),
              fallback: 'verified_downgrades',
            });
            break;
          }
        }
        // Do not let an expanded final manifest retroactively validate an old verdict.
        // Without question-level citations, any remaining unbound quote defeats the aggregate.
        evidenceCheck.items = evidenceCheck.items.map(item => {
          if (!unresolved.has(keyFor(item))) return item;
          const entry = batchResult[item.stream]![item.id];
          const reason = 'Verification gap: one or more citations could not be bound to the approved evidence packet. Supply source-bound evidence for the affected questions.';
          batchResult[item.stream]![item.id] = { ...entry, evidence: reason, evidence_quotes: [] };
          if (item.verification_unresolved) return item;
          return { ...item, status: 'unsupported', assessment_status: 'not_assessed', verified_count: 0, rationale: reason,
            quote_supported: false, rescan_recommended: false,
            ...(item.stream === 'antipattern' ? { antipattern_absence_status: 'unknown_absent', coverage_reason: reason } : {}) };
        });

        if (evidenceCheck.items.length > 0) {
          const evidenceFailure = evidenceCheck.failed;
          const evidenceFailureReason = evidenceCheck.failure_reason;
          const checked = applyEvidenceCheckToBatch(batchResult, evidenceCheck, rescannedKeys);
          batchResult = checked.batch as BatchAuditResult & { model_used?: string };
          const adjustments = checked.adjustments.map(a => {
            const original = preRescanCounts.get(`${a.stream}.${a.id}`);
            return original === undefined ? a : { ...a, original_count: original };
          });
          evidenceCheck = {
            ...summarizeEvidenceCheck(batchId, evidenceCheck.items, adjustments),
            model_used: evidenceCheck.model_used,
            adjudication_model_used: evidenceCheck.adjudication_model_used,
            failed: evidenceFailure,
            failure_reason: evidenceFailureReason,
          };
        }
        const completed: Phase1DomainResult = {
          audit: batchResult, evidenceCheck, passes, citations: [...repairs, ...rejected.values()],
          models: [...models], rescanModels: [...rescanModels], evidenceModels: [...evidenceModels],
          adjudicationModels: [...adjudicationModels], gapModels: [...gapModels], uncertainAttempt,
        };
        if (!evidenceCheck.failed) await sourcePackets?.saveDomain?.(batchId, completed);
        mergeDomain(completed);
        serverLog(ctx.runId, 'info', 'batch_complete', {
          batch: batchId,
          attempt,
          model: batchResult.model_used,
          evidence_check_model: evidenceCheck.model_used || 'n/a',
          evidence_adjudication_model: evidenceCheck.adjudication_model_used || 'n/a',
          evidence_downgrades: evidenceCheck.downgraded_count,
          evidence_rescans: evidenceCheck.rescan_count,
          duration_ms: Date.now() - batchStarted,
        });
        lastError = null;
        break;
      } catch (error: any) {
        lastError = error;
        const failure = batchFailureFields(error);
        console.warn(`[Landing Zone] [${ctx.runId}] Batch ${batchId} attempt ${attempt} failed with error_code=${failure.error_code}.`);
        serverLog(ctx.runId, 'warn', 'batch_attempt_failed', {
          batch: batchId,
          attempt,
          ...failure,
        });
        if (uncertainAttempt || isUncertainProviderAttempt(error) || isNonRetryableGovernanceError(error)) break;
        if (attempt === 1) sourcePackets?.resetExpandedPacket?.(batchId);
      }
    }
    if (lastError) {
      const failure = batchFailureFields(lastError);
      console.error(`[Landing Zone] [${ctx.runId}] Batch ${batchId} could not complete.`);
      aggregated.failed_batches.push(batchId);
      evidenceResults.push(unavailableEvidenceCheck(batchId, failure.error_code));
      serverLog(ctx.runId, 'error', 'batch_failed', { batch: batchId, ...failure });
    }
    completedCount++;
    onProgress(completedCount, totalBatches, batchId);
  });

  await Promise.all(auditPromises);
  aggregated.models_used = Array.from(modelsSeen).sort();
  aggregated.targeted_rescan_models_used = Array.from(targetedRescanModelsSeen).sort();
  aggregated.evidence_check_models_used = Array.from(evidenceModelsSeen).sort();
  aggregated.evidence_adjudication_models_used = Array.from(evidenceAdjudicationModelsSeen).sort();
  aggregated.evidence_gap_analysis_models_used = Array.from(evidenceGapAnalysisModelsSeen).sort();
  aggregated.semantic_gap_retrieval.passes.sort((a, b) =>
    a.domain_id.localeCompare(b.domain_id) || a.pass - b.pass
  );
  aggregated.semantic_gap_retrieval.citation_recovery?.sort((a, b) =>
    a.domain_id.localeCompare(b.domain_id) || a.criterion_id.localeCompare(b.criterion_id));
  aggregated.evidence_check = mergeEvidenceCheckResults(evidenceResults.sort((a, b) => (a.batch_id || '').localeCompare(b.batch_id || '')));
  return aggregated;
};
