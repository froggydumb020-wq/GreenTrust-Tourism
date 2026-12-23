export type DocStatus = 'Processed' | 'Processing' | 'Failed';

export type View = 'dashboard' | 'packages' | 'upload' | 'documents' | 'profile' | 'score' | 'claims' | 'evidence-requests' | 'auditor' | 'auditor-hotels' | 'credential';

export type AccountType = 'hotel' | 'auditor';

export type Measurement = {
  value: number | string;
  unit: string;
  label?: string;
};

export type Financial = {
  amount: number;
  currency: string;
  label?: string;
};

export type PolicySection = {
  heading: string;
  number?: string;
};

export type StructuredData = {
  document?: { file_name: string; file_type: string; page_count: number };
  document_type?: string;
  title?: string;
  organization?: string;
  summary?: string;
  key_data?: Record<string, string>;
  measurements?: Measurement[];
  financials?: Financial[];
  dates?: string[];
  relevant_terms?: string[];
  sustainability_topics?: string[];
  policy_sections?: PolicySection[];
  key_commitments?: string[];
  key_excerpts?: string[];
  metadata?: {
    word_count?: number;
    line_count?: number;
    extraction_method?: string;
    processed_timestamp?: string;
  };
};

export type ProcessorMetadata = {
  file_type?: string;
  page_count?: number;
  word_count?: number;
  line_count?: number;
  detected_dates?: string[];
  detected_measurements?: string[];
  monetary_amounts?: string[];
  key_value_fields?: Record<string, string>;
  relevant_detected_terms?: string[];
  extraction_method?: string;
  processed_timestamp?: string;
};

export type DocumentItem = {
  id: string;
  name: string;
  type: string;
  package: string;
  uploaded: string;
  uploadedAt: number;
  status: DocStatus;
  size: string;
  hash: string;
  method: string;
  pages: number;
  words: number;
  confidence?: number;
  errorMessage?: string;
  extractedText?: string;
  structuredData?: StructuredData;
  metadata?: ProcessorMetadata;
};

export type Hotel = {
  _id: string;
  hotel_name: string;
  location?: string;
  contact?: string;
  registration_number?: string;
  hotel_type?: string;
  number_of_rooms?: number;
  street_address?: string;
  city?: string;
  state?: string;
  pin_zip?: string;
  country?: string;
  contact_person?: string;
  phone?: string;
  email?: string;
  account_type?: AccountType;
  role?: 'hotel' | 'auditor' | 'admin';
  is_auditor?: boolean;
  public_slug?: string;
};

export function isAuditorAccount(account?: Hotel | null): boolean {
  return Boolean(account && (account.is_auditor || account.account_type === 'auditor' || account.role === 'auditor' || account.role === 'admin'));
}

const TOKEN_KEY = 'greentrust_token';
const HOTEL_KEY = 'greentrust_hotel';

export function getToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}

export function getStoredHotel(): Hotel | null {
  try { const raw = localStorage.getItem(HOTEL_KEY); return raw ? JSON.parse(raw) as Hotel : null; } catch { return null; }
}

export function setSession(token: string, hotel: Hotel): void {
  try { localStorage.setItem(TOKEN_KEY, token); localStorage.setItem(HOTEL_KEY, JSON.stringify(hotel)); } catch { /* ignore */ }
}

export function clearSession(): void {
  try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(HOTEL_KEY); } catch { /* ignore */ }
}

export async function registerHotel(data: Record<string, string>): Promise<{ token: string; hotel: Hotel }> {
  const res = await apiFetch<{ token: string; hotel: Hotel }>('/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  setSession(res.token, res.hotel);
  return res;
}

export async function loginHotel(email: string, password: string, accountType: AccountType = 'hotel'): Promise<{ token: string; hotel: Hotel }> {
  const res = await apiFetch<{ token: string; hotel: Hotel }>('/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, account_type: accountType }),
  });
  setSession(res.token, res.hotel);
  return res;
}

export async function fetchMe(): Promise<Hotel | null> {
  const token = getToken();
  if (!token) return null;
  try {
    const res = await apiFetch<{ hotel: Hotel }>('/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    setSession(token, res.hotel);
    return res.hotel;
  } catch {
    clearSession();
    return null;
  }
}

const API_BASE = import.meta.env.VITE_API_URL || '/api';

let cachedHotelId: string | null = null;

export const PACKAGE_TYPES = [
  'Sustainability & Legal',
  'Energy & Water',
  'Waste Management',
  'Environmental Practices',
] as const;

export type PackageInfo = {
  name: string;
  count: number;
  processed: number;
  processing: number;
  failed: number;
  progress: number;
};

export function computePackageStats(docs: DocumentItem[]): PackageInfo[] {
  return PACKAGE_TYPES.map((pkgType) => {
    const pkgDocs = docs.filter((d) => d.package === pkgType);
    const processed = pkgDocs.filter((d) => d.status === 'Processed').length;
    const processing = pkgDocs.filter((d) => d.status === 'Processing').length;
    const failed = pkgDocs.filter((d) => d.status === 'Failed').length;
    const total = pkgDocs.length;
    const progress = total > 0 ? Math.round((processed / total) * 100) : 0;
    return { name: pkgType, count: total, processed, processing, failed, progress };
  });
}

const mockDocuments: DocumentItem[] = [
  { id: 'doc-2401', name: 'Water Consumption Statement — Q2 2026.pdf', type: 'PDF', package: 'Energy & Water', uploaded: 'Today, 9:42 AM', uploadedAt: Date.now() - 2 * 3600_000, status: 'Processed', size: '2.4 MB', hash: 'a8f4e2c91d3b5f7e2c9a4b6d8e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9', method: 'PDF text extraction', pages: 4, words: 1284, extractedText: 'Water consumption statement\nReporting period: April — June 2026\n\nTotal water consumed: 1,284 m³\nAverage daily consumption: 14.2 m³\nMunicipal supply and rainwater harvesting sources.', structuredData: { document: { file_name: 'Water Consumption Statement — Q2 2026.pdf', file_type: 'pdf', page_count: 4 }, summary: 'Resource consumption statement for Q2 2026.', key_excerpts: ['Total water consumed: 1,284 m³', 'Average daily consumption: 14.2 m³'], relevant_terms: ['water', 'consumption', 'm³'], measurements: [{ value: 1284, unit: 'm³' }, { value: 14.2, unit: 'm³' }] } },
  { id: 'doc-2398', name: 'Environmental Policy & Commitments.docx', type: 'DOCX', package: 'Sustainability & Legal', uploaded: 'Yesterday, 4:18 PM', uploadedAt: Date.now() - 26 * 3600_000, status: 'Processed', size: '841 KB', hash: 'd31bc04a7e9f1c2d3b4a5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f', method: 'DOCX paragraph & table', pages: 6, words: 2380, extractedText: 'Environmental Policy & Commitments\n\nThis document outlines our sustainability commitments...', structuredData: { document: { file_name: 'Environmental Policy & Commitments.docx', file_type: 'docx', page_count: 6 }, summary: 'Environmental policy and sustainability commitments document.', key_excerpts: ['This document outlines our sustainability commitments'] } },
  { id: 'doc-2397', name: 'Waste Collection Receipt — May.jpg', type: 'JPG', package: 'Waste Management', uploaded: 'Yesterday, 1:05 PM', uploadedAt: Date.now() - 27 * 3600_000, status: 'Processing', size: '1.8 MB', hash: 'Pending', method: 'OCR queued', pages: 1, words: 0 },
  { id: 'doc-2391', name: 'Operating License 2026.pdf', type: 'PDF', package: 'Sustainability & Legal', uploaded: 'Jun 18, 2026', uploadedAt: Date.now() - 98 * 24 * 3600_000, status: 'Failed', size: '560 KB', hash: 'Not available', method: 'Could not read file', pages: 0, words: 0, errorMessage: 'The file appears to be corrupted or password-protected.' },
  { id: 'doc-2389', name: 'Solar Water Heating Overview.png', type: 'PNG', package: 'Energy & Water', uploaded: 'Jun 16, 2026', uploadedAt: Date.now() - 100 * 24 * 3600_000, status: 'Processed', size: '3.1 MB', hash: 'f21ab09d0ac3e5f7a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5', method: 'Tesseract OCR', pages: 1, words: 463, extractedText: 'Solar Water Heating Overview\n\nInstalled capacity: 15 kW\nAnnual energy saved: 18,000 kWh', structuredData: { document: { file_name: 'Solar Water Heating Overview.png', file_type: 'png', page_count: 1 }, summary: 'Solar water heating system overview.', key_excerpts: ['Installed capacity: 15 kW', 'Annual energy saved: 18,000 kWh'], relevant_terms: ['energy', 'solar', 'kWh'] } },
];

function formatSize(bytes?: number): string {
  if (!bytes) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatUploaded(date?: Date | string | number): string {
  if (!date) return '—';
  const d = typeof date === 'object' ? date : new Date(date);
  const diff = Date.now() - d.getTime();
  if (diff < 60_000) return 'Just now';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} min ago`;
  if (diff < 24 * 3600_000) return `Today, ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  if (diff < 48 * 3600_000) return 'Yesterday';
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

function mapStatus(status: string): DocStatus {
  if (status === 'PROCESSED') return 'Processed';
  if (status === 'FAILED') return 'Failed';
  return 'Processing';
}

function mapDocument(raw: any, pkgName?: string): DocumentItem {
  const meta = (raw.extracted_data?.metadata || {}) as ProcessorMetadata;
  const structured = (raw.extracted_data?.structured_data || {}) as StructuredData;
  return {
    id: raw.document?.document_id || raw.document_id || 'unknown',
    name: raw.document?.file_name || raw.file_name || 'Untitled',
    type: (raw.document?.file_type || raw.file_type || '').toUpperCase(),
    package: pkgName || raw.document?.package?.package_type || raw.package?.package_type || 'Unassigned',
    uploaded: formatUploaded(raw.document?.uploaded_at || raw.uploaded_at),
    uploadedAt: new Date(raw.document?.uploaded_at || raw.uploaded_at || Date.now()).getTime(),
    status: mapStatus(raw.document?.status || raw.status || 'PROCESSING'),
    size: formatSize(raw.document?.file_size || raw.file_size),
    hash: raw.document?.document_hash || raw.document_hash || 'Pending',
    method: meta.extraction_method || raw.document?.error_message || 'Processing...',
    pages: meta.page_count || 0,
    words: meta.word_count || 0,
    confidence: raw.extracted_data?.confidence,
    errorMessage: raw.document?.error_message,
    extractedText: raw.extracted_data?.extracted_text,
    structuredData: structured,
    metadata: meta,
  };
}

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const token = getToken();
  const headers = new Headers(options?.headers || {});
  if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  if (!res.ok) throw new Error(`API ${res.status}: ${await res.text().catch(() => res.statusText)}`);
  return res.json() as Promise<T>;
}

export async function checkBackend(): Promise<boolean> {
  try {
    await apiFetch<{ status: string }>('/health');
    return true;
  } catch {
    return false;
  }
}

export async function ensureHotel(): Promise<{ hotelId: string; hotel: Hotel } | null> {
  if (cachedHotelId) {
    try {
      const hotel = await apiFetch<Hotel>(`/hotels/${cachedHotelId}`);
      return { hotelId: cachedHotelId, hotel };
    } catch { cachedHotelId = null; }
  }
  try {
    const hotel = await apiFetch<Hotel>('/hotels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hotel_name: 'Azure Mornings',
        location: 'Kochi, Kerala',
        contact: 'operations@azuremornings.com',
        registration_number: 'AM-HOTEL-2026-014',
      }),
    });
    cachedHotelId = hotel._id;
    return { hotelId: hotel._id, hotel };
  } catch {
    return null;
  }
}

export async function fetchDocuments(hotelId: string): Promise<DocumentItem[]> {
  const data = await apiFetch<{ documents: any[] }>(`/hotels/${hotelId}/documents`);
  return data.documents.map((doc) => mapDocument({ document: doc }));
}

export async function fetchPackages(hotelId: string): Promise<any[]> {
  const data = await apiFetch<{ packages: any[] }>(`/packages/${hotelId}`);
  return data.packages;
}

export async function fetchDocumentDetail(documentId: string): Promise<DocumentItem> {
  const data = await apiFetch<{ document: any; extracted_data: any }>(`/documents/${documentId}`);
  return mapDocument(data);
}

export async function uploadDocument(file: File, hotelId: string, packageType: string): Promise<DocumentItem> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('package_type', packageType);
  const data = await apiFetch<{ document: any } & { message?: string }>('/documents/upload', { method: 'POST', body: formData });
  return mapDocument(data);
}

export function getMockDocuments(): DocumentItem[] {
  return mockDocuments;
}

export function createMockUpload(file: File, packageType: string): DocumentItem {
  const ext = file.name.split('.').pop()?.toUpperCase() || 'FILE';
  return {
    id: `doc-mock-${Date.now()}`,
    name: file.name,
    type: ext,
    package: packageType,
    uploaded: 'Just now',
    uploadedAt: Date.now(),
    status: 'Processing',
    size: formatSize(file.size),
    hash: 'Pending',
    method: ext === 'PDF' ? 'PDF extraction queued' : ext === 'DOCX' ? 'DOCX extraction queued' : 'OCR queued',
    pages: 0,
    words: 0,
  };
}

export function mockComplete(doc: DocumentItem): DocumentItem {
  const ext = doc.type;
  const mockText = 'Sample extracted text from uploaded document.\n\nThis document has been processed and text has been extracted successfully.\nKey data points are identified and structured.';
  const mockStructured = {
    document: { file_name: doc.name, file_type: ext.toLowerCase(), page_count: ext === 'PDF' ? 2 : 1 },
    summary: 'Sample document processed in offline mode.',
    key_excerpts: ['Sample extracted text from uploaded document.'],
    relevant_terms: [],
    measurements: [],
  };
  return {
    ...doc,
    status: 'Processed',
    hash: 'c42e19fb3d84' + 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1',
    method: ext === 'PDF' ? 'PDF text extraction' : ext === 'DOCX' ? 'DOCX paragraph & table' : 'Tesseract OCR',
    pages: ext === 'PDF' ? 2 : 1,
    words: 782,
    extractedText: mockText,
    structuredData: mockStructured,
    metadata: { file_type: ext.toLowerCase(), page_count: ext === 'PDF' ? 2 : 1, word_count: 782, extraction_method: 'Offline mock' },
  };
}

// ---------- Phase 2: claims, scoring, auditor, credential ----------

export type ClaimStatus = 'VERIFIED' | 'SELF_DECLARED' | 'EXPIRED' | 'CONTRADICTED' | 'NOT_ENOUGH_EVIDENCE';

export type Claim = {
  claim_id: string;
  ai_confidence?: number | null;
  ai_routing?: 'auto_accept_candidate' | 'auditor_review' | 'insufficient_evidence' | 'legacy_keyword_fallback' | string;
  ai_routing_reason?: string | null;
  ai_signals?: {
    semantic_similarity?: number | null;
    semantic_calibrated?: number | null;
    classifier_probability?: number | null;
    entailment?: { label: string; scores?: Record<string, number>; backend?: string } | null;
    embedding_backend?: string | null;
    classifier_version?: string | null;
    entailment_backend?: string | null;
    llm_provider?: string;
    llm_status?: string;
    source_quality?: number | null;
    extraction_confidence?: number | null;
    routing_reason?: string | null;
    safety_gates?: { version?: string; passed?: boolean; failures?: string[]; adverse_cues?: string[] } | null;
    backend_safety_check?: { passed?: boolean; failures?: string[] } | null;
  } | null;
  evidence_reference?: string | null;
  measurable_value?: number | null;
  measurable_unit?: string | null;
  achievement?: number;
  claim_key: string;
  indicator_id: string;
  category: string;
  category_label?: string;
  label: string;
  claim_text?: string;
  status: ClaimStatus;
  status_label?: string;
  evidence_file_name?: string;
  evidence_snippet?: string;
  source_type?: string;
  evidence_multiplier: number;
  max_points: number;
  verified_points: number;
  flags?: string[];
  cross_document_mismatch?: boolean;
  cross_document_checks?: CrossDocumentCheck[];
  evidence_organization?: string | null;
  evidence_issuer?: string | null;
  evidence_document_type?: string | null;
  evidence_document_title?: string | null;
  evidence_dates?: string[];
  evidence_period?: string | null;
  evidence_expiry_date?: string | null;
  evidence_document_hash_short?: string | null;
  evidence_uploaded_at?: string | null;
  evidence_extraction_confidence?: number | null;
  evidence_age_days?: number | null;
  measurable?: boolean;
  auditor_reviewed?: boolean;
  auditor_decision?: AuditorDecision | null;
  auditor_review_state?: AuditorReviewState;
  auditor_decision_detail?: AuditorDecisionPayload | null;
  evidence_request_message?: string | null;
  active_evidence_request_id?: string | null;
  evidence_version?: number;
  hotel?: { _id?: string; hotel_name?: string; city?: string; state?: string; account_type?: AccountType; role?: string };
};

export type AuditorDecision = 'approve' | 'approve_corrected' | 'downgrade' | 'request_more_evidence' | 'reject';
export type AuditorReviewState = 'pending' | 'needs_evidence' | 'decided';
export type AuditorChecklist = Record<string, boolean>;

export type EvidenceRequestCategory =
  | 'wrong_hotel' | 'expired' | 'unclear_value' | 'missing_issuer'
  | 'contradiction' | 'duplicate_reused' | 'recent_bill'
  | 'third_party_proof' | 'other';
export type EvidenceRequestPriority = 'low' | 'normal' | 'high' | 'critical';
export type EvidenceRequestStatus =
  | 'open' | 'submitted' | 'under_review' | 'fulfilled'
  | 'rejected' | 'expired' | 'cancelled';

export type EvidenceSubmission = {
  submission_id: string;
  evidence_version: number;
  document_id: string;
  file_name: string;
  document_hash_short?: string | null;
  supersedes_document_id?: string | null;
  hotel_note?: string | null;
  submitted_at: string;
  late?: boolean;
  processing_status?: string;
  claim_snapshot?: Record<string, unknown>;
  comparison?: EvidenceComparison;
  flags?: string[];
};

export type EvidenceComparison = {
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  changed_fields: { field: string; before: unknown; after: unknown }[];
  points_delta: number;
  value_changed: boolean;
  document_changed: boolean;
};

export type EvidenceRequest = {
  request_id: string;
  claim_id: string;
  claim_key: string;
  indicator_id: string;
  claim_label?: string;
  hotel?: string | Hotel;
  version: number;
  supersedes_request_id?: string | null;
  superseded_by_request_id?: string | null;
  category: EvidenceRequestCategory;
  category_label?: string;
  requested_document: string;
  hotel_message: string;
  private_reason?: string;
  priority: EvidenceRequestPriority;
  deadline_days: 7 | 14 | 30;
  due_at: string;
  days_remaining?: number | null;
  overdue?: boolean;
  reminder_stage?: string | null;
  credential_hold: boolean;
  timeout_policy?: string;
  status: EvidenceRequestStatus;
  baseline_claim?: Record<string, unknown> | null;
  submissions?: EvidenceSubmission[];
  latest_comparison?: EvidenceComparison | null;
  submitted_at?: string | null;
  closed_at?: string | null;
  closure_decision?: string | null;
  audit_trail?: { event: string; at: string; status?: string; document_id?: string; evidence_version?: number }[];
  created_at?: string;
  updated_at?: string;
};

export type AppNotification = {
  notification_id: string;
  type: string;
  title: string;
  message: string;
  claim_id?: string | null;
  evidence_request_id?: string | null;
  read_at?: string | null;
  created_at?: string;
};

export type AuditorDecisionPayload = {
  decision: AuditorDecision;
  reason: string;
  checklist: AuditorChecklist;
  override_reason?: string | null;
  hotel_message?: string | null;
  corrected_value?: number | null;
  corrected_unit?: string | null;
  downgrade_multiplier?: number | null;
  request_category?: EvidenceRequestCategory;
  requested_document?: string;
  priority?: EvidenceRequestPriority;
  deadline_days?: 7 | 14 | 30;
  credential_hold?: boolean;
};

export type AuditorDecisionPreview = {
  decision: AuditorDecision;
  status: ClaimStatus;
  measurable_value?: number | null;
  measurable_unit?: string | null;
  achievement: number;
  evidence_multiplier: number;
  verified_points: number;
  points_delta: number;
  review_state: AuditorReviewState;
  score?: Score | null;
  score_delta?: { performance_score: number; trust_score: number; green_trust_index: number };
};

export type AuditorReviewHistory = {
  review_id: string;
  auditor_email?: string;
  decision: AuditorDecision;
  reason?: string;
  note?: string;
  checklist?: AuditorChecklist;
  failed_checks?: string[];
  override_reason?: string | null;
  hotel_message?: string | null;
  corrected_value?: number | null;
  corrected_unit?: string | null;
  downgrade_multiplier?: number | null;
  evidence_request_id?: string | null;
  previous_claim?: Record<string, unknown> | null;
  new_claim?: Record<string, unknown> | null;
  score_before?: Partial<Score> | null;
  score_after?: Partial<Score> | null;
  created_at?: string;
};

export type AuditorWorkspace = {
  claim: Claim;
  hotel: Hotel | null;
  checklist: { key: string; label: string }[];
  current_score: Partial<Score> | null;
  decision_previews: Record<AuditorDecision, AuditorDecisionPreview>;
  history: AuditorReviewHistory[];
  evidence_requests?: EvidenceRequest[];
  active_evidence_request?: EvidenceRequest | null;
  evidence_request_categories?: { value: EvidenceRequestCategory; label: string }[];
  evidence_request_policy?: { timeout: string; credential_hold: string };
};

export type CrossDocumentCheck = {
  id: string;
  type: string;
  code: string;
  severity: 'low' | 'medium' | 'high' | string;
  category?: string | null;
  indicator_id?: string | null;
  indicator_label?: string | null;
  documents: { document_id?: string | null; file_name?: string | null; organization?: string | null; expiry_date?: string | null; date?: string | null }[];
  files: string[];
  values: { file_name?: string | null; label?: string; value: number | string; unit: string; raw_value?: number; raw_unit?: string; period?: string | null; snippet?: string }[];
  snippets: { file_name?: string | null; snippet: string }[];
  explanation: string;
  message: string;
  auditor_action: string;
  penalty_points: number;
  scoring_policy?: string;
  cross_document: true;
};

export type ScoreFlag = {
  code: string;
  severity: string;
  message: string;
  category?: string | null;
  indicator_id?: string | null;
  explanation?: string;
  auditor_action?: string;
  files?: string[];
  values?: CrossDocumentCheck['values'];
  snippets?: CrossDocumentCheck['snippets'];
  cross_document?: boolean;
};

export type CategoryBreakdown = {
  category: string; label: string; weight: number;
  assessed_weight: number; verified_points: number;
  claims_found: number; indicators_total: number;
};

export type Score = {
  performance_score: number;
  trust_score: number;
  coverage_percent: number;
  green_trust_index: number;
  credential_level: string;
  category_breakdown: CategoryBreakdown[];
  trust_breakdown: Record<string, number>;
  flags?: ScoreFlag[];
  cross_document_checks?: CrossDocumentCheck[];
  scoring_version: string;
  analysed_at?: string;
};

export type Credential = {
  credential_id: string;
  public_slug: string;
  level: string;
  status: 'active' | 'revoked' | 'expired' | 'superseded';
  performance_score: number;
  trust_score: number;
  coverage_percent: number;
  green_trust_index: number;
  credential_hash: string;
  scoring_version: string;
  verifier?: string;
  issued_at: string;
  expires_at: string;
  chain?: { mode?: string; network?: string; contract_address?: string | null; contract_explorer_url?: string | null; tx_hash?: string; explorer_url?: string | null };
};

export type PublicProfile = {
  hotel: { name: string; type?: string | null; location?: string | null; public_slug: string };
  credential: {
    credential_id: string; level: string; status: string;
    performance_score: number; trust_score: number; coverage_percent: number;
    green_trust_index: number; credential_hash: string; scoring_version: string;
    issued_at: string; expires_at: string; last_verified_at: string;
    chain_mode?: string; network?: string; contract_address?: string | null; contract_explorer_url?: string | null; tx_hash?: string | null; explorer_url?: string | null; onchain?: { status?: string; active?: boolean; error?: string } | null;
  };
  claims: { label: string; category: string; category_label?: string; status: ClaimStatus; status_label: string; plain_language: string }[];
  disclaimer: string;
};

export const CLAIM_STATUS_LABELS: Record<ClaimStatus, string> = {
  VERIFIED: 'Verified',
  SELF_DECLARED: 'Self-declared',
  EXPIRED: 'Expired',
  CONTRADICTED: 'Contradicted',
  NOT_ENOUGH_EVIDENCE: 'Not enough evidence',
};

type MockClaimSeed = {
  id: string; category: string; categoryLabel: string; label: string;
  status: ClaimStatus; file: string; snippet: string; source: string;
  multiplier: number; max: number; achievement: number;
  value?: number; unit?: string; flags?: string[];
};

const mockClaimSeeds: MockClaimSeed[] = [
  { id: 'renewable_energy', category: 'energy', categoryLabel: 'Energy & emissions', label: 'Renewable energy use', status: 'VERIFIED', file: '01-Solar-Electricity-Invoice.pdf', snippet: 'Rooftop panels generate 62% of the electricity used by the hotel.', source: 'third_party', multiplier: 0.9, max: 8, achievement: 0.84, value: 62, unit: 'percent' },
  { id: 'energy_consumption', category: 'energy', categoryLabel: 'Energy & emissions', label: 'Energy consumption measured', status: 'VERIFIED', file: '01-Solar-Electricity-Invoice.pdf', snippet: 'Energy consumed 4200 kWh. Electricity consumption measured by meter.', source: 'third_party', multiplier: 0.9, max: 7, achievement: 1, value: 4200, unit: 'kWh' },
  { id: 'energy_efficiency', category: 'energy', categoryLabel: 'Energy & emissions', label: 'Energy efficiency measures', status: 'SELF_DECLARED', file: '01-Solar-Electricity-Invoice.pdf', snippet: 'LED lighting energy efficiency reduced demand by 32%.', source: 'third_party', multiplier: 0.7, max: 4, achievement: 1, value: 32, unit: 'percent', flags: ['AUDITOR_REVIEW'] },
  { id: 'energy_monitoring', category: 'energy', categoryLabel: 'Energy & emissions', label: 'Energy monitoring / policy', status: 'SELF_DECLARED', file: '01-Solar-Electricity-Invoice.pdf', snippet: 'Energy monitoring meter reading recorded monthly.', source: 'third_party', multiplier: 0.7, max: 3, achievement: 0.7, flags: ['AUDITOR_REVIEW'] },
  { id: 'low_carbon_transport', category: 'energy', categoryLabel: 'Energy & emissions', label: 'Low-carbon transport', status: 'VERIFIED', file: '01-Solar-Electricity-Invoice.pdf', snippet: 'EV charging for electric vehicle guests is available.', source: 'third_party', multiplier: 0.9, max: 3, achievement: 0.7 },

  { id: 'water_consumption', category: 'water', categoryLabel: 'Water', label: 'Water consumption measured', status: 'VERIFIED', file: '02-Water-Utility-Statement.pdf', snippet: 'Water consumption was 310 kilolitres this month.', source: 'third_party', multiplier: 0.9, max: 6, achievement: 1, value: 310000, unit: 'litres' },
  { id: 'water_recycling', category: 'water', categoryLabel: 'Water', label: 'Water recycling / reuse', status: 'VERIFIED', file: '02-Water-Utility-Statement.pdf', snippet: 'Greywater is treated and reused for gardens, saving 48% of fresh water.', source: 'third_party', multiplier: 0.9, max: 5, achievement: 0.86, value: 48, unit: 'percent' },
  { id: 'rainwater_harvesting', category: 'water', categoryLabel: 'Water', label: 'Rainwater harvesting', status: 'VERIFIED', file: '02-Water-Utility-Statement.pdf', snippet: 'Rainwater harvesting captures 46% of roof runoff.', source: 'third_party', multiplier: 0.9, max: 4, achievement: 0.94, value: 46, unit: 'percent' },
  { id: 'water_efficiency', category: 'water', categoryLabel: 'Water', label: 'Water-saving fixtures / linen reuse', status: 'VERIFIED', file: '02-Water-Utility-Statement.pdf', snippet: 'Low-flow water saving fixtures and towel reuse cut use by 45%.', source: 'third_party', multiplier: 0.9, max: 3, achievement: 1, value: 45, unit: 'percent' },
  { id: 'water_monitoring', category: 'water', categoryLabel: 'Water', label: 'Water monitoring', status: 'VERIFIED', file: '02-Water-Utility-Statement.pdf', snippet: 'Water meter monitoring and leak detection are in place.', source: 'third_party', multiplier: 0.9, max: 2, achievement: 0.7 },

  { id: 'waste_segregation', category: 'waste', categoryLabel: 'Waste & plastic', label: 'Waste segregation', status: 'VERIFIED', file: '03-Waste-Collection-Receipt.pdf', snippet: 'Waste segregation in separate bins reached 90%.', source: 'third_party', multiplier: 0.9, max: 5, achievement: 1, value: 90, unit: 'percent' },
  { id: 'recycling_composting', category: 'waste', categoryLabel: 'Waste & plastic', label: 'Recycling / composting', status: 'SELF_DECLARED', file: '03-Waste-Collection-Receipt.pdf', snippet: 'Recycling and composting divert 82% of waste from landfill.', source: 'third_party', multiplier: 0.7, max: 5, achievement: 1, value: 82, unit: 'percent', flags: ['AUDITOR_REVIEW'] },
  { id: 'plastic_reduction', category: 'waste', categoryLabel: 'Waste & plastic', label: 'Single-use plastic reduction', status: 'VERIFIED', file: '03-Waste-Collection-Receipt.pdf', snippet: 'Guests receive refillable glass bottles instead of disposable plastic bottles.', source: 'third_party', multiplier: 0.9, max: 5, achievement: 0.7 },
  { id: 'food_waste', category: 'waste', categoryLabel: 'Waste & plastic', label: 'Food-waste reduction', status: 'SELF_DECLARED', file: '03-Waste-Collection-Receipt.pdf', snippet: 'Food waste donation programme cut food waste by 72%.', source: 'third_party', multiplier: 0.7, max: 3, achievement: 1, value: 72, unit: 'percent', flags: ['AUDITOR_REVIEW'] },
  { id: 'safe_waste_disposal', category: 'waste', categoryLabel: 'Waste & plastic', label: 'Safe / authorised waste disposal', status: 'VERIFIED', file: '03-Waste-Collection-Receipt.pdf', snippet: 'Authorised waste disposal vendor collects hazardous waste safely.', source: 'third_party', multiplier: 0.9, max: 2, achievement: 0.7 },

  { id: 'local_sourcing', category: 'sourcing', categoryLabel: 'Food & local sourcing', label: 'Local sourcing', status: 'VERIFIED', file: '04-Local-Supplier-Invoice.pdf', snippet: 'Local sourcing from local suppliers is 82% of food purchases.', source: 'third_party', multiplier: 0.9, max: 6, achievement: 1, value: 82, unit: 'percent' },
  { id: 'certified_products', category: 'sourcing', categoryLabel: 'Food & local sourcing', label: 'Certified / responsible products', status: 'VERIFIED', file: '04-Local-Supplier-Invoice.pdf', snippet: 'Fair trade certified products are 80% with responsible sourcing.', source: 'third_party', multiplier: 0.9, max: 4, achievement: 1, value: 80, unit: 'percent' },
  { id: 'seasonal_menu', category: 'sourcing', categoryLabel: 'Food & local sourcing', label: 'Seasonal menu', status: 'VERIFIED', file: '04-Local-Supplier-Invoice.pdf', snippet: 'Seasonal menu uses seasonal produce from nearby farms.', source: 'third_party', multiplier: 0.9, max: 2, achievement: 0.7 },
  { id: 'supplier_policy', category: 'sourcing', categoryLabel: 'Food & local sourcing', label: 'Supplier policy', status: 'VERIFIED', file: '04-Local-Supplier-Invoice.pdf', snippet: 'Supplier policy and ethical sourcing code are signed.', source: 'third_party', multiplier: 0.9, max: 3, achievement: 0.7 },

  { id: 'local_employment', category: 'community', categoryLabel: 'Community & staff welfare', label: 'Local employment', status: 'VERIFIED', file: '05-Community-and-Staff-Audit-Report.pdf', snippet: 'Local employment is 85% of hotel staff.', source: 'independent', multiplier: 1, max: 4, achievement: 1, value: 85, unit: 'percent' },
  { id: 'staff_welfare', category: 'community', categoryLabel: 'Community & staff welfare', label: 'Fair wages / staff training', status: 'VERIFIED', file: '05-Community-and-Staff-Audit-Report.pdf', snippet: 'Fair wages and staff training cover 42 employees.', source: 'independent', multiplier: 1, max: 3, achievement: 0.9, value: 42, unit: 'employees' },
  { id: 'community_culture', category: 'community', categoryLabel: 'Community & staff welfare', label: 'Community & cultural support', status: 'VERIFIED', file: '05-Community-and-Staff-Audit-Report.pdf', snippet: 'Cultural heritage tours support local artisans and performers.', source: 'independent', multiplier: 1, max: 3, achievement: 0.7 },

  { id: 'sustainability_policy', category: 'management', categoryLabel: 'Sustainability management', label: 'Sustainability / environmental policy', status: 'VERIFIED', file: '06-Sustainability-Certificate-and-Policy.pdf', snippet: 'Sustainability policy and environmental policy are approved.', source: 'independent', multiplier: 1, max: 2, achievement: 0.7 },
  { id: 'legal_compliance', category: 'management', categoryLabel: 'Sustainability management', label: 'Legal compliance / licence', status: 'VERIFIED', file: '06-Sustainability-Certificate-and-Policy.pdf', snippet: 'Operating licence GT-2026-01 confirms legal compliance.', source: 'independent', multiplier: 1, max: 2, achievement: 0.7 },
  { id: 'management_training', category: 'management', categoryLabel: 'Sustainability management', label: 'Staff sustainability training', status: 'VERIFIED', file: '06-Sustainability-Certificate-and-Policy.pdf', snippet: 'Sustainability training completion is 96%.', source: 'independent', multiplier: 1, max: 2, achievement: 1, value: 96, unit: 'percent' },
  { id: 'guest_engagement', category: 'management', categoryLabel: 'Sustainability management', label: 'Guest engagement', status: 'VERIFIED', file: '06-Sustainability-Certificate-and-Policy.pdf', snippet: 'Guest engagement participation is 62%.', source: 'independent', multiplier: 1, max: 2, achievement: 0.7, value: 62, unit: 'percent' },
  { id: 'reporting_improvement', category: 'management', categoryLabel: 'Sustainability management', label: 'Reporting & improvement plan', status: 'VERIFIED', file: '06-Sustainability-Certificate-and-Policy.pdf', snippet: 'Sustainability report includes improvement plan and targets.', source: 'independent', multiplier: 1, max: 2, achievement: 0.7 },
];

const mockClaims: Claim[] = mockClaimSeeds.map((seed, index) => ({
  claim_id: `claim-demo-${index + 1}`,
  claim_key: seed.id,
  indicator_id: seed.id,
  category: seed.category,
  category_label: seed.categoryLabel,
  label: seed.label,
  status: seed.status,
  status_label: CLAIM_STATUS_LABELS[seed.status],
  evidence_file_name: seed.file,
  evidence_snippet: seed.snippet,
  source_type: seed.source,
  evidence_multiplier: seed.multiplier,
  max_points: seed.max,
  achievement: seed.achievement,
  verified_points: Math.round(seed.max * seed.achievement * seed.multiplier * 100) / 100,
  measurable_value: seed.value ?? null,
  measurable_unit: seed.unit ?? null,
  flags: seed.flags || [],
  ai_confidence: seed.status === 'VERIFIED' ? 0.9 : 0.72,
  ai_routing: seed.status === 'VERIFIED' ? 'auto_accept_candidate' : 'auditor_review',
  ai_routing_reason: seed.status === 'VERIFIED' ? 'Auto-accept safety gates passed in demo data.' : 'Routed to auditor in demo data.',
  evidence_reference: 'page 1',
  evidence_organization: 'Azure Mornings',
  evidence_issuer: seed.source === 'independent' ? 'Independent sustainability auditor' : 'Third-party supplier / utility',
  evidence_document_type: seed.file.toLowerCase().includes('certificate') ? 'certificate' : seed.file.toLowerCase().includes('invoice') ? 'invoice' : 'evidence document',
  evidence_dates: ['2026-12-01T00:00:00.000Z'],
  evidence_period: 'December 2026',
  evidence_expiry_date: seed.file.toLowerCase().includes('certificate') ? '2027-12-01T00:00:00.000Z' : null,
  evidence_document_hash_short: 'a1b2c3d4e5f6',
  evidence_extraction_confidence: 0.92,
  auditor_review_state: seed.status === 'VERIFIED' ? 'decided' : 'pending',
  ai_signals: {
    semantic_similarity: 0.48,
    classifier_probability: 0.95,
    entailment: { label: 'entailment', scores: { entailment: 0.94, neutral: 0.04, contradiction: 0.02 }, backend: 'semantic-negation-fallback' },
    embedding_backend: 'tfidf',
    classifier_version: 'claim-logreg-seed-v1',
    entailment_backend: 'semantic-negation-fallback',
    llm_provider: 'off',
    llm_status: 'off',
    source_quality: seed.source === 'independent' ? 1 : 0.9,
    extraction_confidence: 0.92,
  },
}));

const mockScore: Score = {
  performance_score: 78.18,
  trust_score: 87.5,
  coverage_percent: 100,
  green_trust_index: 80.98,
  credential_level: 'Silver',
  category_breakdown: [
    { category: 'energy', label: 'Energy & emissions', weight: 25, assessed_weight: 25, verified_points: 18.51, claims_found: 5, indicators_total: 5 },
    { category: 'water', label: 'Water', weight: 20, assessed_weight: 20, verified_points: 16.61, claims_found: 5, indicators_total: 5 },
    { category: 'waste', label: 'Waste & plastic', weight: 20, assessed_weight: 20, verified_points: 14.51, claims_found: 5, indicators_total: 5 },
    { category: 'sourcing', label: 'Food & local sourcing', weight: 15, assessed_weight: 15, verified_points: 12.15, claims_found: 4, indicators_total: 4 },
    { category: 'community', label: 'Community & staff welfare', weight: 10, assessed_weight: 10, verified_points: 8.8, claims_found: 3, indicators_total: 3 },
    { category: 'management', label: 'Sustainability management', weight: 10, assessed_weight: 10, verified_points: 7.6, claims_found: 5, indicators_total: 5 },
  ],
  trust_breakdown: { completeness: 25, source_independence: 22.5, recency: 20, consistency: 20, auditor_verification: 0 },
  flags: [],
  cross_document_checks: [],
  scoring_version: 'greentrust-scoring-v3',
};

export function getMockPhase2(): { claims: Claim[]; score: Score; credential: Credential } {
  const issued = new Date();
  const expires = new Date(Date.now() + 182 * 86400000);
  return {
    claims: mockClaims,
    score: mockScore,
    credential: {
      credential_id: 'cred-demo-azure-mornings',
      public_slug: 'azure-mornings-demo',
      level: 'Silver',
      status: 'active',
      performance_score: 78.18,
      trust_score: 87.5,
      coverage_percent: 100,
      green_trust_index: 80.98,
      credential_hash: '9f2c1a4b6d8e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b',
      scoring_version: 'greentrust-scoring-v3',
      verifier: 'demo-auditor@greentrust.local',
      issued_at: issued.toISOString(),
      expires_at: expires.toISOString(),
      chain: { mode: 'local-mock', network: 'local-mock', tx_hash: '0xdemo-local-mock-transaction' },
    },
  };
}

export function getMockPublicProfile(slug: string): PublicProfile {
  const { claims, credential } = getMockPhase2();
  return {
    hotel: { name: 'Azure Mornings', type: 'Eco Lodge', location: 'Kochi, Kerala, India', public_slug: slug },
    credential: {
      credential_id: credential.credential_id,
      level: credential.level,
      status: credential.status,
      performance_score: credential.performance_score,
      trust_score: credential.trust_score,
      coverage_percent: credential.coverage_percent,
      green_trust_index: credential.green_trust_index,
      credential_hash: credential.credential_hash,
      scoring_version: credential.scoring_version,
      issued_at: credential.issued_at,
      expires_at: credential.expires_at,
      last_verified_at: credential.issued_at,
      chain_mode: 'local-mock (demo)',
      tx_hash: credential.chain?.tx_hash,
    },
    claims: claims.map((claim) => ({
      label: claim.label,
      category: claim.category,
      category_label: claim.category_label,
      status: claim.status,
      status_label: CLAIM_STATUS_LABELS[claim.status],
      plain_language: claim.status === 'VERIFIED'
        ? `${claim.label}: checked against supporting evidence.`
        : claim.status === 'EXPIRED'
          ? `${claim.label}: evidence is old or expired and needs renewal.`
          : `${claim.label}: stated by the hotel; independent proof is limited.`,
    })),
    disclaimer: 'GreenTrust is an evidence-based trust profile, not an official GSTC or government certification.',
  };
}

export async function analyseHotel(hotelId: string): Promise<{ claims: Claim[]; score: Score; flags: ScoreFlag[]; cross_document_checks?: CrossDocumentCheck[]; mismatches?: CrossDocumentCheck[] }> {
  return apiFetch(`/hotels/${hotelId}/analyse`, { method: 'POST' });
}

export async function fetchClaims(hotelId: string): Promise<Claim[]> {
  const data = await apiFetch<{ claims: Claim[] }>(`/hotels/${hotelId}/claims`);
  return data.claims;
}

export async function fetchScore(hotelId: string): Promise<{ score: Score | null; credential: Credential | null }> {
  return apiFetch(`/hotels/${hotelId}/score`);
}

export type AuditorHotelRow = {
  hotel: Hotel;
  score: Score | null;
  credential: Credential | null;
  pending_claims: number;
  total_claims: number;
  open_evidence_requests?: number;
  blocking_evidence_requests?: number;
};

export async function fetchAuditorHotels(): Promise<AuditorHotelRow[]> {
  const data = await apiFetch<{ hotels: AuditorHotelRow[] }>('/auditor/hotels');
  return data.hotels;
}

export async function fetchAuditorQueue(state: AuditorReviewState | 'all' = 'all'): Promise<Claim[]> {
  const data = await apiFetch<{ claims: Claim[] }>(`/auditor/queue?state=${encodeURIComponent(state)}`);
  return data.claims;
}

export async function fetchAuditorWorkspace(claimId: string): Promise<AuditorWorkspace> {
  return apiFetch(`/auditor/claims/${encodeURIComponent(claimId)}/workspace`);
}

export async function reviewClaim(claimId: string, payload: AuditorDecisionPayload): Promise<{ claim: Claim; score: Score; flags: ScoreFlag[]; cross_document_checks?: CrossDocumentCheck[]; mismatches?: CrossDocumentCheck[]; review: AuditorReviewHistory; history: AuditorReviewHistory[]; evidence_request?: EvidenceRequest | null; evidence_requests?: EvidenceRequest[] }> {
  return apiFetch(`/claims/${claimId}/review`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function fetchHotelEvidenceRequests(): Promise<EvidenceRequest[]> {
  const data = await apiFetch<{ requests: EvidenceRequest[] }>('/hotel/evidence-requests');
  return data.requests;
}

export async function uploadEvidenceForRequest(
  requestId: string,
  file: File,
  hotelNote: string,
): Promise<{ request: EvidenceRequest; claim: Claim; score: Score; message: string }> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('hotel_note', hotelNote);
  return apiFetch(`/evidence-requests/${encodeURIComponent(requestId)}/upload`, {
    method: 'POST',
    body: formData,
  });
}

export async function fetchNotifications(): Promise<{ notifications: AppNotification[]; unread_count: number }> {
  return apiFetch('/notifications');
}

export async function markNotificationRead(notificationId: string): Promise<void> {
  await apiFetch(`/notifications/${encodeURIComponent(notificationId)}/read`, { method: 'POST' });
}

export async function markAllNotificationsRead(): Promise<void> {
  await apiFetch('/notifications/read-all', { method: 'POST' });
}

export async function issueCredential(hotelId: string): Promise<{ credential: Credential; verify_url: string; provisional?: boolean; credential_hold_warning?: string | null; open_evidence_requests?: EvidenceRequest[] }> {
  return apiFetch(`/hotels/${hotelId}/credentials/issue`, { method: 'POST' });
}

export async function revokeCredential(credentialId: string): Promise<{ credential: Credential }> {
  return apiFetch(`/credentials/${credentialId}/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason: 'Revoked from GreenTrust dashboard' }),
  });
}

export async function fetchPublicProfile(slug: string): Promise<PublicProfile> {
  const res = await fetch(`${API_BASE}/public/verify/${encodeURIComponent(slug)}`);
  if (!res.ok) throw new Error(`API ${res.status}`);
  return res.json() as Promise<PublicProfile>;
}
