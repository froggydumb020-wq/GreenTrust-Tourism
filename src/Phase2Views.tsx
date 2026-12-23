import { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle, Award, BadgeCheck, ClipboardCheck, ExternalLink,
  ChevronDown, Leaf, Loader2, QrCode, RefreshCw, ShieldCheck,
} from 'lucide-react';
import {
  CLAIM_STATUS_LABELS,
  analyseHotel,
  fetchAuditorHotels,
  fetchAuditorQueue,
  fetchAuditorWorkspace,
  fetchClaims,
  fetchHotelEvidenceRequests,
  fetchNotifications,
  fetchPublicProfile,
  fetchScore,
  getMockPhase2,
  getMockPublicProfile,
  issueCredential,
  markAllNotificationsRead,
  markNotificationRead,
  reviewClaim,
  revokeCredential,
  uploadEvidenceForRequest,
  type AuditorDecision,
  type AuditorDecisionPayload,
  type AuditorHotelRow,
  type AuditorReviewState,
  type AuditorWorkspace,
  type Claim,
  type Credential,
  type AppNotification,
  type CrossDocumentCheck,
  type EvidenceRequest,
  type EvidenceRequestCategory,
  type EvidenceRequestPriority,
  type Hotel,
  type PublicProfile,
  type Score,
  type ScoreFlag,
  isAuditorAccount,
} from '@/api';

type Phase2State = {
  claims: Claim[];
  score: Score;
  flags: ScoreFlag[];
  crossDocumentChecks: CrossDocumentCheck[];
  credential: Credential | null;
  queue: Claim[];
  auditorHotels: AuditorHotelRow[];
  evidenceRequests: EvidenceRequest[];
  notifications: AppNotification[];
  unreadNotifications: number;
};

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function statusClass(status: string): string {
  return status.toLowerCase().replace(/_/g, '-');
}

export function ClaimStatusPill({ status }: { status: Claim['status'] }) {
  return <span className={`claim-pill ${statusClass(status)}`}><i />{CLAIM_STATUS_LABELS[status]}</span>;
}

const PERCENT_TARGETS: Record<string, number> = {
  renewable_energy: 80, energy_efficiency: 30, water_recycling: 60,
  rainwater_harvesting: 50, water_efficiency: 30, waste_segregation: 90,
  recycling_composting: 75, plastic_reduction: 90, food_waste: 50,
  local_sourcing: 75, certified_products: 75, local_employment: 75,
  staff_welfare: 90, community_culture: 50, management_training: 90,
  guest_engagement: 50,
};

function achievementPreview(indicatorId: string, value?: number | null, unit?: string | null): number {
  const numeric = Number(value ?? 0);
  if (unit === 'percent') {
    const target = PERCENT_TARGETS[indicatorId];
    const capped = Math.max(0, Math.min(100, numeric));
    return Math.round((target ? 0.30 + 0.70 * Math.min(capped / target, 1) : 0.45 + 0.55 * capped / 100) * 100) / 100;
  }
  return ['energy_consumption', 'water_consumption'].includes(indicatorId) ? 1 : 0.9;
}

export function usePhase2(account: Hotel, backendOnline: boolean, targetHotelId?: string) {
  const mock = useMemo(() => getMockPhase2(), []);
  const [state, setState] = useState<Phase2State>({
    claims: mock.claims,
    score: mock.score,
    flags: mock.score.flags || [],
    crossDocumentChecks: mock.score.cross_document_checks || [],
    credential: mock.credential,
    queue: mock.claims,
    auditorHotels: [],
    evidenceRequests: [],
    notifications: [],
    unreadNotifications: 0,
  });
  const auditor = isAuditorAccount(account);
  const hotelId = targetHotelId || account._id;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!backendOnline) return;
    try {
      const [claims, scoreData] = await Promise.all([fetchClaims(hotelId), fetchScore(hotelId)]);
      let queue: Claim[] = [];
      let auditorHotels: AuditorHotelRow[] = [];
      let evidenceRequests: EvidenceRequest[] = [];
      let notifications: AppNotification[] = [];
      let unreadNotifications = 0;
      if (auditor) {
        try { queue = await fetchAuditorQueue('all'); } catch { queue = []; }
        try { auditorHotels = await fetchAuditorHotels(); } catch { auditorHotels = []; }
      } else {
        try { evidenceRequests = await fetchHotelEvidenceRequests(); } catch { evidenceRequests = []; }
      }
      try {
        const noticeData = await fetchNotifications();
        notifications = noticeData.notifications;
        unreadNotifications = noticeData.unread_count;
      } catch { /* notifications are additive */ }
      setState((cur) => ({
        claims,
        score: scoreData.score || cur.score,
        flags: scoreData.score?.flags || [],
        crossDocumentChecks: scoreData.score?.cross_document_checks || [],
        credential: scoreData.credential,
        queue,
        auditorHotels,
        evidenceRequests,
        notifications,
        unreadNotifications,
      }));
    } catch {
      // Keep demo data visible; actions below surface real errors.
    }
  }, [auditor, backendOnline, hotelId]);

  useEffect(() => { void refresh(); }, [refresh]);

  const analyse = useCallback(async () => {
    setError(null); setMessage(null);
    if (!backendOnline) {
      setMessage('Demo mode: showing sample Phase 2 analysis. Start the backend and upload documents for live analysis.');
      return;
    }
    setBusy(true);
    try {
      const result = await analyseHotel(hotelId);
      setState((cur) => ({ ...cur, claims: result.claims, score: result.score, flags: result.flags, crossDocumentChecks: result.cross_document_checks || result.score.cross_document_checks || [] }));
      setMessage('Analysis complete. Claims, flags and scores were recalculated from processed documents.');
      await refresh();
    } catch (err) {
      setError(errorMessage(err, 'Analysis failed'));
    } finally { setBusy(false); }
  }, [backendOnline, hotelId, refresh]);

  const review = useCallback(async (claim: Claim, payload: AuditorDecisionPayload) => {
    setError(null); setMessage(null);
    const decision = payload.decision;
    if (!backendOnline) {
      setState((cur) => {
        const update = (item: Claim): Claim => {
          if (item.claim_id !== claim.claim_id) return item;
          const corrected = decision === 'approve_corrected';
          const multiplier = ['approve', 'approve_corrected'].includes(decision)
            ? 1
            : decision === 'reject' ? 0
              : decision === 'downgrade' ? (payload.downgrade_multiplier ?? 0.4)
                : item.evidence_multiplier;
          const achievement = corrected
            ? achievementPreview(item.indicator_id, payload.corrected_value ?? item.measurable_value ?? 0, payload.corrected_unit || item.measurable_unit)
            : (item.achievement ?? 0.7);
          return {
            ...item,
            status: ['approve', 'approve_corrected'].includes(decision) ? 'VERIFIED' : decision === 'reject' ? 'CONTRADICTED' : decision === 'downgrade' ? 'SELF_DECLARED' : item.status,
            measurable_value: corrected ? payload.corrected_value : item.measurable_value,
            measurable_unit: corrected ? payload.corrected_unit : item.measurable_unit,
            achievement,
            evidence_multiplier: multiplier,
            verified_points: Math.round(item.max_points * achievement * multiplier * 100) / 100,
            auditor_reviewed: decision !== 'request_more_evidence',
            auditor_decision: decision,
            auditor_review_state: decision === 'request_more_evidence' ? 'needs_evidence' : 'decided',
            evidence_request_message: decision === 'request_more_evidence' ? `${payload.requested_document || 'Requested document'} — ${payload.hotel_message || ''}` : null,
            flags: decision === 'request_more_evidence' ? [...new Set([...(item.flags || []), 'NEEDS_EVIDENCE'])] : item.flags,
          };
        };
        return { ...cur, claims: cur.claims.map(update), queue: cur.queue.map(update) };
      });
      setMessage(`Demo auditor decision saved: ${decision.replace(/_/g, ' ')} “${claim.label}”.`);
      return null;
    }
    setBusy(true);
    try {
      const result = await reviewClaim(claim.claim_id, payload);
      setState((cur) => ({
        ...cur,
        score: result.score,
        flags: result.flags,
        crossDocumentChecks: result.cross_document_checks || result.score.cross_document_checks || cur.crossDocumentChecks,
        claims: cur.claims.map((item) => item.claim_key === result.claim.claim_key ? result.claim : item),
        queue: cur.queue.map((item) => item.claim_id === claim.claim_id ? { ...result.claim, hotel: item.hotel } : item),
      }));
      setMessage(`Auditor decision saved: ${decision.replace(/_/g, ' ')}. Reason, checklist and score impact recorded.`);
      await refresh();
      return result;
    } catch (err) {
      setError(errorMessage(err, 'Review failed. Auditor access may be required.'));
      return null;
    } finally { setBusy(false); }
  }, [backendOnline, refresh]);

  const issue = useCallback(async () => {
    setError(null); setMessage(null);
    if (!backendOnline) {
      setMessage('Demo credential is already shown below. Its QR opens the sample guest page.');
      return;
    }
    setBusy(true);
    try {
      const result = await issueCredential(hotelId);
      setState((cur) => ({ ...cur, credential: result.credential }));
      setMessage(result.provisional ? `Credential issued as provisional while evidence requests remain open. ${result.credential_hold_warning || ''} Guest page: ${result.verify_url}` : `Credential issued. Guest page: ${result.verify_url}`);
    } catch (err) {
      setError(errorMessage(err, 'Credential issuance failed. Auditor access and Bronze gates are required.'));
    } finally { setBusy(false); }
  }, [backendOnline, hotelId]);

  const revoke = useCallback(async () => {
    if (!state.credential) return;
    setError(null); setMessage(null);
    if (!backendOnline) {
      setState((cur) => ({ ...cur, credential: cur.credential ? { ...cur.credential, status: 'revoked' } : null }));
      setMessage('Demo credential marked revoked. The QR page would now show revoked status.');
      return;
    }
    setBusy(true);
    try {
      const result = await revokeCredential(state.credential.credential_id);
      setState((cur) => ({ ...cur, credential: result.credential }));
      setMessage('Credential revoked.');
    } catch (err) {
      setError(errorMessage(err, 'Revoke failed. Auditor access may be required.'));
    } finally { setBusy(false); }
  }, [backendOnline, state.credential]);

  const submitEvidence = useCallback(async (request: EvidenceRequest, file: File, note: string) => {
    setError(null); setMessage(null);
    if (!backendOnline) {
      setMessage('Demo mode: linked evidence upload needs the live backend and processor.');
      return null;
    }
    setBusy(true);
    try {
      const result = await uploadEvidenceForRequest(request.request_id, file, note);
      setMessage(result.message);
      await refresh();
      return result;
    } catch (err) {
      setError(errorMessage(err, 'Linked evidence upload failed'));
      return null;
    } finally { setBusy(false); }
  }, [backendOnline, refresh]);

  const readNotification = useCallback(async (notificationId: string) => {
    if (!backendOnline) return;
    try { await markNotificationRead(notificationId); await refresh(); } catch { /* keep list */ }
  }, [backendOnline, refresh]);

  const readAllNotifications = useCallback(async () => {
    if (!backendOnline) return;
    try { await markAllNotificationsRead(); await refresh(); } catch { /* keep list */ }
  }, [backendOnline, refresh]);

  return {
    ...state, auditor, targetHotelId: hotelId, busy, message, error,
    analyse, review, issue, revoke, refresh, submitEvidence,
    readNotification, readAllNotifications,
  };
}

function Phase2Header({ eyebrow, title, sub, action }: { eyebrow: string; title: string; sub: string; action?: React.ReactNode }) {
  return (
    <section className="welcome-row compact">
      <div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p className="subheading">{sub}</p></div>
      {action}
    </section>
  );
}

function Notices({ message, error }: { message: string | null; error: string | null }) {
  return <>
    {message && <div className="phase2-notice success"><BadgeCheck size={16} /> {message}</div>}
    {error && <div className="phase2-notice error"><AlertTriangle size={16} /> {error}</div>}
  </>;
}


function percent(value?: number | null): string {
  return value === null || value === undefined ? '—' : `${Math.round(value * 100)}%`;
}

function routingLabel(claim: Claim): string {
  switch (claim.ai_routing) {
    case 'auto_accept_candidate': return 'AI auto-accept candidate';
    case 'auditor_review': return 'Routed to auditor';
    case 'insufficient_evidence': return 'Insufficient evidence';
    case 'legacy_keyword_fallback': return 'Legacy keyword fallback';
    default: return 'AI routing not recorded';
  }
}

function AiSignals({ claim }: { claim: Claim }) {
  const signals = claim.ai_signals;
  if (!signals && claim.ai_confidence === undefined) return null;
  const entailment = signals?.entailment;
  const entailmentScore = entailment?.label && entailment.scores
    ? entailment.scores[entailment.label]
    : undefined;
  return (
    <div className="ai-signals" aria-label={`AI signals for ${claim.label}`}>
      <div><span>AI confidence</span><strong>{percent(claim.ai_confidence)}</strong></div>
      <div><span>Semantic match</span><strong>{percent(signals?.semantic_similarity)}</strong></div>
      <div><span>ML classifier</span><strong>{percent(signals?.classifier_probability)}</strong></div>
      <div><span>Entailment</span><strong>{entailment ? `${entailment.label} ${percent(entailmentScore)}` : '—'}</strong></div>
      <div><span>Contradiction</span><strong>{percent(entailment?.scores?.contradiction)}</strong></div>
      <div><span>Neutral</span><strong>{percent(entailment?.scores?.neutral)}</strong></div>
      <div><span>Extraction confidence</span><strong>{percent(signals?.extraction_confidence ?? claim.evidence_extraction_confidence)}</strong></div>
      <div><span>Source quality</span><strong>{percent(signals?.source_quality)}</strong></div>
      <div><span>Routing</span><strong>{routingLabel(claim)}</strong></div>
      {(claim.ai_routing_reason || signals?.routing_reason) && (
        <p>Routing reason: {claim.ai_routing_reason || signals?.routing_reason}</p>
      )}
      {signals?.safety_gates && (
        <p>Safety gates: {signals.safety_gates.passed ? 'passed' : `not passed${signals.safety_gates.failures?.length ? ` — ${signals.safety_gates.failures.join('; ')}` : ''}`}</p>
      )}
      {signals?.backend_safety_check && (
        <p>Backend safety re-check: {signals.backend_safety_check.passed ? 'passed' : `downgraded${signals.backend_safety_check.failures?.length ? ` — ${signals.backend_safety_check.failures.join('; ')}` : ''}`}</p>
      )}
      {claim.measurable_value !== null && claim.measurable_value !== undefined && (
        <div><span>Measured value</span><strong>{claim.measurable_value}{claim.measurable_unit === 'percent' ? '%' : ` ${claim.measurable_unit || ''}`}</strong></div>
      )}
      {claim.achievement !== undefined && (
        <div><span>Achievement</span><strong>{percent(claim.achievement)}</strong></div>
      )}
      <div><span>Model</span><strong>{signals?.embedding_backend || '—'} · {signals?.classifier_version || '—'}</strong></div>
      {claim.evidence_reference && <p>Evidence reference: {claim.evidence_reference}</p>}
      {(claim.flags || []).length > 0 && (
        <p>Why flagged: {(claim.flags || []).map((flag) => flag.replace(/_/g, ' ').toLowerCase()).join(', ')}.</p>
      )}
    </div>
  );
}


function checkValueLabel(value: CrossDocumentCheck['values'][number]): string {
  const amount = value.unit === 'percent' ? `${value.value}%` : `${value.value.toLocaleString()} ${value.unit}`;
  return `${value.label ? `${value.label}: ` : ''}${amount}${value.period ? ` · ${value.period}` : ''}`;
}

export function CrossDocumentChecks({ checks, compact = false }: { checks?: CrossDocumentCheck[]; compact?: boolean }) {
  if (!checks?.length) return null;
  return (
    <div className={`cross-document-list ${compact ? 'compact' : ''}`} aria-label="Cross-document mismatch checks">
      {checks.map((check) => (
        <article className={`cross-document-card ${check.severity}`} key={check.id}>
          <div className="cross-document-heading">
            <AlertTriangle size={17} aria-hidden="true" />
            <div>
              <strong>{check.type}</strong>
              <span>{check.code.replace(/_/g, ' ')} · {check.severity} severity{check.indicator_label ? ` · ${check.indicator_label}` : ''}</span>
            </div>
            <b>{check.penalty_points > 0 ? `-${check.penalty_points} trust` : 'No extra trust penalty'}</b>
          </div>
          <p>{check.explanation}</p>
          {check.files.length > 0 && (
            <div className="cross-document-files">
              <span>Documents compared</span>
              {check.files.map((file) => <strong key={file}>{file}</strong>)}
            </div>
          )}
          {check.values.length > 0 && (
            <ul className="cross-document-values">
              {check.values.map((value, index) => (
                <li key={`${value.file_name || 'value'}-${index}`}>
                  <strong>{checkValueLabel(value)}</strong>
                  {value.file_name && <span>{value.file_name}</span>}
                </li>
              ))}
            </ul>
          )}
          {check.snippets.length > 0 && (
            <div className="cross-document-snippets">
              {check.snippets.map((snippet, index) => (
                <blockquote key={`${snippet.file_name || 'snippet'}-${index}`}>
                  “{snippet.snippet}”
                  {snippet.file_name && <cite>{snippet.file_name}</cite>}
                </blockquote>
              ))}
            </div>
          )}
          <p className="cross-document-action"><strong>Auditor action:</strong> {check.auditor_action}</p>
          {check.scoring_policy && <p className="cross-document-policy"><strong>Scoring policy:</strong> {check.scoring_policy}</p>}
        </article>
      ))}
    </div>
  );
}

function formatPoints(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0$/, '');
}

function sourceLabel(claim: Claim): string {
  switch (claim.source_type) {
    case 'independent': return 'Independent evidence';
    case 'auditor': return 'Auditor-approved evidence';
    case 'third_party': return 'Third-party bill / invoice / vendor record';
    case 'hotel_record': return 'Hotel record';
    case 'self_declared': return 'Self-declared by hotel';
    default: return (claim.source_type || 'Evidence source not recorded').replace(/_/g, ' ');
  }
}

function measuredLabel(claim: Claim): string | null {
  if (claim.measurable_value === null || claim.measurable_value === undefined) return null;
  return claim.measurable_unit === 'percent'
    ? `${claim.measurable_value}%`
    : `${claim.measurable_value.toLocaleString()} ${claim.measurable_unit || ''}`.trim();
}

function whyPointsLost(claim: Claim): string {
  const achievement = claim.achievement ?? 0;
  if (claim.status === 'CONTRADICTED' || claim.evidence_multiplier === 0) {
    return 'No points: the evidence contradicts the claim or the auditor rejected it.';
  }
  if (claim.status === 'EXPIRED') {
    return 'Points are heavily reduced because the evidence is expired.';
  }
  if (claim.cross_document_mismatch && !claim.auditor_reviewed) {
    return 'Points are capped because documents do not fully agree. The conservative value is used until the auditor resolves the mismatch.';
  }
  const reasons: string[] = [];
  if (achievement < 1) {
    reasons.push(measuredLabel(claim)
      ? `achievement is ${percent(achievement)} because the measured result has not reached the full target`
      : `achievement is ${percent(achievement)} because this is presence-only evidence without a measurable result`);
  }
  if (claim.evidence_multiplier < 1) {
    reasons.push(`evidence multiplier is ×${claim.evidence_multiplier} because the proof is ${sourceLabel(claim).toLowerCase()}, not independent/auditor-approved proof`);
  }
  if (!reasons.length) return 'Full points: target achievement and strongest evidence are both present.';
  return `Points lost because ${reasons.join(' and ')}.`;
}

function improvementSuggestion(claim: Claim): string {
  if (claim.cross_document_mismatch && !claim.auditor_reviewed) return 'Ask the auditor to resolve which document is correct, or upload corrected evidence for the same period.';
  if (claim.status === 'CONTRADICTED') return 'Correct the practice, upload fresh supporting evidence, and ask for auditor re-review.';
  if (claim.status === 'EXPIRED') return 'Renew the document/certificate and upload the current version.';
  if (claim.status === 'SELF_DECLARED' || claim.ai_routing === 'auditor_review') {
    return 'Ask the auditor to approve this claim, or upload stronger third-party/independent proof.';
  }
  if ((claim.achievement ?? 0) < 1 && measuredLabel(claim)) {
    return 'Improve the measured result towards the target and upload updated evidence.';
  }
  if ((claim.achievement ?? 0) < 1) {
    return 'Add a measurable value, such as a percentage, quantity, date or completion rate.';
  }
  if (claim.evidence_multiplier < 1) {
    return 'Get independent verification or auditor approval to raise the evidence multiplier to ×1.';
  }
  return 'Maintain this practice and keep evidence current.';
}

function ClaimScoreExplanation({ claim }: { claim: Claim }) {
  const achievement = claim.achievement;
  const lost = Math.max(0, Math.round((claim.max_points - claim.verified_points) * 100) / 100);
  const measured = measuredLabel(claim);
  return (
    <article className="score-claim-explanation">
      <div className="score-claim-heading">
        <div>
          <h3>{claim.label}</h3>
          <p>{claim.evidence_snippet || claim.claim_text || 'Evidence snippet not available.'}</p>
          <small>{claim.evidence_file_name || 'Evidence file not recorded'}{claim.evidence_reference ? ` · ${claim.evidence_reference}` : ''}</small>
        </div>
        <div className="score-claim-side">
          <ClaimStatusPill status={claim.status} />
          <strong>{formatPoints(claim.verified_points)}/{formatPoints(claim.max_points)} pts</strong>
          <span>{lost > 0 ? `${formatPoints(lost)} pts lost` : 'No points lost'}</span>
        </div>
      </div>

      <div className="score-formula" aria-label={`Calculation for ${claim.label}`}>
        <span>Maximum <strong>{formatPoints(claim.max_points)}</strong></span>
        <b>×</b>
        <span>Achievement <strong>{achievement === undefined ? 'not recorded' : percent(achievement)}</strong></span>
        <b>×</b>
        <span>Evidence <strong>×{claim.evidence_multiplier}</strong></span>
        <b>=</b>
        <span>Earned <strong>{formatPoints(claim.verified_points)} pts</strong></span>
      </div>

      <dl className="score-claim-facts">
        <div><dt>Status</dt><dd>{claim.status_label || CLAIM_STATUS_LABELS[claim.status]}</dd></div>
        <div><dt>Evidence source</dt><dd>{sourceLabel(claim)}</dd></div>
        {measured && <div><dt>Measured value</dt><dd>{measured}</dd></div>}
        <div><dt>Why points were lost</dt><dd>{whyPointsLost(claim)}</dd></div>
        <div><dt>How to improve</dt><dd>{improvementSuggestion(claim)}</dd></div>
      </dl>
    </article>
  );
}

export function ScoreView({ phase2 }: { phase2: ReturnType<typeof usePhase2> }) {
  const { score, flags, crossDocumentChecks, busy, analyse } = phase2;
  const otherFlags = flags.filter((flag) => !flag.cross_document);
  const [openCategory, setOpenCategory] = useState<string | null>(score.category_breakdown[0]?.category || null);
  const categoryClaimTotal = (category: string) => Math.round(
    phase2.claims.filter((claim) => claim.category === category)
      .reduce((sum, claim) => sum + claim.verified_points, 0) * 100,
  ) / 100;

  return <>
    <Phase2Header
      eyebrow="PHASE 2 · VERIFICATION"
      title="Sustainability score"
      sub="Two scores, not one: how sustainable the hotel appears, and how trustworthy the proof is."
      action={<button className="primary-button" onClick={analyse} disabled={busy}>{busy ? <Loader2 className="spin" size={17} /> : <RefreshCw size={17} />} Analyse documents</button>}
    />
    <Notices message={phase2.message} error={phase2.error} />
    <section className="score-grid">
      <div className="score-card hero">
        <span>Green Trust Index</span><strong>{score.green_trust_index}</strong>
        <small>{score.credential_level} level · {score.scoring_version}</small>
      </div>
      <div className="score-card"><Leaf size={20} /><span>Sustainability performance</span><strong>{score.performance_score}/100</strong><small>Sum of earned category points</small></div>
      <div className="score-card"><ShieldCheck size={20} /><span>Evidence trust</span><strong>{score.trust_score}/100</strong><small>Completeness, source, recency, consistency, auditor</small></div>
      <div className="score-card"><ClipboardCheck size={20} /><span>Evidence coverage</span><strong>{score.coverage_percent}%</strong><small>How much of the checklist was assessed</small></div>
    </section>

    <section className="score-explainer" aria-label="How to read the score">
      <h2>How to read this score</h2>
      <p><strong>Assessed / found = coverage.</strong> It means evidence was found for that indicator. It does not mean full marks.</p>
      <p><strong>Earned points = maximum points × achievement × evidence strength.</strong> A hotel loses points when the result is below target or the proof is weak.</p>
      <p><strong>Performance is the sum of earned category points.</strong> Tap any category below to see every indicator calculation.</p>
    </section>

    <section className="section-heading"><div><p className="eyebrow">CATEGORY BREAKDOWN</p><h2>Where points came from</h2></div></section>
    <div className="category-list">
      {score.category_breakdown.map((item) => {
        const claims = phase2.claims.filter((claim) => claim.category === item.category);
        const expanded = openCategory === item.category;
        const detailTotal = categoryClaimTotal(item.category);
        const panelId = `score-category-${item.category}`;
        return (
          <section className={`category-panel ${expanded ? 'expanded' : ''}`} key={item.category}>
            <button
              type="button"
              className="category-row category-toggle"
              aria-expanded={expanded}
              aria-controls={panelId}
              onClick={() => setOpenCategory(expanded ? null : item.category)}
            >
              <span className="category-title">
                <strong>{item.label}</strong>
                <span>{item.claims_found}/{item.indicators_total} indicators found · assessed {item.assessed_weight}/{item.weight} · tap to {expanded ? 'hide' : 'see'} calculation</span>
              </span>
              <span className="progress-track" aria-hidden="true"><i style={{ width: `${Math.min(100, item.weight ? item.verified_points / item.weight * 100 : 0)}%` }} /></span>
              <b>{formatPoints(item.verified_points)}/{item.weight}</b>
              <ChevronDown className="category-chevron" size={18} aria-hidden="true" />
            </button>
            {expanded && (
              <div className="category-details" id={panelId}>
                <p className="category-total-check">
                  Category earned points: <strong>{formatPoints(item.verified_points)}/{item.weight}</strong>
                  {claims.length > 0 && <> · Indicator detail total: <strong>{formatPoints(detailTotal)} pts</strong></>}
                </p>
                {claims.length ? claims.map((claim) => (
                  <ClaimScoreExplanation claim={claim} key={claim.claim_id} />
                )) : (
                  <div className="empty-state">
                    No indicator claim detail is available for this category yet. Run analysis again after uploading processed documents.
                  </div>
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>

    <section className="section-heading"><div><p className="eyebrow">CROSS-DOCUMENT CONSISTENCY</p><h2>Do the documents agree?</h2></div></section>
    {crossDocumentChecks.length ? (
      <>
        <p className="cross-document-intro">GreenTrust compared the same claims across different documents. Mismatches are routed to the auditor and cannot silently use the highest value.</p>
        <CrossDocumentChecks checks={crossDocumentChecks} />
      </>
    ) : <div className="empty-state">No cross-document mismatches found in the latest analysis.</div>}

    <section className="section-heading"><div><p className="eyebrow">ANTI-GREENWASHING</p><h2>Other flags to fix</h2></div></section>
    {otherFlags.length ? <div className="flag-list">{otherFlags.map((flag, index) => (
      <div className={`flag-item ${flag.severity}`} key={`${flag.code}-${index}`}>
        <AlertTriangle size={17} /><div><strong>{flag.code.replace(/_/g, ' ')}</strong><p>{flag.message}</p></div>
      </div>
    ))}</div> : <div className="empty-state">No other anti-greenwashing flags in the latest analysis.</div>}
  </>;
}


function requestStatusLabel(request: EvidenceRequest): string {
  if (request.overdue && ['open', 'expired'].includes(request.status)) return 'Overdue';
  return request.status.replace(/_/g, ' ');
}

function requestDueLabel(request: EvidenceRequest): string {
  const due = new Date(request.due_at).toLocaleDateString();
  if (['fulfilled', 'rejected', 'cancelled'].includes(request.status)) return `Closed · deadline was ${due}`;
  if (request.overdue) return `Overdue · deadline ${due}`;
  if (request.days_remaining !== null && request.days_remaining !== undefined) {
    return `Due ${due} · ${Math.max(request.days_remaining, 0)} day${request.days_remaining === 1 ? '' : 's'} left`;
  }
  return `Due ${due}`;
}

export function NotificationsPanel({ phase2 }: { phase2: ReturnType<typeof usePhase2> }) {
  if (!phase2.notifications.length) return null;
  return (
    <section className="notification-panel" aria-label="Notifications">
      <div className="notification-heading">
        <strong>Notifications {phase2.unreadNotifications ? `(${phase2.unreadNotifications} unread)` : ''}</strong>
        {phase2.unreadNotifications > 0 && (
          <button type="button" onClick={() => void phase2.readAllNotifications()}>Mark all read</button>
        )}
      </div>
      <div className="notification-list">
        {phase2.notifications.slice(0, 6).map((item) => (
          <button
            type="button"
            key={item.notification_id}
            className={item.read_at ? 'read' : 'unread'}
            onClick={() => void phase2.readNotification(item.notification_id)}
          >
            <strong>{item.title}</strong>
            <span>{item.message}</span>
            <small>{item.created_at ? new Date(item.created_at).toLocaleString() : ''}{item.read_at ? ' · read' : ' · unread'}</small>
          </button>
        ))}
      </div>
    </section>
  );
}

export function EvidenceRequestsView({ phase2, backendOnline }: {
  phase2: ReturnType<typeof usePhase2>;
  backendOnline: boolean;
}) {
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Record<string, File | null>>({});
  const active = phase2.evidenceRequests.filter((request) => ['open', 'submitted', 'under_review', 'expired'].includes(request.status));
  const closed = phase2.evidenceRequests.filter((request) => !['open', 'submitted', 'under_review', 'expired'].includes(request.status));

  const renderRequest = (request: EvidenceRequest) => {
    const canUpload = ['open', 'expired', 'submitted', 'under_review'].includes(request.status);
    return (
      <article className={`evidence-request-card ${request.overdue ? 'overdue' : ''}`} key={request.request_id}>
        <div className="claim-main">
          <div>
            <span className="claim-category">{request.category_label || request.category.replace(/_/g, ' ')} · Request v{request.version}</span>
            <h3>{request.claim_label || request.indicator_id}</h3>
            <p><strong>Exact document requested:</strong> {request.requested_document}</p>
            <p>{request.hotel_message}</p>
          </div>
          <div className="claim-side">
            <span className={`request-pill ${request.status}`}>{requestStatusLabel(request)}</span>
            <strong>{requestDueLabel(request)}</strong>
            <small>{request.priority} priority{request.credential_hold ? ' · credential hold' : ''}</small>
          </div>
        </div>
        {(request.submissions || []).length > 0 && (
          <div className="evidence-version-list">
            <strong>Submitted evidence versions</strong>
            {request.submissions!.map((submission) => (
              <p key={submission.submission_id}>
                v{submission.evidence_version}: {submission.file_name}
                {submission.late ? ' · late' : ''} · {new Date(submission.submitted_at).toLocaleString()}
                {submission.hotel_note ? ` · Hotel note: ${submission.hotel_note}` : ''}
              </p>
            ))}
          </div>
        )}
        {canUpload && (
          <div className="evidence-upload-form">
            <label>
              Upload linked evidence
              <input
                type="file"
                accept=".pdf,.docx,.png,.jpg,.jpeg"
                disabled={!backendOnline || phase2.busy}
                onChange={(event) => setFiles((cur) => ({ ...cur, [request.request_id]: event.target.files?.[0] || null }))}
              />
            </label>
            <label>
              Hotel note (optional)
              <textarea
                rows={2}
                value={notes[request.request_id] || ''}
                onChange={(event) => setNotes((cur) => ({ ...cur, [request.request_id]: event.target.value }))}
                placeholder="Example: December bill attached; meter number is on page 1."
              />
            </label>
            <button
              className="primary-button"
              disabled={!backendOnline || phase2.busy || !files[request.request_id]}
              onClick={() => {
                const file = files[request.request_id];
                if (file) void phase2.submitEvidence(request, file, notes[request.request_id] || '');
              }}
            >
              Upload, re-analyse and send to auditor
            </button>
            {!backendOnline && <small>Live backend and processor are required for linked upload.</small>}
          </div>
        )}
      </article>
    );
  };

  return <>
    <Phase2Header
      eyebrow="AUDITOR EVIDENCE INBOX"
      title="Evidence requests"
      sub="Upload the exact document requested for each claim. Old evidence is preserved, new evidence is versioned, AI re-analyses it, and the claim returns to the auditor."
    />
    <Notices message={phase2.message} error={phase2.error} />
    <NotificationsPanel phase2={phase2} />
    <section className="section-heading"><div><p className="eyebrow">ACTION NEEDED</p><h2>Open requests ({active.length})</h2></div></section>
    <div className="evidence-request-list">
      {active.length ? active.map(renderRequest) : <div className="empty-state">No open evidence requests. Auditor requests will appear here with exact document, deadline and upload.</div>}
    </div>
    {closed.length > 0 && <>
      <section className="section-heading"><div><p className="eyebrow">HISTORY</p><h2>Closed requests ({closed.length})</h2></div></section>
      <div className="evidence-request-list">{closed.map(renderRequest)}</div>
    </>}
  </>;
}

export function ClaimsView({ phase2 }: { phase2: ReturnType<typeof usePhase2> }) {
  return <>
    <Phase2Header eyebrow="PHASE 2 · CLAIM-LEVEL EVIDENCE" title="Claims" sub="Every sustainability claim is checked against its evidence document." />
    <Notices message={phase2.message} error={phase2.error} />
    <div className="claim-list">
      {phase2.claims.map((claim) => (
        <article className="claim-card" key={claim.claim_id}>
          <div className="claim-main">
            <div><span className="claim-category">{claim.category_label || claim.category}</span><h3>{claim.label}</h3>
              <p>{claim.evidence_snippet || claim.claim_text || 'No snippet available.'}</p>
              <small>{claim.evidence_file_name || 'No evidence file'} · source: {(claim.source_type || 'self_declared').replace(/_/g, ' ')} · multiplier ×{claim.evidence_multiplier}</small>
            </div>
            <div className="claim-side"><ClaimStatusPill status={claim.status} /><strong>{claim.verified_points}/{claim.max_points} pts</strong></div>
          </div>
          <AiSignals claim={claim} />
          {claim.auditor_review_state === 'needs_evidence' && (() => {
            const request = phase2.evidenceRequests.find((item) => item.request_id === claim.active_evidence_request_id)
              || phase2.evidenceRequests.find((item) => item.claim_id === claim.claim_id && ['open', 'expired'].includes(item.status));
            return (
              <div className="evidence-request" role="status">
                <strong>More evidence requested by auditor{request ? ` · ${requestDueLabel(request)}` : ''}</strong>
                {request && <p><strong>Exact document:</strong> {request.requested_document}</p>}
                <p>{request?.hotel_message || claim.evidence_request_message || 'Please upload stronger or more recent evidence for this claim.'}</p>
                <p>Open <strong>Evidence Requests</strong> to upload the linked document.</p>
              </div>
            );
          })()}
          <CrossDocumentChecks checks={claim.cross_document_checks} compact />
          {(claim.flags || []).length > 0 && <div className="claim-flags">{claim.flags!.map((flag) => <span key={flag}>{flag.replace(/_/g, ' ')}</span>)}</div>}
        </article>
      ))}
    </div>
  </>;
}

const AUDITOR_CHECKLIST_UI = [
  { key: 'correct_hotel', label: 'Evidence belongs to this hotel' },
  { key: 'issuer_independence', label: 'Issuer/source independence checked' },
  { key: 'valid_recent_date', label: 'Date/period is valid and recent' },
  { key: 'evidence_supports_claim', label: 'Evidence sentence supports the claim' },
  { key: 'measurable_value_clear', label: 'Measurable value is clear, or presence-only basis is acceptable' },
  { key: 'no_contradiction_mismatch', label: 'No unresolved contradiction or cross-document mismatch' },
  { key: 'no_duplicate_reuse', label: 'No duplicate or reused evidence' },
  { key: 'value_plausible', label: 'Value/quantity is plausible' },
];

const DECISION_LABELS: Record<AuditorDecision, string> = {
  approve: 'Approve',
  approve_corrected: 'Approve with corrected value',
  downgrade: 'Downgrade',
  request_more_evidence: 'Request more evidence',
  reject: 'Reject',
};

function reviewState(claim: Claim): AuditorReviewState {
  return claim.auditor_review_state || (claim.auditor_reviewed ? 'decided' : 'pending');
}

function isPendingClaim(claim: Claim): boolean {
  return reviewState(claim) === 'pending'
    && (claim.status !== 'VERIFIED' || claim.ai_routing === 'auditor_review' || (claim.flags || []).length > 0 || (claim.ai_confidence ?? 1) < 0.5);
}

function highlightedSnippet(claim: Claim) {
  const snippet = claim.evidence_snippet || claim.claim_text || 'No evidence snippet available.';
  const value = claim.measurable_value;
  const candidates = [
    value !== null && value !== undefined ? String(value) : '',
    claim.measurable_unit === 'percent' && value !== null && value !== undefined ? `${value}%` : '',
    claim.label.split(' ')[0],
  ].filter(Boolean).sort((a, b) => b.length - a.length);
  const match = candidates.find((candidate) => snippet.toLowerCase().includes(candidate.toLowerCase()));
  if (!match) return snippet;
  const index = snippet.toLowerCase().indexOf(match.toLowerCase());
  return <>{snippet.slice(0, index)}<mark>{snippet.slice(index, index + match.length)}</mark>{snippet.slice(index + match.length)}</>;
}

function localPreviews(claim: Claim): AuditorWorkspace['decision_previews'] {
  const make = (decision: AuditorDecision, multiplier: number, status: Claim['status'], achievement = claim.achievement ?? 0.7) => {
    const points = Math.round(claim.max_points * achievement * multiplier * 100) / 100;
    return {
      decision, status, achievement, evidence_multiplier: multiplier,
      measurable_value: claim.measurable_value, measurable_unit: claim.measurable_unit,
      verified_points: points,
      points_delta: Math.round((points - claim.verified_points) * 100) / 100,
      review_state: decision === 'request_more_evidence' ? 'needs_evidence' as const : 'decided' as const,
    };
  };
  return {
    approve: make('approve', 1, 'VERIFIED'),
    approve_corrected: make('approve_corrected', 1, 'VERIFIED'),
    downgrade: make('downgrade', 0.4, 'SELF_DECLARED'),
    request_more_evidence: make('request_more_evidence', claim.evidence_multiplier, claim.status),
    reject: make('reject', 0, 'CONTRADICTED'),
  };
}

export function AuditorView({ phase2, backendOnline }: { phase2: ReturnType<typeof usePhase2>; backendOnline: boolean }) {
  const allClaims = phase2.queue.length ? phase2.queue : phase2.claims;
  const [filter, setFilter] = useState<AuditorReviewState | 'all'>('pending');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<AuditorWorkspace | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [decision, setDecision] = useState<AuditorDecision>('approve');
  const [checklist, setChecklist] = useState<Record<string, boolean>>({});
  const [reason, setReason] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [hotelMessage, setHotelMessage] = useState('');
  const [requestCategory, setRequestCategory] = useState<EvidenceRequestCategory>('recent_bill');
  const [requestedDocument, setRequestedDocument] = useState('');
  const [requestPriority, setRequestPriority] = useState<EvidenceRequestPriority>('normal');
  const [deadlineDays, setDeadlineDays] = useState<7 | 14 | 30>(14);
  const [credentialHold, setCredentialHold] = useState(false);
  const [correctedValue, setCorrectedValue] = useState('');
  const [correctedUnit, setCorrectedUnit] = useState('percent');
  const [downgradeMultiplier, setDowngradeMultiplier] = useState(0.4);
  const [formError, setFormError] = useState<string | null>(null);

  const counts = useMemo(() => ({
    pending: allClaims.filter(isPendingClaim).length,
    needs_evidence: allClaims.filter((claim) => reviewState(claim) === 'needs_evidence').length,
    decided: allClaims.filter((claim) => reviewState(claim) === 'decided').length,
    all: allClaims.length,
  }), [allClaims]);

  const visible = useMemo(() => allClaims.filter((claim) => {
    if (filter === 'all') return true;
    if (filter === 'pending') return isPendingClaim(claim);
    return reviewState(claim) === filter;
  }), [allClaims, filter]);

  const selected = allClaims.find((claim) => claim.claim_id === selectedId)
    || visible[0]
    || allClaims.find(isPendingClaim)
    || allClaims[0];

  useEffect(() => {
    if (!selected) return;
    setSelectedId(selected.claim_id);
    setChecklist({});
    setReason('');
    setOverrideReason('');
    setHotelMessage('');
    setRequestCategory('recent_bill');
    setRequestedDocument('');
    setRequestPriority('normal');
    setDeadlineDays(14);
    setCredentialHold(false);
    setDecision('approve');
    setCorrectedValue(selected.measurable_value === null || selected.measurable_value === undefined ? '' : String(selected.measurable_value));
    setCorrectedUnit(selected.measurable_unit || 'percent');
    setDowngradeMultiplier(0.4);
    setFormError(null);
    setWorkspace(null);
    setWorkspaceError(null);
    if (!backendOnline) return;
    let cancelled = false;
    fetchAuditorWorkspace(selected.claim_id)
      .then((data) => { if (!cancelled) setWorkspace(data); })
      .catch((err) => { if (!cancelled) setWorkspaceError(errorMessage(err, 'Could not load auditor workspace details')); });
    return () => { cancelled = true; };
  }, [backendOnline, selected?.claim_id]);

  const claim = workspace?.claim || selected;
  const previews = workspace?.decision_previews || (claim ? localPreviews(claim) : null);
  const failedChecks = AUDITOR_CHECKLIST_UI.filter((item) => !checklist[item.key]);

  const correctedPreview = claim && decision === 'approve_corrected'
    ? (() => {
        const value = Number(correctedValue);
        const achievement = Number.isFinite(value) ? achievementPreview(claim.indicator_id, value, correctedUnit) : (claim.achievement ?? 0.7);
        const points = Math.round(claim.max_points * achievement * 100) / 100;
        return { achievement, points, delta: Math.round((points - claim.verified_points) * 100) / 100 };
      })()
    : null;

  async function submitDecision() {
    if (!claim) return;
    const errors: string[] = [];
    if (reason.trim().length < 5) errors.push('Write a reason/note (at least 5 characters).');
    if (['approve', 'approve_corrected'].includes(decision) && failedChecks.length && overrideReason.trim().length < 5) {
      errors.push('Approval needs every checklist item ticked, or an override reason.');
    }
    if (decision === 'approve_corrected') {
      const value = Number(correctedValue);
      if (!Number.isFinite(value) || value < 0) errors.push('Enter a valid corrected value.');
      if (correctedUnit === 'percent' && value > 100) errors.push('Corrected percentage cannot exceed 100.');
      if (!correctedUnit.trim()) errors.push('Enter the corrected unit.');
    }
    if (decision === 'request_more_evidence') {
      if (requestedDocument.trim().length < 10) errors.push('Name the exact document requested.');
      if (hotelMessage.trim().length < 10) errors.push('Write exact hotel-visible upload instructions.');
    }
    if (errors.length) { setFormError(errors.join(' ')); return; }
    setFormError(null);
    const result = await phase2.review(claim, {
      decision,
      reason: reason.trim(),
      checklist,
      override_reason: overrideReason.trim() || null,
      hotel_message: decision === 'request_more_evidence' ? hotelMessage.trim() : null,
      corrected_value: decision === 'approve_corrected' ? Number(correctedValue) : null,
      corrected_unit: decision === 'approve_corrected' ? correctedUnit.trim().toLowerCase() : null,
      downgrade_multiplier: decision === 'downgrade' ? downgradeMultiplier : null,
      request_category: decision === 'request_more_evidence' ? requestCategory : undefined,
      requested_document: decision === 'request_more_evidence' ? requestedDocument.trim() : undefined,
      priority: decision === 'request_more_evidence' ? requestPriority : undefined,
      deadline_days: decision === 'request_more_evidence' ? deadlineDays : undefined,
      credential_hold: decision === 'request_more_evidence' ? credentialHold || ['high', 'critical'].includes(requestPriority) : undefined,
    });
    if (backendOnline && result) {
      try { setWorkspace(await fetchAuditorWorkspace(claim.claim_id)); } catch { /* queue refresh already ran */ }
    }
  }

  return <>
    <Phase2Header
      eyebrow="PHASE 2 · AUDITOR DECISION WORKSPACE"
      title="Auditor review"
      sub={backendOnline
        ? 'Decide from evidence, AI signals, mismatches, checklist and score impact — not from buttons alone.'
        : 'Demo mode: the same decision workspace updates sample claims locally.'}
    />
    <Notices message={phase2.message} error={phase2.error} />
    <NotificationsPanel phase2={phase2} />
    <div className="auditor-filters" role="tablist" aria-label="Auditor queue filters">
      {([
        ['pending', `Pending (${counts.pending})`],
        ['needs_evidence', `Needs evidence (${counts.needs_evidence})`],
        ['decided', `Decided (${counts.decided})`],
        ['all', `All (${counts.all})`],
      ] as const).map(([value, label]) => (
        <button key={value} type="button" role="tab" aria-selected={filter === value}
          className={filter === value ? 'active' : ''} onClick={() => setFilter(value)}>{label}</button>
      ))}
    </div>

    <div className="auditor-workspace-layout">
      <section className="auditor-queue-list" aria-label="Auditor claims">
        {visible.length ? visible.map((item) => (
          <button type="button" key={item.claim_id}
            className={`auditor-queue-item ${claim?.claim_id === item.claim_id ? 'selected' : ''}`}
            onClick={() => setSelectedId(item.claim_id)}>
            <span>{item.hotel?.hotel_name || item.category_label || item.category}</span>
            <strong>{item.label}</strong>
            <small>{CLAIM_STATUS_LABELS[item.status]} · {item.verified_points}/{item.max_points} pts · {reviewState(item).replace(/_/g, ' ')}</small>
            {(item.flags || []).length > 0 && <small>{item.flags!.slice(0, 3).join(', ')}</small>}
          </button>
        )) : <div className="empty-state">No claims in this queue filter.</div>}
      </section>

      {claim ? (
        <section className="auditor-detail" aria-label={`Decision workspace for ${claim.label}`}>
          <div className="claim-main">
            <div>
              <span className="claim-category">{workspace?.hotel?.hotel_name || claim.hotel?.hotel_name || 'Hotel'} · {claim.category_label || claim.category}</span>
              <h3>{claim.label}</h3>
              <p>Indicator: {claim.indicator_id} · Review state: {reviewState(claim).replace(/_/g, ' ')}</p>
            </div>
            <div className="claim-side"><ClaimStatusPill status={claim.status} /><strong>{claim.verified_points}/{claim.max_points} pts</strong></div>
          </div>

          {workspaceError && <div className="phase2-notice error"><AlertTriangle size={16} /> {workspaceError}</div>}

          <h4>Evidence basis</h4>
          <blockquote className="evidence-highlight">{highlightedSnippet(claim)}</blockquote>
          <dl className="auditor-facts">
            <div><dt>Source document</dt><dd>{claim.evidence_file_name || 'Not recorded'}{claim.evidence_reference ? ` · ${claim.evidence_reference}` : ''}</dd></div>
            <div><dt>Organisation in evidence</dt><dd>{claim.evidence_organization || 'Not extracted'}</dd></div>
            <div><dt>Issuer</dt><dd>{claim.evidence_issuer || 'Not extracted'}</dd></div>
            <div><dt>Source type</dt><dd>{sourceLabel(claim)}</dd></div>
            <div><dt>Document type</dt><dd>{claim.evidence_document_type || 'Not recorded'}</dd></div>
            <div><dt>Dates</dt><dd>{claim.evidence_dates?.length ? claim.evidence_dates.map((date) => new Date(date).toLocaleDateString()).join(', ') : 'Not extracted'}</dd></div>
            <div><dt>Period</dt><dd>{claim.evidence_period || 'Not extracted'}</dd></div>
            <div><dt>Expiry</dt><dd>{claim.evidence_expiry_date ? new Date(claim.evidence_expiry_date).toLocaleDateString() : 'No expiry extracted'}</dd></div>
            <div><dt>Measured value</dt><dd>{measuredLabel(claim) || 'Presence-only / no measurable value'}</dd></div>
            <div><dt>Document hash</dt><dd className="mono">{claim.evidence_document_hash_short ? `${claim.evidence_document_hash_short}…` : 'Not recorded'}</dd></div>
            <div><dt>Current calculation</dt><dd>{claim.max_points} × achievement {percent(claim.achievement)} × evidence ×{claim.evidence_multiplier} = {claim.verified_points} pts</dd></div>
            {workspace?.current_score && <div><dt>Current hotel score</dt><dd>{workspace.current_score.credential_level} · Index {workspace.current_score.green_trust_index} · Performance {workspace.current_score.performance_score} · Trust {workspace.current_score.trust_score}</dd></div>}
          </dl>

          <AiSignals claim={claim} />
          <CrossDocumentChecks checks={claim.cross_document_checks} compact />
          {(claim.flags || []).length > 0 && <div className="claim-flags">{claim.flags!.map((flag) => <span key={flag}>{flag.replace(/_/g, ' ')}</span>)}</div>}

          <h4>Score impact preview</h4>
          <div className="decision-preview-list">
            {(Object.keys(DECISION_LABELS) as AuditorDecision[]).map((key) => {
              const preview = previews?.[key];
              if (!preview) return null;
              return (
                <button type="button" key={key} className={decision === key ? 'selected' : ''} onClick={() => setDecision(key)}>
                  <strong>{DECISION_LABELS[key]}</strong>
                  <span>{preview.status.replace(/_/g, ' ')} · ×{preview.evidence_multiplier} · {preview.verified_points} pts ({preview.points_delta >= 0 ? '+' : ''}{preview.points_delta})</span>
                  {preview.score && <small>Index {preview.score.green_trust_index} ({(preview.score_delta?.green_trust_index ?? 0) >= 0 ? '+' : ''}{preview.score_delta?.green_trust_index}) · {preview.score.credential_level}</small>}
                </button>
              );
            })}
          </div>
          {correctedPreview && <p className="auditor-help">Corrected-value preview: achievement {percent(correctedPreview.achievement)}, {correctedPreview.points} pts ({correctedPreview.delta >= 0 ? '+' : ''}{correctedPreview.delta}).</p>}

          <h4>Decision checklist</h4>
          <p className="auditor-help">Tick only what you actually checked. Approval is blocked if any item fails, unless you write an override reason.</p>
          <div className="auditor-checklist">
            {AUDITOR_CHECKLIST_UI.map((item) => (
              <label key={item.key}>
                <input type="checkbox" checked={Boolean(checklist[item.key])}
                  onChange={(event) => setChecklist((cur) => ({ ...cur, [item.key]: event.target.checked }))} />
                <span>{item.label}</span>
              </label>
            ))}
          </div>

          <div className="auditor-form">
            <label>Decision
              <select value={decision} onChange={(event) => setDecision(event.target.value as AuditorDecision)}>
                {(Object.keys(DECISION_LABELS) as AuditorDecision[]).map((key) => <option key={key} value={key}>{DECISION_LABELS[key]}</option>)}
              </select>
            </label>
            {decision === 'approve_corrected' && (
              <div className="auditor-inline-fields">
                <label>Corrected value<input inputMode="decimal" value={correctedValue} onChange={(event) => setCorrectedValue(event.target.value)} /></label>
                <label>Unit<input value={correctedUnit} onChange={(event) => setCorrectedUnit(event.target.value)} /></label>
              </div>
            )}
            {decision === 'downgrade' && (
              <label>Downgrade multiplier
                <select value={downgradeMultiplier} onChange={(event) => setDowngradeMultiplier(Number(event.target.value))}>
                  <option value={0.7}>×0.7 — hotel-record level</option>
                  <option value={0.4}>×0.4 — self-declared level</option>
                  <option value={0.2}>×0.2 — expired/very weak evidence</option>
                </select>
              </label>
            )}
            <label>Auditor reason / private note (mandatory)
              <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3}
                placeholder="Example: Invoice names Azure Mornings, December 2026 period, solar value clear, no mismatch found." />
            </label>
            {['approve', 'approve_corrected'].includes(decision) && failedChecks.length > 0 && (
              <label>Override reason (required because {failedChecks.length} checklist item{failedChecks.length === 1 ? '' : 's'} not ticked)
                <textarea value={overrideReason} onChange={(event) => setOverrideReason(event.target.value)} rows={2}
                  placeholder="Explain why approval is still justified." />
              </label>
            )}
            {decision === 'request_more_evidence' && (
              <div className="evidence-request-form">
                <div className="auditor-inline-fields">
                  <label>Request category
                    <select value={requestCategory} onChange={(event) => setRequestCategory(event.target.value as EvidenceRequestCategory)}>
                      {(workspace?.evidence_request_categories || [
                        { value: 'wrong_hotel', label: 'Evidence names the wrong hotel' },
                        { value: 'expired', label: 'Evidence is expired or too old' },
                        { value: 'unclear_value', label: 'Measurable value is unclear' },
                        { value: 'missing_issuer', label: 'Issuer/source is missing' },
                        { value: 'contradiction', label: 'Contradiction' },
                        { value: 'duplicate_reused', label: 'Duplicate or reused evidence' },
                        { value: 'recent_bill', label: 'Recent bill/receipt required' },
                        { value: 'third_party_proof', label: 'Third-party proof required' },
                        { value: 'other', label: 'Other evidence issue' },
                      ]).map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                    </select>
                  </label>
                  <label>Priority
                    <select value={requestPriority} onChange={(event) => setRequestPriority(event.target.value as EvidenceRequestPriority)}>
                      <option value="low">Low</option>
                      <option value="normal">Normal</option>
                      <option value="high">High — credential hold</option>
                      <option value="critical">Critical — credential hold</option>
                    </select>
                  </label>
                </div>
                <label>Exact document requested (mandatory)
                  <input value={requestedDocument} onChange={(event) => setRequestedDocument(event.target.value)}
                    placeholder="December 2026 electricity bill with meter number, total kWh and solar generation" />
                </label>
                <label>Instructions hotel will see (mandatory)
                  <textarea value={hotelMessage} onChange={(event) => setHotelMessage(event.target.value)} rows={3}
                    placeholder="Upload the December 2026 bill showing Azure Mornings, meter number, total consumption and solar generation on page 1." />
                </label>
                <div className="auditor-inline-fields">
                  <label>Deadline
                    <select value={deadlineDays} onChange={(event) => setDeadlineDays(Number(event.target.value) as 7 | 14 | 30)}>
                      <option value={7}>7 days</option>
                      <option value={14}>14 days (default)</option>
                      <option value={30}>30 days</option>
                    </select>
                  </label>
                  <label className="credential-hold-check">
                    <input type="checkbox" checked={credentialHold || ['high', 'critical'].includes(requestPriority)}
                      disabled={['high', 'critical'].includes(requestPriority)}
                      onChange={(event) => setCredentialHold(event.target.checked)} />
                    <span>Credential hold until resolved</span>
                  </label>
                </div>
                <p className="auditor-help">
                  Timeout policy: after the deadline the request expires and the auditor must downgrade, reject, or issue a new request. No automatic score change without a recorded decision.
                </p>
              </div>
            )}
            {formError && <div className="phase2-notice error"><AlertTriangle size={16} /> {formError}</div>}
            <button className="primary-button auditor-submit" disabled={phase2.busy} onClick={submitDecision}>
              <ClipboardCheck size={16} /> Save auditor decision
            </button>
          </div>

          <h4>Evidence request history</h4>
          {workspace?.evidence_requests?.length ? (
            <div className="auditor-history">
              {workspace.evidence_requests.map((request) => (
                <article key={request.request_id}>
                  <strong>Request v{request.version} · {requestStatusLabel(request)} · {request.category_label || request.category.replace(/_/g, ' ')}</strong>
                  <span>{requestDueLabel(request)} · {request.priority} priority{request.credential_hold ? ' · credential hold' : ''}</span>
                  <p><strong>Exact document:</strong> {request.requested_document}</p>
                  <p>{request.hotel_message}</p>
                  {request.private_reason && <p>Private auditor reason: {request.private_reason}</p>}
                  {(request.submissions || []).map((submission) => (
                    <p key={submission.submission_id}>
                      Submitted v{submission.evidence_version}: {submission.file_name}
                      {submission.late ? ' (late)' : ''} · {new Date(submission.submitted_at).toLocaleString()}
                      {submission.hotel_note ? ` · Hotel note: ${submission.hotel_note}` : ''}
                    </p>
                  ))}
                  {request.latest_comparison && (
                    <div className="evidence-comparison">
                      <strong>Old vs new evidence</strong>
                      <p>
                        {String(request.latest_comparison.before?.evidence_file_name || 'Old evidence')}
                        {' → '}
                        {String(request.latest_comparison.after?.evidence_file_name || 'New evidence')}
                        {' · points '}
                        {request.latest_comparison.points_delta >= 0 ? '+' : ''}{request.latest_comparison.points_delta}
                      </p>
                      {request.latest_comparison.changed_fields.length ? (
                        <ul>
                          {request.latest_comparison.changed_fields.map((change) => (
                            <li key={change.field}>{change.field.replace(/_/g, ' ')}: {String(change.before ?? '—')} → {String(change.after ?? '—')}</li>
                          ))}
                        </ul>
                      ) : <p>No tracked claim fields changed after re-analysis.</p>}
                    </div>
                  )}
                  {(request.audit_trail || []).length > 0 && (
                    <small>{request.audit_trail!.map((event) => `${event.event.replace(/_/g, ' ')} ${new Date(event.at).toLocaleDateString()}`).join(' · ')}</small>
                  )}
                </article>
              ))}
            </div>
          ) : <div className="empty-state">No evidence request has been issued for this claim yet.</div>}

          <h4>Decision history</h4>
          {workspace?.history?.length ? (
            <div className="auditor-history">
              {workspace.history.map((item) => (
                <article key={item.review_id}>
                  <strong>{DECISION_LABELS[item.decision] || item.decision}</strong>
                  <span>{item.auditor_email || 'Auditor'} · {item.created_at ? new Date(item.created_at).toLocaleString() : ''}</span>
                  <p>{item.reason || item.note}</p>
                  {item.override_reason && <p>Override: {item.override_reason}</p>}
                  {item.hotel_message && <p>Hotel message: {item.hotel_message}</p>}
                  <small>
                    {String(item.previous_claim?.status || '—')} {String(item.previous_claim?.verified_points ?? '—')} pts
                    {' → '}
                    {String(item.new_claim?.status || '—')} {String(item.new_claim?.verified_points ?? '—')} pts
                    {item.score_after ? ` · Index ${item.score_after.green_trust_index}` : ''}
                  </small>
                </article>
              ))}
            </div>
          ) : <div className="empty-state">No recorded auditor decision for this claim yet.</div>}
        </section>
      ) : <div className="empty-state">Auditor queue is clear.</div>}
    </div>
  </>;
}

export function AuditorHotelsView({ phase2, selectedHotelId, onSelectHotel }: {
  phase2: ReturnType<typeof usePhase2>;
  selectedHotelId?: string;
  onSelectHotel: (hotel: Hotel) => void;
}) {
  return <>
    <Phase2Header
      eyebrow="PHASE 2 · AUDITOR WORKSPACE"
      title="Hotels & credentials"
      sub="Select a hotel to view its score and claims, then issue or revoke its credential. Hotels cannot do this themselves."
    />
    <Notices message={phase2.message} error={phase2.error} />
    {phase2.auditorHotels.length ? (
      <div className="auditor-hotel-list">
        {phase2.auditorHotels.map((row) => (
          <article className={`auditor-hotel-card ${selectedHotelId === row.hotel._id ? 'selected' : ''}`} key={row.hotel._id}>
            <div>
              <span className="claim-category">{row.hotel.city || 'Hotel'}{row.hotel.state ? `, ${row.hotel.state}` : ''}</span>
              <h3>{row.hotel.hotel_name}</h3>
              <p>
                {row.score
                  ? `${row.score.credential_level} · Index ${row.score.green_trust_index} · Performance ${row.score.performance_score}/100 · Trust ${row.score.trust_score}/100 · Coverage ${row.score.coverage_percent}%`
                  : 'No analysis yet. Ask the hotel to upload documents and analyse.'}
              </p>
              <small>{row.pending_claims} pending claim{row.pending_claims === 1 ? '' : 's'} · {row.total_claims} total claims · {row.open_evidence_requests || 0} open evidence request{(row.open_evidence_requests || 0) === 1 ? '' : 's'}{row.blocking_evidence_requests ? ` · ${row.blocking_evidence_requests} credential-blocking` : ''} · Credential: {row.credential?.status || 'not issued'}</small>
            </div>
            <button className="primary-button" onClick={() => onSelectHotel(row.hotel)}>
              {selectedHotelId === row.hotel._id ? 'Selected' : 'Select hotel'}
            </button>
          </article>
        ))}
      </div>
    ) : <div className="empty-state">No hotel accounts found yet.</div>}
  </>;
}

export function CredentialView({ phase2, hotelName, canManage = false }: { phase2: ReturnType<typeof usePhase2>; hotelName: string; canManage?: boolean }) {
  const credential = phase2.credential;
  const verifyPath = credential ? `/verify/${credential.public_slug}` : '/verify/azure-mornings-demo';
  const verifyUrl = `${window.location.origin}${verifyPath}`;
  const [qr, setQr] = useState('');

  useEffect(() => {
    QRCode.toDataURL(verifyUrl, { width: 280, margin: 2 }).then(setQr).catch(() => setQr(''));
  }, [verifyUrl]);

  return <>
    <Phase2Header
      eyebrow="PHASE 2 · LIVING CREDENTIAL"
      title="Credential & QR"
      sub={canManage
        ? 'Auditor action: issue or revoke this hotel credential. Only the credential hash, scores and status are anchored.'
        : 'Your credential is issued by an auditor. You can view and share the QR code here.'}
      action={canManage ? <button className="primary-button" onClick={phase2.issue} disabled={phase2.busy}><Award size={17} /> Issue credential</button> : undefined}
    />
    <Notices message={phase2.message} error={phase2.error} />
    <section className="credential-layout">
      <div className="credential-card">
        <div className="credential-top"><ShieldCheck size={28} /><div><span>GreenTrust credential</span><h2>{hotelName}</h2></div><b>{credential?.level || phase2.score.credential_level}</b></div>
        <div className="credential-scores">
          <div><span>Performance</span><strong>{credential?.performance_score ?? phase2.score.performance_score}/100</strong></div>
          <div><span>Evidence trust</span><strong>{credential?.trust_score ?? phase2.score.trust_score}/100</strong></div>
          <div><span>Coverage</span><strong>{credential?.coverage_percent ?? phase2.score.coverage_percent}%</strong></div>
          <div><span>Status</span><strong className="capitalize">{credential?.status || 'Not issued'}</strong></div>
        </div>
        <dl className="credential-meta">
          <div><dt>Credential ID</dt><dd>{credential?.credential_id || '—'}</dd></div>
          <div><dt>Credential hash</dt><dd className="mono">{credential?.credential_hash || '—'}</dd></div>
          <div><dt>Issued</dt><dd>{credential ? new Date(credential.issued_at).toLocaleDateString() : '—'}</dd></div>
          <div><dt>Expires</dt><dd>{credential ? new Date(credential.expires_at).toLocaleDateString() : '—'}</dd></div>
          <div><dt>Network</dt><dd>{credential?.chain?.network || credential?.chain?.mode || 'local-mock'}</dd></div>
          <div><dt>Contract</dt><dd className="mono">{credential?.chain?.contract_address || '—'}</dd></div>
          <div><dt>Transaction</dt><dd className="mono">{credential?.chain?.tx_hash || '—'}</dd></div>
          {credential?.chain?.explorer_url && <div><dt>Proof</dt><dd><a href={credential.chain.explorer_url} target="_blank" rel="noreferrer">View on Polygonscan <ExternalLink size={13} /></a></dd></div>}
        </dl>
        {canManage && credential?.status === 'active' && <button className="danger-button" onClick={phase2.revoke} disabled={phase2.busy}>Revoke credential</button>}
      </div>
      <div className="qr-card">
        <QrCode size={24} />
        <h3>Guest QR code</h3>
        {qr ? <img src={qr} alt={`QR code linking to ${verifyUrl}`} /> : <div className="qr-placeholder">QR unavailable</div>}
        <a href={verifyPath} target="_blank" rel="noreferrer">{verifyUrl} <ExternalLink size={13} /></a>
        <p>Guests see verified, partly verified and expired claims in simple language.</p>
      </div>
    </section>
  </>;
}

export function PublicVerifyPage({ slug }: { slug: string }) {
  const [profile, setProfile] = useState<PublicProfile | null>(null);
  const [demo, setDemo] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchPublicProfile(slug)
      .then((data) => { if (!cancelled) setProfile(data); })
      .catch(() => { if (!cancelled) { setProfile(getMockPublicProfile(slug)); setDemo(true); } });
    return () => { cancelled = true; };
  }, [slug]);

  if (!profile) return <main className="public-verify"><div className="loading-state"><Loader2 className="spin" size={28} /><p>Checking credential…</p></div></main>;

  const verified = profile.claims.filter((c) => c.status === 'VERIFIED');
  const partly = profile.claims.filter((c) => c.status === 'SELF_DECLARED' || c.status === 'NOT_ENOUGH_EVIDENCE');
  const expired = profile.claims.filter((c) => c.status === 'EXPIRED' || c.status === 'CONTRADICTED');

  return (
    <main className="public-verify">
      <section className="public-card">
        <p className="eyebrow">GREENTRUST VERIFICATION {demo ? '· DEMO DATA' : ''}</p>
        <h1>{profile.hotel.name}</h1>
        <p className="subheading">{[profile.hotel.type, profile.hotel.location].filter(Boolean).join(' · ')}</p>
        <div className="public-level"><Award size={26} /><div><strong>{profile.credential.level} Green Trust Credential</strong><span>Status: {profile.credential.status}</span></div></div>
        <section className="score-grid public-scores">
          <div className="score-card hero"><span>Green Trust Index</span><strong>{profile.credential.green_trust_index}</strong><small>Overall evidence-backed score</small></div>
          <div className="score-card"><span>Sustainability performance</span><strong>{profile.credential.performance_score}/100</strong><small>How green the evidence suggests</small></div>
          <div className="score-card"><span>Evidence trust</span><strong>{profile.credential.trust_score}/100</strong><small>How good the proof is</small></div>
          <div className="score-card"><span>Coverage</span><strong>{profile.credential.coverage_percent}%</strong><small>How much was assessed</small></div>
        </section>
        <p className="public-dates">
          Last verified {new Date(profile.credential.last_verified_at).toLocaleDateString()} ·
          Expires {new Date(profile.credential.expires_at).toLocaleDateString()} ·
          Scoring {profile.credential.scoring_version}
        </p>

        {[
          ['Verified claims', verified],
          ['Partly verified / self-declared', partly],
          ['Expired or not passed', expired],
        ].map(([title, claims]) => (
          <section key={title as string} className="public-claims">
            <h2>{title as string}</h2>
            {(claims as PublicProfile['claims']).length
              ? (claims as PublicProfile['claims']).map((claim) => (
                <div className="public-claim" key={`${claim.category}-${claim.label}`}>
                  <ClaimStatusPill status={claim.status} /><p>{claim.plain_language}</p>
                </div>
              ))
              : <p className="subheading">None in this group.</p>}
          </section>
        ))}

        <div className="hash-block"><span>Credential hash</span><strong>{profile.credential.credential_hash}</strong></div>
        {profile.credential.network && profile.credential.network !== 'local-mock' && (
          <div className="hash-block">
            <span>Stored on {profile.credential.network}</span>
            <strong>{profile.credential.contract_address || ''}</strong>
            {profile.credential.explorer_url && <a href={profile.credential.explorer_url} target="_blank" rel="noreferrer">View on Polygonscan <ExternalLink size={13} /></a>}
          </div>
        )}
        <p className="disclaimer">{profile.disclaimer}</p>
      </section>
    </main>
  );
}

