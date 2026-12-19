import mongoose from 'mongoose';

const HotelSchema = new mongoose.Schema({
  hotel_name: { type: String, required: true, trim: true },
  registration_number: { type: String, required: true, trim: true, unique: true, index: true },
  hotel_type: { type: String, trim: true },
  number_of_rooms: { type: Number, min: 0 },
  street_address: { type: String, trim: true },
  city: { type: String, trim: true },
  state: { type: String, trim: true },
  pin_zip: { type: String, trim: true },
  country: { type: String, trim: true },
  contact_person: { type: String, trim: true },
  phone: { type: String, trim: true },
  location: { type: String, trim: true },
  contact: { type: String, trim: true },
  email: { type: String, required: true, lowercase: true, trim: true, unique: true, index: true },
  password_hash: { type: String, required: true, select: false },
  // Hotels and auditors are separate account types. Public hotel
  // registration can never choose a role; auditor registration requires
  // the server-side AUDITOR_REGISTRATION_CODE invite code.
  account_type: { type: String, enum: ['hotel', 'auditor'], default: 'hotel', index: true },
  role: { type: String, enum: ['hotel', 'auditor', 'admin'], default: 'hotel', index: true },
  public_slug: { type: String, trim: true, lowercase: true, unique: true, sparse: true, index: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

const EvidencePackageSchema = new mongoose.Schema({
  package_id: { type: String, required: true, unique: true, index: true },
  hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true, index: true },
  package_type: {
    type: String,
    required: true,
    enum: ['Sustainability & Legal', 'Energy & Water', 'Waste Management', 'Environmental Practices'],
    index: true,
  },
  status: { type: String, enum: ['Pending', 'Submitted', 'Processing'], default: 'Pending' },
  submitted_at: { type: Date },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

const DocumentSchema = new mongoose.Schema({
  document_id: { type: String, required: true, unique: true, index: true },
  package: { type: mongoose.Schema.Types.ObjectId, ref: 'EvidencePackage', index: true },
  hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true, index: true },
  file_name: { type: String, required: true },
  file_type: { type: String, required: true, enum: ['pdf', 'docx', 'png', 'jpg'] },
  file_path: { type: String, required: true },
  file_size: { type: Number },
  document_hash: { type: String },
  status: {
    type: String,
    enum: ['UPLOADED', 'PROCESSING', 'PROCESSED', 'FAILED'],
    default: 'UPLOADED',
    index: true,
  },
  error_message: { type: String },
  evidence_request_id: { type: String, index: true },
  evidence_claim_id: { type: String, index: true },
  evidence_version: { type: Number },
  supersedes_document_id: { type: String },
  hotel_note: { type: String, maxlength: 1000 },
  uploaded_at: { type: Date, default: Date.now },
  processed_at: { type: Date },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

const ExtractedDataSchema = new mongoose.Schema({
  extraction_id: { type: String, required: true, unique: true, index: true },
  document: { type: mongoose.Schema.Types.ObjectId, ref: 'Document', required: true, index: true },
  extracted_text: { type: String },
  structured_data: { type: mongoose.Schema.Types.Mixed },
  confidence: { type: Number, default: 0 },
  metadata: { type: mongoose.Schema.Types.Mixed },
  processed_at: { type: Date, default: Date.now },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

// ---------- Phase 2: claims, scores, auditor reviews, credentials ----------

const ClaimSchema = new mongoose.Schema({
  claim_id: { type: String, required: true, unique: true, index: true },
  hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true, index: true },
  claim_key: { type: String, required: true, index: true },
  indicator_id: { type: String, required: true },
  category: { type: String, required: true, enum: ['energy', 'water', 'waste', 'sourcing', 'community', 'management'], index: true },
  category_label: { type: String },
  label: { type: String, required: true },
  claim_text: { type: String },
  status: {
    type: String,
    enum: ['VERIFIED', 'SELF_DECLARED', 'EXPIRED', 'CONTRADICTED', 'NOT_ENOUGH_EVIDENCE'],
    default: 'NOT_ENOUGH_EVIDENCE',
    index: true,
  },
  evidence_document_id: { type: String },
  evidence_file_name: { type: String },
  evidence_snippet: { type: String },
  source_type: { type: String, enum: ['independent', 'auditor', 'third_party', 'hotel_record', 'self_declared'], default: 'self_declared' },
  evidence_multiplier: { type: Number, default: 0.4 },
  achievement: { type: Number, default: 0 },
  max_points: { type: Number, default: 0 },
  verified_points: { type: Number, default: 0 },
  measurable: { type: Boolean, default: false },
  measurable_value: { type: Number },
  measurable_unit: { type: String },
  evidence_reference: { type: String },
  evidence_age_days: { type: Number },
  evidence_organization: { type: String },
  evidence_issuer: { type: String },
  evidence_document_type: { type: String },
  evidence_document_title: { type: String },
  evidence_dates: [{ type: String }],
  evidence_period: { type: String },
  evidence_expiry_date: { type: String },
  evidence_document_hash_short: { type: String },
  evidence_uploaded_at: { type: Date },
  evidence_extraction_confidence: { type: Number },
  // Hybrid AI signals (confidence, semantic/classifier/entailment, backend).
  ai_confidence: { type: Number },
  ai_routing: { type: String, enum: ['auto_accept_candidate', 'auditor_review', 'insufficient_evidence', 'legacy_keyword_fallback'], index: true },
  ai_routing_reason: { type: String },
  ai_signals: { type: mongoose.Schema.Types.Mixed, default: null },
  flags: [{ type: String }],
  cross_document_mismatch: { type: Boolean, default: false, index: true },
  cross_document_checks: { type: mongoose.Schema.Types.Mixed, default: [] },
  auditor_reviewed: { type: Boolean, default: false },
  auditor_decision: { type: String, enum: ['approve', 'approve_corrected', 'reject', 'downgrade', 'request_more_evidence', null], default: null },
  auditor_review_state: { type: String, enum: ['pending', 'needs_evidence', 'decided'], default: 'pending', index: true },
  auditor_decision_detail: { type: mongoose.Schema.Types.Mixed, default: null },
  evidence_request_message: { type: String, maxlength: 1000 },
  active_evidence_request_id: { type: String, index: true },
  evidence_version: { type: Number, default: 1 },
  active: { type: Boolean, default: true, index: true },
  scoring_version: { type: String },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });
ClaimSchema.index({ hotel: 1, claim_key: 1 }, { unique: true });

const ScoreSnapshotSchema = new mongoose.Schema({
  snapshot_id: { type: String, required: true, unique: true, index: true },
  hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true, index: true },
  performance_score: { type: Number, required: true },
  trust_score: { type: Number, required: true },
  coverage_percent: { type: Number, required: true },
  green_trust_index: { type: Number, required: true },
  credential_level: { type: String, required: true },
  category_breakdown: { type: mongoose.Schema.Types.Mixed, default: [] },
  trust_breakdown: { type: mongoose.Schema.Types.Mixed, default: {} },
  flags: { type: mongoose.Schema.Types.Mixed, default: [] },
  cross_document_checks: { type: mongoose.Schema.Types.Mixed, default: [] },
  scoring_version: { type: String, required: true },
  analysed_at: { type: Date, default: Date.now },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

const AuditorReviewSchema = new mongoose.Schema({
  review_id: { type: String, required: true, unique: true, index: true },
  claim: { type: mongoose.Schema.Types.ObjectId, ref: 'Claim', required: true, index: true },
  hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true, index: true },
  auditor: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true },
  auditor_email: { type: String },
  decision: { type: String, enum: ['approve', 'approve_corrected', 'reject', 'downgrade', 'request_more_evidence'], required: true },
  note: { type: String, maxlength: 1000 },
  reason: { type: String, maxlength: 1000 },
  checklist: { type: mongoose.Schema.Types.Mixed, default: {} },
  failed_checks: [{ type: String }],
  override_reason: { type: String, maxlength: 1000 },
  hotel_message: { type: String, maxlength: 1000 },
  corrected_value: { type: Number },
  corrected_unit: { type: String },
  downgrade_multiplier: { type: Number },
  evidence_request_id: { type: String, index: true },
  previous_claim: { type: mongoose.Schema.Types.Mixed, default: null },
  new_claim: { type: mongoose.Schema.Types.Mixed, default: null },
  score_before: { type: mongoose.Schema.Types.Mixed, default: null },
  score_after: { type: mongoose.Schema.Types.Mixed, default: null },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

const CredentialSchema = new mongoose.Schema({
  credential_id: { type: String, required: true, unique: true, index: true },
  hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true, index: true },
  public_slug: { type: String, required: true, index: true },
  score_snapshot: { type: mongoose.Schema.Types.ObjectId, ref: 'ScoreSnapshot' },
  level: { type: String, required: true },
  performance_score: { type: Number, required: true },
  trust_score: { type: Number, required: true },
  coverage_percent: { type: Number, required: true },
  green_trust_index: { type: Number, required: true },
  // SHA-256 of canonical credential JSON. Full documents never go on-chain.
  credential_hash: { type: String, required: true, index: true },
  scoring_version: { type: String, required: true },
  verifier: { type: String },
  status: { type: String, enum: ['active', 'revoked', 'expired', 'superseded'], default: 'active', index: true },
  issued_at: { type: Date, default: Date.now },
  expires_at: { type: Date, required: true },
  revoked_at: { type: Date },
  revoke_reason: { type: String, maxlength: 500 },
  superseded_by: { type: String },
  chain: { type: mongoose.Schema.Types.Mixed, default: {} },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });


const EvidenceRequestSchema = new mongoose.Schema({
  request_id: { type: String, required: true, unique: true, index: true },
  claim: { type: mongoose.Schema.Types.ObjectId, ref: 'Claim', required: true, index: true },
  claim_id: { type: String, required: true, index: true },
  claim_key: { type: String, required: true, index: true },
  indicator_id: { type: String, required: true, index: true },
  claim_label: { type: String },
  hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true, index: true },
  auditor: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true, index: true },
  auditor_email: { type: String },
  version: { type: Number, required: true, default: 1 },
  supersedes_request_id: { type: String, index: true },
  superseded_by_request_id: { type: String, index: true },
  category: {
    type: String,
    required: true,
    enum: ['wrong_hotel', 'expired', 'unclear_value', 'missing_issuer', 'contradiction', 'duplicate_reused', 'recent_bill', 'third_party_proof', 'other'],
    index: true,
  },
  category_label: { type: String },
  requested_document: { type: String, required: true, maxlength: 500 },
  hotel_message: { type: String, required: true, maxlength: 1000 },
  private_reason: { type: String, required: true, maxlength: 1000 },
  checklist: { type: mongoose.Schema.Types.Mixed, default: {} },
  failed_checks: [{ type: String }],
  priority: { type: String, enum: ['low', 'normal', 'high', 'critical'], default: 'normal', index: true },
  deadline_days: { type: Number, enum: [7, 14, 30], default: 14 },
  due_at: { type: Date, required: true, index: true },
  credential_hold: { type: Boolean, default: false, index: true },
  timeout_policy: { type: String, default: 'auditor_decision_required' },
  status: {
    type: String,
    enum: ['open', 'submitted', 'under_review', 'fulfilled', 'rejected', 'expired', 'cancelled'],
    default: 'open',
    index: true,
  },
  baseline_claim: { type: mongoose.Schema.Types.Mixed, default: null },
  baseline_score: { type: mongoose.Schema.Types.Mixed, default: null },
  submissions: { type: [mongoose.Schema.Types.Mixed], default: [] },
  latest_comparison: { type: mongoose.Schema.Types.Mixed, default: null },
  submitted_at: { type: Date },
  under_review_at: { type: Date },
  closed_at: { type: Date },
  closed_by: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel' },
  closure_decision: { type: String },
  closure_reason: { type: String, maxlength: 1000 },
  expired_at: { type: Date },
  reminder_history: { type: [mongoose.Schema.Types.Mixed], default: [] },
  audit_trail: { type: [mongoose.Schema.Types.Mixed], default: [] },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });
EvidenceRequestSchema.index({ hotel: 1, status: 1, due_at: 1 });
EvidenceRequestSchema.index({ claim: 1, version: -1 });

const NotificationSchema = new mongoose.Schema({
  notification_id: { type: String, required: true, unique: true, index: true },
  recipient: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true, index: true },
  recipient_type: { type: String, enum: ['hotel', 'auditor'], required: true, index: true },
  type: { type: String, required: true, index: true },
  title: { type: String, required: true, maxlength: 200 },
  message: { type: String, required: true, maxlength: 1000 },
  hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', index: true },
  claim_id: { type: String, index: true },
  evidence_request_id: { type: String, index: true },
  dedupe_key: { type: String, unique: true, sparse: true, index: true },
  read_at: { type: Date },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });
NotificationSchema.index({ recipient: 1, read_at: 1, created_at: -1 });

export const Hotel = mongoose.model('Hotel', HotelSchema);
export const EvidencePackage = mongoose.model('EvidencePackage', EvidencePackageSchema);
export const Document = mongoose.model('Document', DocumentSchema);
export const ExtractedData = mongoose.model('ExtractedData', ExtractedDataSchema);
export const Claim = mongoose.model('Claim', ClaimSchema);
export const ScoreSnapshot = mongoose.model('ScoreSnapshot', ScoreSnapshotSchema);
export const AuditorReview = mongoose.model('AuditorReview', AuditorReviewSchema);
export const Credential = mongoose.model('Credential', CredentialSchema);
export const EvidenceRequest = mongoose.model('EvidenceRequest', EvidenceRequestSchema);
export const Notification = mongoose.model('Notification', NotificationSchema);
