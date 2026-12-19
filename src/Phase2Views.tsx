import { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle, Award, BadgeCheck, Check, ClipboardCheck, ExternalLink,
  ChevronDown, Leaf, Loader2, QrCode, RefreshCw, ShieldCheck, X,
} from 'lucide-react';
import {
  CLAIM_STATUS_LABELS,
  analyseHotel,
  fetchAuditorHotels,
  fetchAuditorQueue,
  fetchClaims,
  fetchPublicProfile,
  fetchScore,
  getMockPhase2,
  getMockPublicProfile,
  issueCredential,
  reviewClaim,
  revokeCredential,
  type AuditorHotelRow,
  type Claim,
  type Credential,
  type CrossDocumentCheck,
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

export function usePhase2(account: Hotel, backendOnline: boolean, targetHotelId?: string) {
  const mock = useMemo(() => getMockPhase2(), []);
  const [state, setState] = useState<Phase2State>({
    claims: mock.claims,
    score: mock.score,
    flags: mock.score.flags || [],
    crossDocumentChecks: mock.score.cross_document_checks || [],
    credential: mock.credential,
    queue: mock.claims.filter((c) => c.status !== 'VERIFIED' || c.ai_routing === 'auditor_review' || (c.flags || []).length > 0),
    auditorHotels: [],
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
      if (auditor) {
        try { queue = await fetchAuditorQueue(); } catch { queue = []; }
        try { auditorHotels = await fetchAuditorHotels(); } catch { auditorHotels = []; }
      }
      setState((cur) => ({
        claims,
        score: scoreData.score || cur.score,
        flags: scoreData.score?.flags || [],
        crossDocumentChecks: scoreData.score?.cross_document_checks || [],
        credential: scoreData.credential,
        queue,
        auditorHotels,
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

  const review = useCallback(async (claim: Claim, decision: 'approve' | 'reject' | 'downgrade') => {
    setError(null); setMessage(null);
    if (!backendOnline) {
      setState((cur) => {
        const update = (item: Claim): Claim => item.claim_id !== claim.claim_id ? item : {
          ...item,
          status: decision === 'approve' ? 'VERIFIED' : decision === 'reject' ? 'CONTRADICTED' : 'SELF_DECLARED',
          evidence_multiplier: decision === 'approve' ? 1 : decision === 'reject' ? 0 : 0.4,
          verified_points: decision === 'reject' ? 0 : Math.round(item.max_points * (item.achievement ?? 0.7) * (decision === 'approve' ? 1 : 0.4) * 100) / 100,
          auditor_reviewed: true,
          auditor_decision: decision,
        };
        return { ...cur, claims: cur.claims.map(update), queue: cur.queue.map(update) };
      });
      setMessage(`Demo review saved: ${decision} “${claim.label}”.`);
      return;
    }
    setBusy(true);
    try {
      const result = await reviewClaim(claim.claim_id, decision);
      setState((cur) => ({
        ...cur,
        score: result.score,
        flags: result.flags,
        crossDocumentChecks: result.cross_document_checks || result.score.cross_document_checks || cur.crossDocumentChecks,
        claims: cur.claims.map((item) => item.claim_key === result.claim.claim_key ? result.claim : item),
        queue: cur.queue.filter((item) => item.claim_id !== claim.claim_id),
      }));
      setMessage(`Auditor decision saved: ${decision}. Score recalculated.`);
      await refresh();
    } catch (err) {
      setError(errorMessage(err, 'Review failed. Auditor access may be required.'));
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
      setMessage(`Credential issued. Guest page: ${result.verify_url}`);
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

  return { ...state, auditor, targetHotelId: hotelId, busy, message, error, analyse, review, issue, revoke, refresh };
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
      <div><span>Routing</span><strong>{routingLabel(claim)}</strong></div>
      {(claim.ai_routing_reason || signals?.routing_reason) && (
        <p>Routing reason: {claim.ai_routing_reason || signals?.routing_reason}</p>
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
          <CrossDocumentChecks checks={claim.cross_document_checks} compact />
          {(claim.flags || []).length > 0 && <div className="claim-flags">{claim.flags!.map((flag) => <span key={flag}>{flag.replace(/_/g, ' ')}</span>)}</div>}
        </article>
      ))}
    </div>
  </>;
}

export function AuditorView({ phase2, backendOnline }: { phase2: ReturnType<typeof usePhase2>; backendOnline: boolean }) {
  const queue = phase2.queue.length ? phase2.queue : phase2.claims.filter((c) => c.status !== 'VERIFIED' || c.ai_routing === 'auditor_review');
  return <>
    <Phase2Header
      eyebrow="PHASE 2 · HUMAN-IN-THE-LOOP"
      title="Auditor review"
      sub={backendOnline ? 'Only separate auditor accounts can approve, downgrade or reject hotel claims.' : 'Demo mode: review actions update sample claims locally.'}
    />
    <Notices message={phase2.message} error={phase2.error} />
    {queue.length ? <div className="claim-list">{queue.map((claim) => (
      <article className="claim-card" key={claim.claim_id}>
        <div className="claim-main">
          <div>
            <span className="claim-category">{claim.hotel?.hotel_name || claim.category_label || claim.category}</span>
            <h3>{claim.label}</h3>
            <p>{claim.evidence_snippet || 'Review the evidence document before deciding.'}</p>
            <small>{claim.evidence_file_name || 'No evidence file'} · {(claim.flags || []).join(', ') || 'No flags'}</small>
          </div>
          <ClaimStatusPill status={claim.status} />
        </div>
        <AiSignals claim={claim} />
        <CrossDocumentChecks checks={claim.cross_document_checks} compact />
        <div className="review-actions">
          <button className="primary-button" disabled={phase2.busy} onClick={() => phase2.review(claim, 'approve')}><Check size={15} /> Approve</button>
          <button className="secondary-button" disabled={phase2.busy} onClick={() => phase2.review(claim, 'downgrade')}>Downgrade to self-declared</button>
          <button className="danger-button" disabled={phase2.busy} onClick={() => phase2.review(claim, 'reject')}><X size={15} /> Reject</button>
        </div>
      </article>
    ))}</div> : <div className="empty-state">Auditor queue is clear.</div>}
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
              <small>{row.pending_claims} pending claim{row.pending_claims === 1 ? '' : 's'} · {row.total_claims} total claims · Credential: {row.credential?.status || 'not issued'}</small>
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
          <div><dt>Chain mode</dt><dd>{credential?.chain?.mode || 'local-mock'}</dd></div>
          <div><dt>Transaction</dt><dd className="mono">{credential?.chain?.tx_hash || '—'}</dd></div>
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
        <p className="disclaimer">{profile.disclaimer}</p>
      </section>
    </main>
  );
}

