import type { QualityGateDecision } from '../types';

export const insufficientEvidenceLabel = 'Insufficient evidence';
export const sourceObservationLabel = 'Source observations outside Landing Zone scope';
export const confirmedStrengthsLabel = 'Confirmed strengths';

export const isInsufficientEvidenceReport = (
  maturityClassification?: string,
  evidenceDensity?: number,
  _qualityGateDecision?: QualityGateDecision
): boolean => {
  if (typeof evidenceDensity === 'number' && evidenceDensity < 30) return true;
  return (maturityClassification || '').toLowerCase().includes('insufficient');
};

export const strengthsSectionTitle = (isInsufficientEvidence: boolean): string =>
  isInsufficientEvidence ? sourceObservationLabel : confirmedStrengthsLabel;

export const displaySourceCoverageWarning = (warning: string): string => {
  const match = warning.match(
    /^Source packet ([A-Za-z0-9]+) has incomplete deterministic routing coverage \((\d+)\/(\d+) relevant chunks\); no broad-source fallback was used\.$/
  );
  if (!match) return warning;
  const [, domain, included, candidates] = match;
  return `Source packet ${domain} included ${included}/${candidates} routed candidate chunks, but the available material did not provide sufficient domain evidence. No broad-source fallback was used.`;
};

export const displayPlanningDecisionRationale = (
  rationale: string,
  qualityGateDecision?: QualityGateDecision,
  evidenceCheckFailed?: boolean
): string => {
  if (
    qualityGateDecision === 'BLOCK'
    && evidenceCheckFailed === false
    && rationale === 'Required validation did not complete or the quality gate blocked actionability. Preserve the diagnostic findings, but do not execute recommendations until the blocking reasons are resolved.'
  ) {
    return 'Validation completed, but the Quality Gate blocked actionability. Preserve the diagnostic findings, but do not execute recommendations until the blocking reasons are resolved.';
  }
  return rationale;
};

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const stripMarkdownLinks = (text: string): string =>
  text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');

export const renderInlineMarkdownHtml = (text: string): string => {
  const escaped = escapeHtml(stripMarkdownLinks(text));
  return escaped
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
};

export interface SplitActionProvenance {
  prose: string;
  evidenceBasis: string[];
  tacticIds: string[];
}

const TRAILING_PROVENANCE_TOKEN_RX = /\[((?:AP-)?[A-H][1-5](?:\s*[-–—]\s*(?:AP-)?[A-H]?[1-5])?|TAC-[A-Z0-9-]+)\]/gi;
const TRAILING_PROVENANCE_CLUSTER_RX = /(?:\s*(?:\[(?:(?:AP-)?[A-H][1-5](?:\s*[-–—]\s*(?:AP-)?[A-H]?[1-5])?|TAC-[A-Z0-9-]+)\][,;\s]*))+[.!?]?\s*$/i;

// Separates trailing [A-H][1-5] criterion tags (including ranges such as
// [E1-E5], [H1-H5], [AP-G3]) and [TAC-*] tactic IDs from the end of a roadmap
// How action so prose stays readable while provenance renders cleanly in the
// muted Evidence basis footer.
export const splitActionProvenance = (action: string): SplitActionProvenance => {
  const raw = String(action || '').trim();
  if (!raw) return { prose: '', evidenceBasis: [], tacticIds: [] };
  const clusterMatch = raw.match(TRAILING_PROVENANCE_CLUSTER_RX);
  if (!clusterMatch || clusterMatch.index === undefined) {
    return { prose: raw, evidenceBasis: [], tacticIds: [] };
  }
  const cluster = clusterMatch[0];
  const evidenceBasis: string[] = [];
  const tacticIds: string[] = [];
  for (const match of cluster.matchAll(TRAILING_PROVENANCE_TOKEN_RX)) {
    const token = match[1].trim().toUpperCase();
    if (!token) continue;
    if (token.startsWith('TAC-')) {
      if (!tacticIds.includes(token)) tacticIds.push(token);
    } else if (!evidenceBasis.includes(token)) {
      evidenceBasis.push(token);
    }
  }
  const stripped = raw.slice(0, clusterMatch.index).trim().replace(/[,;:\s]+$/, '');
  const prose = stripped || raw;
  return { prose, evidenceBasis, tacticIds };
};

export const renderMarkdownSummaryHtml = (content: string): string => {
  if (!content.trim()) return '';
  return content
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map(block => block.trim())
    .filter(Boolean)
    .map(block => {
      const lines = block.split('\n').map(line => line.trim()).filter(Boolean);
      const body = lines.map(renderInlineMarkdownHtml).join('<br>');
      return `<p class="summary-paragraph">${body}</p>`;
    })
    .join('');
};
