export type DocStatus = 'Processed' | 'Processing' | 'Failed';

export type View = 'dashboard' | 'packages' | 'upload' | 'documents' | 'profile' | 'score' | 'claims' | 'auditor' | 'auditor-hotels' | 'credential';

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
  auditor_reviewed?: boolean;
  auditor_decision?: 'approve' | 'reject' | 'downgrade' | null;
  hotel?: { _id?: string; hotel_name?: string; city?: string; state?: string; account_type?: AccountType; role?: string };
};

export type ScoreFlag = { code: string; severity: string; message: string; category?: string };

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
  chain?: { mode?: string; network?: string; tx_hash?: string };
};

export type PublicProfile = {
  hotel: { name: string; type?: string | null; location?: string | null; public_slug: string };
  credential: {
    credential_id: string; level: string; status: string;
    performance_score: number; trust_score: number; coverage_percent: number;
    green_trust_index: number; credential_hash: string; scoring_version: string;
    issued_at: string; expires_at: string; last_verified_at: string;
    chain_mode?: string; tx_hash?: string | null;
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

const mockClaims: Claim[] = [
  { claim_id: 'claim-demo-1', claim_key: 'renewable_energy', indicator_id: 'renewable_energy', category: 'energy', category_label: 'Energy & emissions', label: 'Renewable energy use', status: 'VERIFIED', evidence_file_name: 'Electricity and Solar Invoice.pdf', evidence_snippet: 'Solar renewable energy supplied 62% of power.', source_type: 'third_party', evidence_multiplier: 0.9, max_points: 8, verified_points: 6.05, achievement: 0.84, flags: [], ai_confidence: 0.88, ai_routing: 'auto_accept_candidate', evidence_reference: 'page 1, line 4', measurable_value: 62, measurable_unit: 'percent', ai_signals: { semantic_similarity: 0.46, classifier_probability: 0.94, entailment: { label: 'entailment', scores: { entailment: 0.91, neutral: 0.06, contradiction: 0.03 }, backend: 'semantic-negation-fallback' }, embedding_backend: 'tfidf', classifier_version: 'claim-logreg-seed-v1', entailment_backend: 'semantic-negation-fallback', llm_provider: 'off', llm_status: 'off' } },
  { claim_id: 'claim-demo-2', claim_key: 'water_recycling', indicator_id: 'water_recycling', category: 'water', category_label: 'Water', label: 'Water recycling / reuse', status: 'VERIFIED', evidence_file_name: 'Water Utility Statement.pdf', evidence_snippet: 'Wastewater treatment and water reuse recycle 48%.', source_type: 'third_party', evidence_multiplier: 0.9, max_points: 5, verified_points: 3.87, achievement: 0.86, flags: [], ai_confidence: 0.86, ai_routing: 'auto_accept_candidate', evidence_reference: 'page 2, line 9', measurable_value: 48, measurable_unit: 'percent', ai_signals: { semantic_similarity: 0.51, classifier_probability: 0.96, entailment: { label: 'entailment', scores: { entailment: 0.9, neutral: 0.07, contradiction: 0.03 }, backend: 'semantic-negation-fallback' }, embedding_backend: 'tfidf', classifier_version: 'claim-logreg-seed-v1', entailment_backend: 'semantic-negation-fallback', llm_provider: 'off', llm_status: 'off' } },
  { claim_id: 'claim-demo-3', claim_key: 'plastic_reduction', indicator_id: 'plastic_reduction', category: 'waste', category_label: 'Waste & plastic', label: 'Single-use plastic reduction', status: 'SELF_DECLARED', evidence_file_name: 'Environmental Policy.docx', evidence_snippet: 'Plastic-free rooms stated in policy.', source_type: 'self_declared', evidence_multiplier: 0.4, max_points: 5, verified_points: 1.4, achievement: 0.7, flags: ['VAGUE_CLAIM', 'AUDITOR_REVIEW'], ai_confidence: 0.58, ai_routing: 'auditor_review', evidence_reference: 'page 3, line 12', ai_signals: { semantic_similarity: 0.24, classifier_probability: 0.71, entailment: { label: 'neutral', scores: { entailment: 0.42, neutral: 0.53, contradiction: 0.05 }, backend: 'semantic-negation-fallback' }, embedding_backend: 'tfidf', classifier_version: 'claim-logreg-seed-v1', entailment_backend: 'semantic-negation-fallback', llm_provider: 'off', llm_status: 'off' } },
  { claim_id: 'claim-demo-4', claim_key: 'local_sourcing', indicator_id: 'local_sourcing', category: 'sourcing', category_label: 'Food & local sourcing', label: 'Local sourcing', status: 'VERIFIED', evidence_file_name: 'Local Supplier Invoice.pdf', evidence_snippet: 'Local sourcing from local suppliers is 68%.', source_type: 'third_party', evidence_multiplier: 0.9, max_points: 6, verified_points: 5.02, achievement: 0.93, flags: [], ai_confidence: 0.84, ai_routing: 'auto_accept_candidate', evidence_reference: 'page 1, line 7', measurable_value: 68, measurable_unit: 'percent', ai_signals: { semantic_similarity: 0.44, classifier_probability: 0.92, entailment: { label: 'entailment', scores: { entailment: 0.89, neutral: 0.08, contradiction: 0.03 }, backend: 'semantic-negation-fallback' }, embedding_backend: 'tfidf', classifier_version: 'claim-logreg-seed-v1', entailment_backend: 'semantic-negation-fallback', llm_provider: 'off', llm_status: 'off' } },
  { claim_id: 'claim-demo-5', claim_key: 'legal_compliance', indicator_id: 'legal_compliance', category: 'management', category_label: 'Sustainability management', label: 'Legal compliance / licence', status: 'EXPIRED', evidence_file_name: 'Operating License 2024.pdf', evidence_snippet: 'Licence valid until 2024-12-31.', source_type: 'independent', evidence_multiplier: 0.2, max_points: 2, verified_points: 0.4, flags: ['EXPIRED_EVIDENCE', 'AUDITOR_REVIEW'], ai_confidence: 0.81, ai_routing: 'auditor_review', evidence_reference: 'page 1, line 3', ai_signals: { semantic_similarity: 0.39, classifier_probability: 0.9, entailment: { label: 'entailment', scores: { entailment: 0.84, neutral: 0.11, contradiction: 0.05 }, backend: 'semantic-negation-fallback' }, embedding_backend: 'tfidf', classifier_version: 'claim-logreg-seed-v1', entailment_backend: 'semantic-negation-fallback', llm_provider: 'off', llm_status: 'off' } },
];

const mockScore: Score = {
  performance_score: 72,
  trust_score: 80,
  coverage_percent: 88,
  green_trust_index: 74.4,
  credential_level: 'Silver',
  category_breakdown: [
    { category: 'energy', label: 'Energy & emissions', weight: 25, assessed_weight: 25, verified_points: 18, claims_found: 5, indicators_total: 5 },
    { category: 'water', label: 'Water', weight: 20, assessed_weight: 20, verified_points: 14, claims_found: 5, indicators_total: 5 },
    { category: 'waste', label: 'Waste & plastic', weight: 20, assessed_weight: 15, verified_points: 16, claims_found: 4, indicators_total: 5 },
    { category: 'sourcing', label: 'Food & local sourcing', weight: 15, assessed_weight: 13, verified_points: 9, claims_found: 3, indicators_total: 4 },
    { category: 'community', label: 'Community & staff welfare', weight: 10, assessed_weight: 7, verified_points: 7, claims_found: 2, indicators_total: 3 },
    { category: 'management', label: 'Sustainability management', weight: 10, assessed_weight: 8, verified_points: 8, claims_found: 4, indicators_total: 5 },
  ],
  trust_breakdown: { completeness: 22, source_independence: 20, recency: 16, consistency: 14, auditor_verification: 8 },
  flags: [
    { code: 'EXPIRED_EVIDENCE', severity: 'major', message: 'Operating licence evidence is expired and needs renewal.' },
    { code: 'VAGUE_CLAIM', severity: 'minor', message: 'Plastic-free claim has no measurable value yet.' },
  ],
  scoring_version: 'greentrust-scoring-v2',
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
      performance_score: 72,
      trust_score: 80,
      coverage_percent: 88,
      green_trust_index: 74.4,
      credential_hash: '9f2c1a4b6d8e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b',
      scoring_version: 'greentrust-scoring-v2',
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

export async function analyseHotel(hotelId: string): Promise<{ claims: Claim[]; score: Score; flags: ScoreFlag[] }> {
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
};

export async function fetchAuditorHotels(): Promise<AuditorHotelRow[]> {
  const data = await apiFetch<{ hotels: AuditorHotelRow[] }>('/auditor/hotels');
  return data.hotels;
}

export async function fetchAuditorQueue(): Promise<Claim[]> {
  const data = await apiFetch<{ claims: Claim[] }>('/auditor/queue');
  return data.claims;
}

export async function reviewClaim(claimId: string, decision: 'approve' | 'reject' | 'downgrade'): Promise<{ claim: Claim; score: Score; flags: ScoreFlag[] }> {
  return apiFetch(`/claims/${claimId}/review`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision }),
  });
}

export async function issueCredential(hotelId: string): Promise<{ credential: Credential; verify_url: string }> {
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
