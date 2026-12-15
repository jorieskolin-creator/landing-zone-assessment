import { FactCheckClaim, FactCheckResult, StrategySanitationItem } from '../types';
import { tacticIdCaptureRx } from '../kernel/tacticIds';
import {
  isBlockingUnsupportedClaim,
  isDomainTaxonomyHygieneClaim,
  isMisclassifiedButRealClaim,
  isTacticHygieneClaim
} from './qualityGateService';

const clone = <T>(value: T): T =>
  typeof structuredClone === 'function'
    ? structuredClone(value)
    : JSON.parse(JSON.stringify(value));

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const compact = (value: string): string =>
  value.replace(/\s+/g, ' ').trim();

const makeItem = (claim: FactCheckClaim, action: StrategySanitationItem['action']): StrategySanitationItem => ({
  action,
  claim: claim.claim,
  rationale: claim.rationale || '',
  source_location: claim.source_location,
  failure_type: claim.failure_type,
  severity: claim.severity,
  tactic_disposition: claim.tactic_disposition,
});

const isAntipatternBurdenSpendMisuse = (claim: FactCheckClaim): boolean => {
  const blob = `${claim.claim}\n${claim.rationale}`.toLowerCase();
  return blob.includes('anti-pattern burden') && blob.includes('share of cloud spend');
};

const isSanitizableHygieneClaim = (claim: FactCheckClaim): boolean => {
  if (!claim.claim || !claim.source_location) return false;
  return claim.severity === 'WARN_MISCLASSIFIED_BUT_REAL'
    || claim.severity === 'WARN_TACTIC_HYGIENE'
    || isMisclassifiedButRealClaim(claim)
    || isTacticHygieneClaim(claim)
    || isDomainTaxonomyHygieneClaim(claim);
};

const rewriteMetricMisuse = (value: string): { value: string; changed: boolean } => {
  const before = value;
  let next = value.replace(
    /The anti-pattern burden is confirmed at (\d+)%, meaning [^.]*share of cloud spend[^.]*\./gi,
    'The confirmed anti-pattern burden index is $1%, based on validated anti-pattern severity rather than financial spend allocation.',
  );
  next = next.replace(
    /anti-pattern burden is confirmed at (\d+)%[^.]*share of cloud spend[^.]*/gi,
    'confirmed anti-pattern burden index is $1%, based on validated anti-pattern severity rather than financial spend allocation',
  );
  return { value: next, changed: next !== before };
};

const removeClaimFromString = (value: string, claim: string): { value: string; changed: boolean } => {
  const before = value;
  const exact = claim.trim();
  if (!exact) return { value, changed: false };

  if (value.includes(exact)) {
    const sentencePattern = new RegExp(`(?:^|[\\n\\r]|(?<=[.!?])\\s+)[^.!?\\n\\r]*${escapeRegExp(exact)}[^.!?\\n\\r]*[.!?]?`, 'g');
    let next = value.replace(sentencePattern, ' ');
    if (next === value) next = value.replace(exact, '');
    next = next.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    return { value: next, changed: next !== before };
  }

  const withoutTerminalPunctuation = exact.replace(/[.!?]+$/, '').trim();
  const fragmentIndex = value.toLowerCase().indexOf(withoutTerminalPunctuation.toLowerCase());
  if (withoutTerminalPunctuation.length >= 16 && fragmentIndex >= 0) {
    const next = `${value.slice(0, fragmentIndex)}${value.slice(fragmentIndex + withoutTerminalPunctuation.length)}`
      .replace(/^\s*[,;:]?\s*(?:and\s+)?/i, '')
      .replace(/\s+([,.;:!?])/g, '$1')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
    return { value: next, changed: next !== before };
  }

  const normalizedValue = compact(value);
  const normalizedClaim = compact(exact);
  if (normalizedValue.includes(normalizedClaim)) {
    const loose = new RegExp(escapeRegExp(normalizedClaim).replace(/\\ /g, '\\s+'), 'i');
    const next = value.replace(loose, '').replace(/[ \t]{2,}/g, ' ').trim();
    return { value: next, changed: next !== before };
  }

  return { value, changed: false };
};

const sanitizeStringsDeep = (
  value: any,
  claim: FactCheckClaim,
  mode: 'remove' | 'rewrite',
): { value: any; changed: boolean } => {
  if (typeof value === 'string') {
    return mode === 'rewrite'
      ? rewriteMetricMisuse(value)
      : removeClaimFromString(value, claim.claim);
  }
  if (Array.isArray(value)) {
    let changed = false;
    const items: any[] = [];
    for (const item of value) {
      if (typeof item === 'string' && mode === 'remove') {
        const removed = removeClaimFromString(item, claim.claim);
        if (removed.changed) changed = true;
        if (compact(removed.value).length > 0) items.push(removed.value);
      } else {
        const sanitized = sanitizeStringsDeep(item, claim, mode);
        changed ||= sanitized.changed;
        items.push(sanitized.value);
      }
    }
    return { value: items, changed };
  }
  if (value && typeof value === 'object') {
    let changed = false;
    const next: any = {};
    for (const [key, child] of Object.entries(value)) {
      const sanitized = sanitizeStringsDeep(child, claim, mode);
      changed ||= sanitized.changed;
      next[key] = sanitized.value;
    }
    return { value: next, changed };
  }
  return { value, changed: false };
};

const removeRoadmapAction = (strategy: any, claim: FactCheckClaim): boolean => {
  const roadmap = strategy?.phase_3_strategy?.remediation_roadmap;
  if (!Array.isArray(roadmap)) return false;
  let changed = false;
  const claimText = compact(claim.claim);
  if (!claimText) return false;
  const claimLower = claimText.toLowerCase();
  for (const phase of roadmap) {
    if (!Array.isArray(phase?.actions)) continue;
    const kept: string[] = [];
    for (const action of phase.actions) {
      const actionText = compact(String(action || ''));
      if (!actionText) continue;
      const actionLower = actionText.toLowerCase();
      const matches = actionLower.includes(claimLower) || claimLower.includes(actionLower);
      if (matches) {
        changed = true;
      } else {
        kept.push(action);
      }
    }
    phase.actions = kept;
  }
  return changed;
};

const TACTIC_REFERENCE_RX = tacticIdCaptureRx;

const removeTacticReferences = (value: string, tacticIds: Set<string>): string => {
  let next = value;
  for (const tacticId of tacticIds) {
    const reference = `\\[${escapeRegExp(tacticId)}\\]`;
    next = next
      .replace(new RegExp(`\\bapply\\s+${reference}\\s+to\\b`, 'gi'), 'address')
      .replace(new RegExp(`\\buse\\s+${reference}\\s+only\\s+for\\b`, 'gi'), 'perform')
      .replace(new RegExp(`\\bextend\\s+${reference}\\s+from\\b`, 'gi'), 'extend the existing practice from')
      .replace(new RegExp(`\\s+(?:under|through|using|via|with)\\s+${reference}`, 'gi'), '')
      .replace(new RegExp(reference, 'gi'), '');
  }
  return next
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
};

const preserveRoadmapActionWithoutRejectedTactic = (strategy: any, claim: FactCheckClaim): boolean => {
  const roadmap = strategy?.phase_3_strategy?.remediation_roadmap;
  if (!Array.isArray(roadmap)) return false;
  const tacticIds = new Set(Array.from(claim.claim.matchAll(TACTIC_REFERENCE_RX()), match => match[1]));
  const claimText = compact(claim.claim);
  if (tacticIds.size === 0 || !claimText) return false;
  const claimLower = claimText.toLowerCase();
  let changed = false;
  for (const phase of roadmap) {
    if (!Array.isArray(phase?.actions)) continue;
    phase.actions = phase.actions.flatMap((action: unknown) => {
      const actionText = compact(String(action || ''));
      const actionLower = actionText.toLowerCase();
      const matches = actionLower.includes(claimLower) || claimLower.includes(actionLower);
      if (!matches) return actionText ? [action] : [];
      const rewritten = removeTacticReferences(String(action), tacticIds);
      changed ||= rewritten !== String(action);
      return rewritten ? [rewritten] : [];
    });
  }
  return changed;
};

const PERSONA_LOCATIONS = new Set([
  'ciso_leadership',
  'platform_owner',
  'security_owners',
  'application_delivery',
]);

const RECONCILE_STOP_WORDS = new Set([
  'about', 'across', 'after', 'against', 'also', 'always', 'among', 'because', 'before',
  'being', 'between', 'cannot', 'could', 'current', 'domain', 'during', 'ensure', 'every',
  'evidence', 'existing', 'finding', 'findings', 'first', 'found', 'from', 'have', 'into',
  'landing', 'level', 'missing', 'more', 'most', 'must', 'need', 'only', 'other', 'over',
  'phase', 'platform', 'roadmap', 'same', 'should', 'since', 'some', 'such', 'than', 'that',
  'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'under',
  'using', 'very', 'were', 'what', 'when', 'where', 'which', 'while', 'with', 'without',
  'would', 'zone',
]);

// Expands single criterion references ([A1], [AP-G3]) and inclusive ranges
// ([E1-E5], [H1-H5], [A1-5], [AP-B1-AP-B3]) across Landing Zone domains A-H.
export const expandCriterionReferences = (text: string): string[] => {
  const results = new Set<string>();
  const source = String(text || '');
  const rangeRx = /\[(AP-)?([A-H])([1-5])\s*[-–—]\s*(?:(AP-)?([A-H]))?([1-5])\]/gi;
  for (const match of source.matchAll(rangeRx)) {
    const prefix = (match[1] || match[4] || '').toUpperCase();
    const startDomain = match[2].toUpperCase();
    const endDomain = (match[5] || startDomain).toUpperCase();
    const startNum = Number(match[3]);
    const endNum = Number(match[6]);
    if (startDomain === endDomain && startNum <= endNum) {
      for (let n = startNum; n <= endNum; n++) results.add(`${prefix}${startDomain}${n}`);
    }
  }
  const singleRx = /\b(AP-)?([A-H])([1-5])\b/g;
  for (const match of source.matchAll(singleRx)) {
    results.add(`${match[1] || ''}${match[2]}${match[3]}`);
  }
  return Array.from(results);
};

const splitSentences = (text: string): string[] =>
  String(text || '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map(part => part.trim())
    .filter(Boolean);

const premiseTokens = (text: string): Set<string> => new Set(
  String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(token => token.length >= 4 && !RECONCILE_STOP_WORDS.has(token))
);

const premiseOverlap = (target: string, premise: { text: string; tokens: Set<string> }): { matches: boolean } => {
  const targetNorm = compact(target).toLowerCase();
  const premiseNorm = compact(premise.text).toLowerCase();
  if (!targetNorm || !premiseNorm) return { matches: false };
  if (premiseNorm.length >= 16 && (targetNorm.includes(premiseNorm) || premiseNorm.includes(targetNorm))) {
    return { matches: true };
  }
  if (premise.tokens.size < 4) return { matches: false };
  const targetTokens = premiseTokens(target);
  if (targetTokens.size < 4) return { matches: false };
  let shared = 0;
  for (const token of premise.tokens) {
    if (targetTokens.has(token)) shared++;
  }
  const ratio = shared / Math.min(premise.tokens.size, targetTokens.size);
  return { matches: shared >= 4 && ratio >= 0.72 };
};

// Surgical per-premise planning reconciliation:
// - Never pools multi-sentence paragraphs into a single global token bag.
// - Never seeds planning taint from persona summaries, assumptions, or
//   WARN_TACTIC_HYGIENE rewrites.
// - Filters phase why/what sentence-by-sentence so sibling grounded content
//   and unaffected phases survive intact.
export const reconcilePlanning = (
  strategyData: any,
  sanitizedClaims: StrategySanitationItem[],
  protectedActions: ReadonlySet<string> = new Set(),
): { strategyData: any; removed_count: number } => {
  const data = clone(strategyData);
  const strategy = data?.phase_3_strategy;
  if (!strategy || !Array.isArray(sanitizedClaims) || sanitizedClaims.length === 0) {
    return { strategyData: data, removed_count: 0 };
  }

  const premises: Array<{ text: string; tokens: Set<string>; criteria: Set<string> }> = [];
  for (const item of sanitizedClaims) {
    if (!item || item.action === 'rewritten') continue;
    if (item.severity === 'WARN_TACTIC_HYGIENE' || item.severity === 'WARN_MISCLASSIFIED_BUT_REAL') continue;
    if (!item.source_location || PERSONA_LOCATIONS.has(item.source_location)) continue;
    if (!['diagnosis', 'planning_decision', 'roadmap'].includes(item.source_location)) continue;
    if (/\bassumption\b/i.test(item.rationale || '')) continue;
    for (const sentence of splitSentences(item.claim)) {
      const tokens = premiseTokens(sentence);
      if (tokens.size < 3 && compact(sentence).length < 16) continue;
      premises.push({
        text: sentence,
        tokens,
        criteria: new Set(expandCriterionReferences(sentence)),
      });
    }
  }

  if (premises.length === 0) return { strategyData: data, removed_count: 0 };

  let removedCount = 0;
  const matchesAnyPremise = (text: string): boolean => {
    const normalized = compact(text);
    if (!normalized) return false;
    return premises.some(premise => premiseOverlap(normalized, premise).matches);
  };

  if (Array.isArray(strategy.remediation_roadmap)) {
    for (const phase of strategy.remediation_roadmap) {
      if (typeof phase?.why === 'string' && phase.why.trim()) {
        const keptWhy = splitSentences(phase.why).filter(sentence => {
          if (matchesAnyPremise(sentence)) {
            removedCount++;
            return false;
          }
          return true;
        });
        if (keptWhy.length > 0) phase.why = keptWhy.join(' ');
      }
      if (typeof phase?.what === 'string' && phase.what.trim()) {
        const keptWhat = splitSentences(phase.what).filter(sentence => {
          if (matchesAnyPremise(sentence)) {
            removedCount++;
            return false;
          }
          return true;
        });
        if (keptWhat.length > 0) phase.what = keptWhat.join(' ');
      }
      if (Array.isArray(phase?.actions)) {
        phase.actions = phase.actions.filter((rawAction: unknown) => {
          const actionText = compact(String(rawAction || ''));
          if (!actionText) return false;
          if (protectedActions.has(actionText)) return true;
          if (matchesAnyPremise(actionText)) {
            removedCount++;
            return false;
          }
          return true;
        });
      }
    }
  }

  return { strategyData: data, removed_count: removedCount };
};

export const sanitizeStrategyAfterFactCheck = (
  strategyData: any,
  factCheck: FactCheckResult,
): { strategyData: any; factCheck: FactCheckResult; sanitized: StrategySanitationItem[] } => {
  if (factCheck.failed || factCheck.unsupported_claims.length === 0) {
    return { strategyData, factCheck, sanitized: [] };
  }

  let data = clone(strategyData);
  const remaining: FactCheckClaim[] = [];
  const sanitized: StrategySanitationItem[] = [];
  const protectedRewrittenActions = new Set<string>();

  for (const claim of factCheck.unsupported_claims) {
    if (!isBlockingUnsupportedClaim(claim)) {
      if (isSanitizableHygieneClaim(claim)) {
        if (
          claim.source_location === 'roadmap'
          && claim.severity === 'WARN_TACTIC_HYGIENE'
        ) {
          const beforeActions = new Set<string>(
            (data.phase_3_strategy?.remediation_roadmap || [])
              .flatMap((phase: any) => Array.isArray(phase?.actions) ? phase.actions.map((a: unknown) => compact(String(a || ''))) : [])
          );
          if (preserveRoadmapActionWithoutRejectedTactic(data, claim)) {
            for (const phase of data.phase_3_strategy?.remediation_roadmap || []) {
              for (const action of phase?.actions || []) {
                const text = compact(String(action || ''));
                if (text && !beforeActions.has(text)) protectedRewrittenActions.add(text);
              }
            }
            sanitized.push(makeItem(claim, 'rewritten'));
            continue;
          }
        }
        if (claim.source_location === 'roadmap' && removeRoadmapAction(data, claim)) {
          sanitized.push(makeItem(claim, 'quarantined'));
          continue;
        }
        const result = sanitizeStringsDeep(data.phase_3_strategy, claim, 'remove');
        if (result.changed) {
          data.phase_3_strategy = result.value;
          sanitized.push(makeItem(claim, 'quarantined'));
          continue;
        }
      }
      remaining.push(claim);
      continue;
    }

    if (isAntipatternBurdenSpendMisuse(claim)) {
      const result = sanitizeStringsDeep(data.phase_3_strategy, claim, 'rewrite');
      if (result.changed) {
        data.phase_3_strategy = result.value;
        sanitized.push(makeItem(claim, 'rewritten'));
        continue;
      }
    }

    if (claim.source_location === 'roadmap') {
      if (removeRoadmapAction(data, claim)) {
        const result = sanitizeStringsDeep(data.phase_3_strategy, claim, 'remove');
        if (result.changed) {
          data.phase_3_strategy = result.value;
        }
        sanitized.push(makeItem(claim, 'removed'));
        continue;
      }
    }

    const result = sanitizeStringsDeep(data.phase_3_strategy, claim, 'remove');
    if (result.changed) {
      data.phase_3_strategy = result.value;
      sanitized.push(makeItem(claim, 'quarantined'));
      continue;
    }

    remaining.push(claim);
  }

  const reconciled = reconcilePlanning(data, sanitized, protectedRewrittenActions);
  data = reconciled.strategyData;

  return {
    strategyData: data,
    factCheck: {
      ...factCheck,
      unsupported_claims: remaining,
      sanitized_claims: [...(factCheck.sanitized_claims || []), ...sanitized],
    },
    sanitized,
  };
};

interface BlockedStrategyContext {
  evidenceDensity?: number;
  evidenceCheckCompleted?: boolean;
  scoreEvidenceGaps?: string[];
}

const unsafeDiagnosticBlock = (reasons: string[]): boolean => reasons.some(reason =>
  /integrity|security|privacy|no traceable evidence|evidence-check (?:result is missing|did not complete)|analysis unavailable/i.test(reason)
);

export const sanitizeEvidenceSummaryUncertainty = (strategyData: any): any => {
  const data = clone(strategyData || {});
  const summary = data?.phase_3_strategy?.evidence_summary;
  if (!summary || !Array.isArray(summary.confirmed_gaps)) return data;
  const retained: string[] = [];
  const moved: string[] = [];
  for (const value of summary.confirmed_gaps) {
    const gap = typeof value === 'string' ? value.trim() : '';
    if (/^(?:complete absence of|no evidence of|absence of)\b/i.test(gap)) {
      const subject = gap
        .replace(/^complete absence of\s*/i, '')
        .replace(/^no evidence of\s*/i, '')
        .replace(/^absence of\s*/i, '');
      moved.push(`Not demonstrated by the supplied material: ${subject}`);
    } else if (gap) {
      retained.push(gap);
    }
  }
  summary.confirmed_gaps = retained;
  summary.silent_or_missing_evidence = Array.from(new Set([
    ...(summary.silent_or_missing_evidence || []),
    ...moved,
  ]));
  return data;
};

export const sanitizeBlockedStrategy = (
  strategyData: any,
  blockingReasons: string[],
  context: BlockedStrategyContext = {}
): any => {
  const data = clone(strategyData || {});
  const strategy = data.phase_3_strategy && typeof data.phase_3_strategy === 'object'
    ? data.phase_3_strategy
    : {
      executive_summary: 'Strategy unavailable because required validation did not complete.',
      executive_summaries: {
        ciso_leadership: 'Strategy unavailable because required validation did not complete.',
        platform_owner: 'Strategy unavailable because required validation did not complete.',
        security_owners: 'Strategy unavailable because required validation did not complete.',
        application_delivery: 'Strategy unavailable because required validation did not complete.',
      },
      active_persona: 'ciso_leadership',
      visual_scorecard: { headline: 'Validation required', maturity_score: 'N/A', burden_score: 'N/A' }
    };
  data.phase_3_strategy = strategy;

  strategy.remediation_roadmap = [];
  strategy.effective_bracket = 'LOW';
  const mayReviewFindings =
    (context.evidenceDensity || 0) >= 30
    && context.evidenceCheckCompleted === true
    && !unsafeDiagnosticBlock(blockingReasons);
  const safeToActOn = mayReviewFindings
    ? [
      'Review confirmed, source-backed findings with accountable owners as diagnostic input; do not treat them as implementation authorization.',
      'Collect and validate the evidence listed under Evidence Needed Before Action.',
      'Rerun the assessment after the blocking conditions and evidence questions are resolved.',
    ]
    : [
      'Resolve the listed validation, integrity, security, or evidence-verification blockers before relying on the assessment findings.',
      'Rerun the assessment after the blocking conditions are resolved.',
    ];
  strategy.planning_decision = {
    decision: 'NO_GO',
    rationale: 'Required validation did not complete or the quality gate blocked actionability. Preserve the diagnostic findings, but do not execute recommendations until the blocking reasons are resolved.',
    safe_to_act_on: safeToActOn,
    evidence_needed_before_action: blockingReasons.length > 0 || (context.scoreEvidenceGaps?.length || 0) > 0
      ? [...blockingReasons, ...(context.scoreEvidenceGaps || []).slice(0, 8)]
      : ['Resolve the quality-gate blockers and re-run required verification.']
  };
  return data;
};
