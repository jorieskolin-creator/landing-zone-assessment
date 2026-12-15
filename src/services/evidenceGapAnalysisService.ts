import type { EvidenceCheckItem } from '../types';
import { LANDING_ZONE_CRITERION_INDEX } from '../knowledge_base';
import { runStage, type RunContext } from './modelRouter';
// @ts-expect-error Pure JS contract is also consumed by the serverless API.
import { OUTPUT_CONTRACT_IDS, validateOutputContractText } from '../../lib/outputContracts.js';
// @ts-expect-error Pure JS catalog request builder is shared with verification tests.
import { buildCatalogGapRequest, isValidGapQueryTerm } from '../../lib/evidenceGapRequest.js';

interface GapQueryOutput {
  schema_version: 'assessment_evidence_gap_query_v1';
  domain_id: string;
  queries: Array<{ criterion_id: string; themes: string[]; terms: string[] }>;
}

export interface EvidenceGapAnalysisResult {
  terms?: string[];
  model_used?: string;
  failed: boolean;
}

const safeSummary = (value: string | undefined): string => (value || '')
  .replace(/[<>]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, 500);

const validateSemanticOutput = (
  text: string,
  domainId: string,
  expectedCriterionIds: Set<string>,
): GapQueryOutput => {
  const parsed = validateOutputContractText(OUTPUT_CONTRACT_IDS.evidenceGapQuery, text) as GapQueryOutput;
  if (parsed.domain_id !== domainId
    || parsed.queries.length !== expectedCriterionIds.size
    || parsed.queries.some(query => !expectedCriterionIds.has(query.criterion_id))
    || new Set(parsed.queries.map(query => query.criterion_id)).size !== parsed.queries.length
    || parsed.queries.some(query => [...query.themes, ...query.terms].some(value => !isValidGapQueryTerm(value)))) {
    throw new Error('INVALID_EVIDENCE_GAP_QUERY');
  }
  return parsed;
};

const interleaveQueryTerms = (queries: GapQueryOutput['queries']): string[] => {
  const pools = queries.map(query => [...query.themes, ...query.terms]);
  const terms: string[] = [];
  for (let index = 0; pools.some(pool => index < pool.length); index++) {
    for (const pool of pools) if (index < pool.length) terms.push(pool[index]);
  }
  return [...new Set(terms)];
};

export interface CatalogPreAuditCriterionInput {
  criterion_id: string;
  concept_id?: string;
  title?: string;
  catalog_seed_terms?: string[];
}

// Catalog-only pre-audit Round 2 gap retrieval: sends ONLY catalog criterion
// and concept metadata (zero customer text) to propose synonym labels for
// local corroborated chunk search before Phase 1 runs.
export const analyzeCatalogPreAuditGaps = async (input: {
  domainId: string;
  criteria: CatalogPreAuditCriterionInput[];
  seenTerms: Set<string>;
  ctx: RunContext;
}): Promise<EvidenceGapAnalysisResult> => {
  if (!input.criteria.length) return { failed: false };
  const payload = buildCatalogGapRequest({
    domainId: input.domainId,
    criteria: input.criteria,
    pass: 1,
    previouslyUsedTerms: [...input.seenTerms],
  });
  const expectedCriterionIds = new Set<string>(payload.criteria.map((item: { criterion_id: string }) => item.criterion_id));
  if (expectedCriterionIds.size === 0) return { failed: false };
  const systemInstruction = `You are a catalog-only pre-audit search synonym planner for a Landing Zone assessment. Using ONLY the supplied catalog criterion IDs, concept IDs, and catalog seed terms (zero customer text is provided), propose concise search themes and synonyms (including provider-specific Azure/AWS/GCP, IaC, Terraform/Bicep/ARM, policy, and bilingual labels) for deterministic local search.

Return the exact ${OUTPUT_CONTRACT_IDS.evidenceGapQuery} JSON contract. Use each supplied criterion_id exactly. Do not score, classify, diagnose, recommend, infer customer state, or request external search. Maximum four themes and eight terms per criterion.`;

  try {
    let validated: GapQueryOutput | undefined;
    const response = await runStage('evidence_gap_analysis', {
      userText: JSON.stringify(payload),
      systemInstruction,
      outputContract: OUTPUT_CONTRACT_IDS.evidenceGapQuery,
      validateOutput: text => { validated = validateSemanticOutput(text, input.domainId, expectedCriterionIds); },
    }, input.ctx);
    const output = validated || validateSemanticOutput(response.text, input.domainId, expectedCriterionIds);
    const terms = interleaveQueryTerms(output.queries);
    return { terms, model_used: response.modelUsed.id, failed: false };
  } catch {
    return { failed: true };
  }
};

export const analyzeEvidenceGaps = async (input: {
  domainId: string;
  items: EvidenceCheckItem[];
  pass: 1 | 2;
  seenTerms: Set<string>;
  ctx: RunContext;
}): Promise<EvidenceGapAnalysisResult> => {
  const weakItems = input.items.filter(item => item.status === 'weak' && item.rescan_recommended === true);
  if (weakItems.length === 0) return { failed: false };
  const criteria = weakItems.map(item => {
    const definition = LANDING_ZONE_CRITERION_INDEX[item.stream].find(candidate => candidate.id === item.id);
    return {
      criterion_id: `${item.stream}.${item.id}`,
      title: safeSummary(definition?.title),
      assessment_question: safeSummary(definition?.desc),
      low_evidence_summary: safeSummary(item.rationale),
      coverage_summary: safeSummary(item.coverage_reason),
    };
  });
  const expectedCriterionIds = new Set(criteria.map(item => item.criterion_id));
  const userText = JSON.stringify({
    domain_id: input.domainId,
    pass: input.pass,
    weak_criteria: criteria,
    previously_used_terms: [...input.seenTerms].sort().slice(0, 48),
  });
  const systemInstruction = `You are a bounded evidence-retrieval query planner. Convert only the supplied low-evidence criterion summaries into concise semantic search themes and terms for deterministic local search of the already-approved customer Source Registry.

Return the exact ${OUTPUT_CONTRACT_IDS.evidenceGapQuery} JSON contract. Use each supplied criterion_id exactly. Propose synonyms, domain language, and likely labels that may retrieve relevant passages even when wording differs. Do not score, classify, diagnose, recommend, infer facts, request external search, or include source quotes. Do not use or request a knowledge base. Maximum four themes and eight terms per criterion.`;

  try {
    let validated: GapQueryOutput | undefined;
    const response = await runStage('evidence_gap_analysis', {
      userText,
      systemInstruction,
      outputContract: OUTPUT_CONTRACT_IDS.evidenceGapQuery,
      validateOutput: text => { validated = validateSemanticOutput(text, input.domainId, expectedCriterionIds); },
    }, input.ctx);
    const output = validated || validateSemanticOutput(response.text, input.domainId, expectedCriterionIds);
    const terms = interleaveQueryTerms(output.queries);
    return { terms, model_used: response.modelUsed.id, failed: false };
  } catch {
    // Gap-query generation is advisory. Deterministic semantic expansion remains
    // the governed fallback and a model failure must not fail the evidence lane.
    return { failed: true };
  }
};
