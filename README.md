# GreenTrust — Sustainable Tourism Verification System

**Phase 1: Evidence Ingestion & Preprocessing · Phase 2: Claim Verification, Scoring, Auditor Review & Credential**

GreenTrust takes hotel sustainability documents (PDF, DOCX, PNG, JPG), extracts and structures their text, checks each sustainability claim against its evidence, flags greenwashing risks, calculates two explainable scores, lets an auditor review doubtful claims, and issues an expiring, revocable credential that guests can verify by scanning a QR code.

> Uniqueness: **two scores, not one** — Sustainability Performance (how green?) + Evidence Trust (how good is the proof?) — with claim-by-claim statuses (Verified / Self-declared / Expired / Contradicted / Not enough evidence). Blockchain prevents tampering after submission; GreenTrust checks whether the submitted evidence deserved trust in the first place.

---

## Architecture

```
Frontend (React + Vite + Tailwind)
        ↓  HTTP
Backend (Node.js + Express + Multer)
        ↓  HTTP (multipart)
Processor (Python + FastAPI + PyMuPDF + Tesseract + hybrid AI)
        ↓
MongoDB Atlas (Mongoose models)
        ↑
Frontend dashboard reads results
```

### Processing flow

```
UPLOADED → PROCESSING → PROCESSED
                     ↘ FAILED (with error message)
```

1. Validate file (type + 20 MB max)
2. Save file to disk
3. Create document record in MongoDB
4. Set status = PROCESSING
5. Send file to FastAPI processor
6. Extract text (mixed PDFs: PyMuPDF digital text/tables plus Tesseract OCR for scanned pages and embedded scanned images; python-docx for DOCX paragraphs/tables)
7. Clean text (whitespace, line breaks, noise)
8. Extract metadata (file type, pages, words, lines, dates, method, timestamp)
9. Generate structured JSON (document info, summary, key excerpts, relevant terms, metadata)
10. Run hybrid AI analysis (semantic retrieval + ML claim classifier + entailment + anomaly flags)
11. Generate SHA-256 hash
12. Save extracted data and `structured_data.ai_analysis` to MongoDB
13. Set status = PROCESSED
14. Display results in dashboard

---

## Project structure

```
├── src/                    # Frontend (React + Vite + Tailwind)
│   ├── App.tsx             # Dashboard, upload, documents, details
│   ├── api.ts              # API client (backend calls + mock fallback)
│   └── index.css           # GreenTrust design system
├── backend/                # Express API
│   ├── src/
│   │   ├── index.js        # Routes & server
│   │   ├── config.js       # Env config & Mongo connection
│   │   ├── models.js       # Mongoose models
│   │   └── processor.js    # FastAPI integration & pipeline
│   ├── package.json
│   └── .env.example
└── processor/              # FastAPI document processor + hybrid AI
    ├── app.py              # Extraction endpoints
    ├── ai_engine.py        # Semantic retrieval, ML classifier, entailment, anomalies
    ├── data/               # Curated seed training examples
    ├── tests/              # AI unit tests
    ├── requirements.txt    # Core deps incl. scikit-learn
    └── requirements-ai.txt # Optional sentence-transformers / NLI models
```

---

## Prerequisites

- Node.js 18+
- Python 3.10+
- Tesseract OCR (system package)
- MongoDB Atlas cluster (connection string)

### Install Tesseract

**macOS:** `brew install tesseract`
**Ubuntu/Debian:** `sudo apt-get install tesseract-ocr`
**Windows:** Download from https://github.com/UB-Mannheim/tesseract/wiki

---

## Setup & Run

### 1. Frontend

```bash
npm install
cp .env.example .env
npm run dev
```

The dashboard runs on http://localhost:5173. It automatically detects whether the backend is running — a "Live" badge in the header means the frontend is connected to your real API; a "Demo" badge means it's using mock data. The Vite dev server proxies `/api` requests to the backend at `VITE_BACKEND_URL` (default http://localhost:4000).

### 2. Backend

```bash
cd backend
npm install
cp .env.example .env
# Edit .env and set MONGODB_URI to your MongoDB Atlas connection string
npm run dev
```

The API runs on http://localhost:4000.

Required environment variables:

| Variable | Description |
|---|---|
| `MONGODB_URI` | MongoDB Atlas connection string |
| `PORT` | Express port (default 4000) |
| `PROCESSOR_URL` | FastAPI processor URL (default http://localhost:8000) |
| `FRONTEND_URL` | Frontend origin for CORS (default http://localhost:5173) |
| `UPLOAD_DIR` | Upload directory (default uploads) |
| `MAX_FILE_SIZE_MB` | Max upload size (default 20) |

### 3. Processor

```bash
cd processor
py -3.12 --version
py -3.12 -m venv venv
venv\Scripts\activate
python -m pip install --upgrade pip
pip install -r requirements.txt
uvicorn app:app --reload --port 8000

to run evaluation
cd evaluation
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
python build_ground_truth.py
python evaluate.py
```

The processor runs on http://localhost:8000.

---

to run evaluation
cd evaluation
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt

## API Endpoints

| Method | Route | Description |
|---|---|---|
| GET | `/api/health` | Service health check |
| POST | `/api/auth/register` | Register hotel account, or auditor account with invite code |
| POST | `/api/auth/login` | Hotel/auditor login |
| GET | `/api/hotels/:hotelId` | Get own hotel details (auth) |
| POST | `/api/documents/upload` | Upload & start processing a document |
| GET | `/api/documents/:id` | Get document with extracted data |
| GET | `/api/hotels/:hotelId/documents` | List documents for a hotel |
| GET | `/api/packages/:hotelId` | List evidence packages for a hotel |

### Upload example

```bash
# Register/login in the frontend first, then upload with the JWT:
curl -X POST http://localhost:4000/api/documents/upload \
  -H "Authorization: Bearer <JWT>" \
  -F "package_type=Energy & Water" \
  -F "file=@water-bill.pdf"
```

---

## Evidence Packages

1. **Sustainability & Legal** — policies, licenses, sustainability commitments
2. **Energy & Water** — utility statements, resource consumption
3. **Waste Management** — collection records, waste reduction plans
4. **Environmental Practices** — biodiversity and conservation evidence

---

## Testing the Pipeline

1. Start all three services (frontend, backend, processor)
2. Register or log in as a hotel in the frontend
3. Upload each file type through the dashboard or API:
   - A water-bill PDF (text-based)
   - A PNG/JPG scanned document (OCR)
   - A DOCX policy document
4. Open the document in the dashboard to verify:
   - Extracted text is visible
   - Structured JSON is displayed
   - Metadata (pages, words, dates, method) is shown
   - SHA-256 hash is present

The frontend falls back to mock data when the backend is offline, so the dashboard is always explorable.

---

## Tech Stack

- **Frontend:** React + Vite + Tailwind CSS + Lucide icons
- **Backend:** Node.js + Express + Multer + Mongoose
- **Processor:** Python + FastAPI + PyMuPDF + python-docx + Tesseract
- **Database:** MongoDB Atlas
- **Hashing:** SHA-256

---

---

## Phase 2: Verification, Scoring, Auditor & Credential

### How it works

```
Processed documents (Phase 1)
  → hybrid AI claim extraction (semantic retrieval + ML classifier + entailment)
  → confidence routing (auto-accept candidate / auditor review / insufficient)
  → anti-greenwashing flags
  → cross-document mismatch / consistency checks
  → two scores + coverage (versioned rules: greentrust-scoring-v3)
  → auditor decision workspace (evidence + checklist + reasoned decision)
  → structured evidence-request lifecycle when proof is insufficient
  → credential issued (canonical JSON SHA-256 hash; local-mock chain by default)
  → guest scans QR → /verify/:slug public page in plain language
```

Claim statuses: `VERIFIED`, `SELF_DECLARED`, `EXPIRED`, `CONTRADICTED`,
`NOT_ENOUGH_EVIDENCE`.

Anti-greenwashing flags: expired evidence, duplicate document hash
(including the same hash submitted by another hotel), hotel-name /
organisation mismatch, vague claim without a measurable value,
AI-detected contradiction, low AI confidence, anomalous measurements, and
missing category evidence.

### Cross-document mismatch / consistency checking

GreenTrust does not check each document alone. After AI claim extraction, the
backend compares evidence **across documents for the same hotel** in
`backend/src/phase2/cross-document.js` (policy
`cross-document-mismatch-v1`, scoring `greentrust-scoring-v3`).

Mentor explanation:

> “Ma’am, one document can look correct by itself but disagree with another
> document. GreenTrust compares the same sustainability claim across the
> hotel’s documents. If the values, dates, hotel identity or quantities do
> not agree, the claim is not silently verified using the highest value. It
> receives conservative capped credit, the trust score is reduced, and an
> auditor must resolve which document is correct.”

Synthetic examples:

- A solar invoice says renewable energy is **62%**, while the sustainability
  report for the same period says **20%** →
  `CROSS_DOCUMENT_VALUE_MISMATCH`. The claim uses the conservative **20%**
  achievement, its evidence multiplier is capped at **×0.7**, and it is routed
  to the auditor.
- A policy says the hotel is plastic-free, while a guest-feedback audit says
  disposable plastic bottles are provided in every room →
  `CROSS_DOCUMENT_CONTRADICTION`. Credit is capped at **×0.4**, the claim is
  not Verified, and an auditor decides.
- Evidence names a different hotel from the registered account, or documents
  name different organisations → `CROSS_DOCUMENT_IDENTITY_MISMATCH`.
- Duplicate SHA-256 evidence is also shown in the cross-document report as
  `CROSS_DOCUMENT_DUPLICATE_EVIDENCE`, with no extra trust penalty because the
  existing duplicate penalty already applies.
- Expired and current evidence for the same indicator, future-dated evidence,
  a document dated after its expiry, or certificate/licence validity dates
  disagreeing by more than 30 days → `DATE_PERIOD_MISMATCH`.
- A percentage below 0% or above 100% → `IMPOSSIBLE_VALUE` (×0.4 cap).
- Renewable generation above total energy consumption, reused water above
  total water use, recycled/composted plus landfill waste above total waste,
  or mutually exclusive shares totalling more than 102% →
  `QUANTITY_INCONSISTENCY` (×0.7 cap).

Tolerances and period handling:

- Percentage values mismatch only when they differ by **more than 10
  percentage points and more than 15% relatively**. For example, 62% versus
  65% is not flagged; 62% versus 20% is.
- Absolute values mismatch when the relative difference is **more than 20%**
  after unit conversion. For example, 4.2 MWh versus 4,200 kWh is the same
  value and is not flagged; 4.2 MWh versus 3,000 kWh is flagged.
- Units are normalised before comparison: Wh/kWh/MWh, litres/kilolitres/m³,
  kg/tonnes, employees/staff and rooms. Denominators such as “per guest-night”
  are preserved, so unlike denominators are not compared as if they were the
  same measure.
- Explicit periods are compared where available (`2026-12`, “December 2026”,
  quarter and financial year). Values for different explicit periods are not
  treated as a mismatch merely because they changed over time.
- Quantity relationships allow a 2% rounding tolerance.

Scoring and auditor policy:

- Value mismatch: conservative lower achievement + multiplier cap ×0.7.
- Quantity/date mismatch: multiplier cap ×0.7 unless a stricter existing cap
  applies.
- Contradiction/impossible value: multiplier cap ×0.4 and not Verified.
- Affected claims receive mismatch flags, a routing reason naming the
  documents/values, and enter the auditor queue.
- Trust consistency penalties are shown per check and the total
  cross-document penalty is capped at **12 points** to avoid excessive
  double-counting. Duplicate and identity issues already penalised by existing
  flags do not receive a second full penalty.
- Auditor approval resolves the claim to Verified with multiplier ×1.0 and the
  original/best achievement. The historical cross-document check remains
  visible for auditability, but the reviewed claim leaves the auditor queue.
  Rejection/downgrade keeps the existing auditor-decision behaviour.
- The Score page shows “Do the documents agree?” with type, severity,
  indicator, files, values, snippets, explanation, auditor action and scoring
  policy. Claims and Auditor Review show the same details on affected claim
  cards in a stacked, phone-clean layout.
- The public QR page never exposes private file names, snippets, hashes or
  contact details. It only uses safe plain language such as “documents do not
  fully agree yet, so this needs auditor checking.”

Limitations: period extraction depends on dates/periods being stated in the
evidence; quantity relationships are checked only where the extracted text
states both quantities reliably; and organisation matching can need auditor
judgement for trading names or abbreviations. A mismatch is a request for
human checking, not automatic proof of greenwashing.

### Auditor decision workspace

The auditor does not decide from Approve/Reject buttons alone. Opening a
claim in **Auditor Review** shows the basis for the decision:

- hotel, category, indicator, current status and review state;
- highlighted evidence snippet and source document/reference;
- extracted organisation, issuer, source type, document type, dates,
  period, expiry, measurable value/unit and short document hash;
- AI confidence, semantic match, classifier, entailment, contradiction,
  neutral, extraction confidence, source quality, routing reason and
  auto-accept safety gates;
- flags, duplicate/identity/date warnings and cross-document mismatches;
- current achievement × evidence multiplier × maximum-points calculation;
- score-impact preview for every decision, including simulated hotel
  performance/trust/index/level where live documents are available.

Before saving, the auditor reviews an eight-point checklist: correct
hotel, issuer independence, valid/recent date, evidence supports claim,
measurable value clear, no unresolved contradiction/mismatch, no
duplicate/reuse, and value plausible. A reason/note is mandatory for
every decision. Approval is blocked when any checklist item fails unless
the auditor records an explicit override reason.

Decisions are:

- **Approve** — Verified, evidence multiplier ×1.0.
- **Approve with corrected value/unit** — auditor records the corrected
  measurement; achievement and points are recalculated, then Verified ×1.0.
- **Downgrade** — auditor chooses ×0.7, ×0.4 or ×0.2 with a reason.
- **Request more evidence** — creates a structured evidence request with
  category, exact document requested, hotel-visible instructions, private
  auditor reason, priority, 7/14/30-day deadline (14 by default) and
  credential-hold flag. The claim stays in `needs_evidence`; the hotel
  never sees the private checklist/reason.
- **Reject** — Contradicted, multiplier ×0.

Every decision is persisted in the auditor-review audit trail with
auditor, timestamp, checklist, failed checks, override/hotel message,
corrected value or downgrade multiplier, previous/new claim status,
value, multiplier and points, and score snapshot before/after. The queue
can be filtered by **Pending**, **Needs evidence**, **Decided** and
**All**. Hotels cannot access the auditor workspace/history APIs, an
auditor cannot decide claims for their own account, and the public QR
profile exposes no evidence snippets, checklist, auditor notes or private
document details.

Mentor explanation:

> “Ma’am, the auditor is not asked to blindly press Approve. GreenTrust
> shows the exact evidence sentence, document source and dates, AI
> confidence and contradiction signals, mismatch warnings and score
> impact. The auditor must complete a checklist and write a reason.
> Approval is blocked if a check fails unless an override is justified,
> and every decision is stored with before/after scores for auditability.”


### Professional request-more-evidence workflow

Requesting evidence is a full lifecycle, not a vague message:

1. **Auditor creates a structured request.** Category is one of wrong
   hotel, expired, unclear value, missing issuer, contradiction,
   duplicate/reused, recent bill, third-party proof or other. The auditor
   names the exact document, writes hotel-visible instructions, keeps a
   private reason/checklist, chooses low/normal/high/critical priority,
   a 7/14/30-day deadline (14 default), and whether credential issue is
   held. High/critical priority automatically creates a credential hold.
2. **Hotel evidence inbox.** The hotel sees claim, category, exact ask,
   instructions, deadline/overdue state, priority, credential-hold state
   and submitted versions. It uploads directly against that request with
   an optional note; it cannot see the auditor's private reason/checklist.
3. **Versioning and re-analysis.** Original evidence is preserved. The
   first linked replacement is evidence version 2, the next is version 3,
   and each records what it supersedes. Upload runs processor extraction,
   hybrid AI claim analysis, duplicate checks and cross-document mismatch
   checks again, then returns the claim to the auditor queue as
   `under_review`.
4. **Old-versus-new comparison.** The auditor workspace shows request
   history, submissions, hotel note, late flag, baseline claim, new claim,
   changed fields, value/document changes and points delta before deciding.
5. **Closure.** Approve/approve-corrected fulfils the request;
   downgrade/reject closes it as rejected. Requesting again cancels and
   supersedes the previous active request and creates the next request
   version, preserving the full audit trail.
6. **Deadlines, reminders and timeout.** In-app notifications are created
   for request creation, due-soon/due-today/overdue reminders, submission,
   expiry and closure for the relevant hotel/auditor. After the deadline
   an open request becomes `expired`; the score is **not** changed
   automatically. The auditor must record a downgrade, rejection, or a new
   request. Late linked upload is still accepted and marked late for
   auditor review.
7. **Credential hold policy.** Credential issue is blocked while a
   credential-hold or high/critical request is active. A credential
   upgrade is blocked while any request is active. If only low/normal
   non-hold requests remain, an auditor may issue at the current or a
   lower level; the API/UI mark it provisional and keep the open requests
   visible. This prevents a hotel quietly upgrading while important proof
   is outstanding, without making minor requests an indefinite block.

Statuses are `open`, `submitted`, `under_review`, `fulfilled`,
`rejected`, `expired` and `cancelled`. Every creation, reminder, expiry,
submission, supersession and closure is stored in the request audit trail
with actor and timestamp. Public QR output exposes none of the request,
private reason, hotel note, document detail or comparison.

Mentor explanation:

> “Ma’am, if evidence is insufficient, the auditor does not just press a
> button. GreenTrust creates a tracked request naming the exact document,
> deadline and priority. The hotel uploads against that request, old
> evidence is preserved as a version, AI re-analyses the new document,
> and the auditor compares old versus new before approving. Important
> open requests can hold credential issue or upgrade, so the credential
> cannot quietly move ahead while proof is missing.”

### Hybrid AI architecture

```text
PDF/DOCX/image
  → PyMuPDF / python-docx / Tesseract OCR
  → evidence chunking (sentence/line chunks with page-line references)
  → semantic retrieval against indicator prototypes
       optional: sentence-transformers embeddings (all-MiniLM-L6-v2)
       local fallback: TF-IDF word n-gram cosine retrieval
  → multi-label ML claim classifier
       scikit-learn OneVsRest LogisticRegression (word + char TF-IDF)
       trained on processor/data/claim_training_data.json (curated seed data)
  → entailment / contradiction check
       optional: cross-encoder NLI model (AI_NLI_MODEL), fused 50/50 with
       the semantic/classifier fallback (small NLI models alone are weak at
       positive entailment for hotel paraphrases; see benchmark below)
       local fallback: semantic similarity + negation/contrastive-cue analysis
  → entity/measurement normalisation + anomaly detection
       percentages (62%, 62 percent, 62 per cent), ranges (40-50%, scored
       at the conservative lower bound), percentage points, kWh/MWh,
       litres/kilolitres/m3, kg/tonnes, per guest-night / occupied-room
       denominators; benchmark ranges, robust z-score, IsolationForest
  → confidence fusion (confidence-calibration-v2)
       backend-aware semantic calibration (TF-IDF cosine is naturally far
       lower than transformer cosine, so raw cosine is logistic-calibrated
       per backend before fusion) + classifier + entailment + extraction
       + source quality; auto-accept safety v1 additionally requires
       independent/third-party evidence, entailment >= 0.80, neutral <= 0.20,
       contradiction <= 0.10, calibrated semantic match >= 0.50, source
       quality >= 0.90, extraction confidence >= 0.75, and no vague,
       anomaly, adverse-practice or contrastive/mixed-evidence cues.
       Presence-only claims auto-accept only from independent evidence with
       stronger signals, or third-party evidence with still stronger signals;
       other presence-only claims need a measurable value. Self-declared policy/hotel-record evidence always goes to an
       auditor. The backend re-checks these gates before marking a claim
       Verified, and legacy keyword fallback can never auto-verify
  → routing: auto_accept_candidate / auditor_review / insufficient_evidence
  → deterministic backend scoring (AI never invents the final score)
```

The processor returns `structured_data.ai_analysis` with claim candidates,
evidence snippets/references, semantic similarity, classifier probability,
entailment label/scores, fused confidence, measurable values, flags, routing,
routing reason and safety-gate details,
anomaly flags and `model_info`. `model_info` always states which backend
actually ran. The TF-IDF fallback is **not** presented as a transformer.

Optional LLM adapter: if `GEMINI_API_KEY` or `OPENAI_API_KEY` is configured,
the processor can ask that provider for strict-JSON claim extraction. Every
returned evidence snippet is validated against the extracted document text
(normalised substring check); invalid citations are discarded. LLM-only
claims are routed to an auditor and never auto-verify. The adapter is off by
default, has a timeout, and falls back to local AI on any error. Warning:
when a key is configured, document text is sent to that external provider.

AI environment variables are documented in `processor/.env.example`:
`AI_EMBEDDING_BACKEND`, `AI_EMBEDDING_MODEL`, `AI_NLI_MODEL`,
`AI_NLI_LABELS`, `AI_LLM_PROVIDER`, `AI_LLM_MODEL`,
`AI_LLM_TIMEOUT_SECONDS`, `GEMINI_API_KEY`, `OPENAI_API_KEY`.
Optional transformer/NLI dependencies live in `processor/requirements-ai.txt`
because PyTorch is heavy; core demo/tests run local-first without paid APIs.

#### AI evaluation (honest scope)

```bash
cd processor && python -m unittest discover -s tests -v
python evaluation/ai_evaluation.py
```

Current held-out seed evaluation (270 train / 90 test curated seed examples,
threshold 0.5): micro precision 0.9032, recall 0.6747, F1 0.7724; macro
precision 0.8981, recall 0.6790, F1 0.7370. These are **seed/synthetic**
metrics showing the pipeline learns the taxonomy. They are not real-world
hotel-document accuracy. Real validation needs labelled hotel documents and
auditor agreement measurement.

#### Transformer + NLI benchmark (actually run, 18 Dec 2026)

```bash
pip install -r processor/requirements-ai.txt   # CPU-only torch is enough
AI_EMBEDDING_BACKEND=auto \
AI_NLI_MODEL=cross-encoder/nli-MiniLM2-L6-H768 \
  uvicorn app:app --port 8000                  # from processor/
python evaluation/ai_benchmark.py --transformer
```

`evaluation/ai_benchmark.py` compares TF-IDF fallback vs
sentence-transformers/all-MiniLM-L6-v2 embeddings +
cross-encoder/nli-MiniLM2-L6-H768 on 18 curated paraphrase / vague /
contradiction scenarios. Observed on CPU (models cached):

| Mode | Claim detection | Entailment label | Routing (specified) | Avg semantic sim (true) | Latency/doc |
|---|---:|---:|---:|---:|---:|
| TF-IDF fallback | 0.889 | 0.889 | 0.889 | 0.177 | ~6 ms |
| Transformer + NLI fusion | 1.000 | 0.778 | 1.000 | 0.523 | ~356 ms |

Model load was ~24 s from cache (first run also downloads models).
Notes, honestly: `cross-encoder/nli-deberta-v3-small` failed to load with
torch 2.16 (transformers DeBERTa-v2 modeling uses removed
`torch.jit.script`), so the verified NLI model is
`cross-encoder/nli-MiniLM2-L6-H768`. That model alone scored only 0.389
entailment-label accuracy on this benchmark, which is why NLI scores are
fused 50/50 with the semantic/classifier fallback. The scenario set is
small and curated — not real-world hotel-document accuracy.

#### Viva explanation

> “Our AI is hybrid: OCR and structured extraction convert documents into
> evidence chunks; semantic retrieval and a multi-label ML classifier find
> sustainability claims beyond exact keywords; entailment checking looks for
> support or contradiction; anomaly detection flags implausible values; and
> confidence fusion routes doubtful claims to a human auditor. Deterministic
> scoring rules then calculate the final scores, so the result stays
> explainable and the AI cannot invent a green score.”

### Scoring model

| Category | Weight |
|---|---:|
| Energy & emissions | 25 |
| Water | 20 |
| Waste & plastic | 20 |
| Food & local sourcing | 15 |
| Community & staff welfare | 10 |
| Sustainability management | 10 |

`Verified indicator points = max points × achievement × evidence multiplier`

Achievement (scoring v3) uses the measurable value where present: a
percentage claim is scored against a documented target share
(`achievement = 0.30 + 0.70 × min(value / target, 1)`; e.g. renewable
energy target 80%, so 62% earns 0.84 achievement and 10% earns 0.39).
Presence-only evidence earns 0.70, a non-percentage measurement 0.90
(1.0 for consumption-measured indicators). Targets live in
`PERCENT_ACHIEVEMENT_TARGETS` in `backend/src/phase2/scoring.js`.

Evidence multipliers: auditor/independent `1.0`, third-party bill/invoice
`0.9`, hotel record/photo `0.7`, self-declared `0.4`, expired `0.2`,
contradicted `0`.

Evidence Trust /100 = completeness 25 + source independence 25 +
recency 20 + consistency 20 + auditor verification 10.

`Green Trust Index = 0.7 × Performance + 0.3 × Trust` (both scores are
always shown separately).

Credential gates (performance / trust / coverage): Bronze ≥50/60/70,
Silver ≥65/70/80, Gold ≥80/85/90, Platinum ≥90/90/95. Below that the
profile is Provisional or Incomplete and no credential is issued.
Missing evidence reduces coverage and score, so a hotel cannot upload
only its best documents and hide the rest.

### Phase 2 API

| Method | Route | Auth | Description |
|---|---|---|---|
| POST | `/api/hotels/:hotelId/analyse` | Hotel owner / auditor | Extract claims, flags, `cross_document_checks`/`mismatches` and score snapshot |
| GET | `/api/hotels/:hotelId/claims` | Hotel owner / auditor | Active claims |
| GET | `/api/hotels/:hotelId/score` | Hotel owner / auditor | Latest score + credential |
| GET | `/api/auditor/hotels` | Auditor | Hotel accounts with latest score/credential |
| GET | `/api/auditor/queue?state=pending\|needs_evidence\|decided\|all` | Auditor | Auditor queue filtered by decision state |
| GET | `/api/auditor/claims/:claimId/workspace` | Auditor | Evidence basis, checklist, exact decision previews and history |
| GET | `/api/auditor/claims/:claimId/history` | Auditor | Persisted decision audit trail |
| POST | `/api/claims/:claimId/review` | Auditor | Reasoned decision; structured evidence request or request closure, then rescore |
| GET | `/api/hotel/evidence-requests` | Hotel | Hotel evidence inbox without private auditor fields |
| GET | `/api/auditor/evidence-requests` | Auditor | Evidence requests with status/hotel filters |
| POST | `/api/evidence-requests/:requestId/upload` | Hotel owner | Linked versioned upload, processor extraction, AI re-analysis and auditor re-queue |
| POST | `/api/evidence-requests/run-timeouts` | Auditor | Mark expired requests and create reminder notifications |
| GET | `/api/notifications` | Hotel / auditor | Own in-app notifications and unread count |
| POST | `/api/notifications/:notificationId/read` | Hotel / auditor | Mark one own notification read |
| POST | `/api/notifications/read-all` | Hotel / auditor | Mark all own notifications read |
| POST | `/api/hotels/:hotelId/credentials/issue` | Auditor | Issue credential unless evidence hold/upgrade policy blocks it; provisional warning for minor open requests |
| POST | `/api/credentials/:credentialId/revoke` | Auditor | Revoke credential |
| GET | `/api/public/verify/:slugOrCredentialId` | Public | Safe guest summary only |

Hotel and auditor accounts are separate. Hotels upload evidence, analyse
their own score/claims and view/share their credential QR; they do not see
Auditor Review and cannot approve claims or issue/revoke credentials.
Auditors sign in to a separate workspace, review hotel claims, select a
hotel from **Hotels & Credentials**, and issue/revoke that hotel's
credential. Separate login pages are `/hotel/login` and `/auditor/login`; separate
registration pages are `/hotel/register` and `/auditor/register`. A hotel
account is rejected from Auditor Login and an auditor account is rejected
from Hotel Login. Auditor registration requires
`AUDITOR_REGISTRATION_CODE` in `backend/.env`; choose **Auditor** on the
registration screen and enter the code. `AUDITOR_EMAILS` only supports legacy accounts already marked
as auditor accounts — it never turns a hotel account into an auditor.

The public profile never exposes document text, private document
hashes or contact details — only scores, claim statuses in plain
language, credential hash, issue/expiry dates and status.

### Blockchain: mock first, testnet later

Default `CHAIN_MODE=local-mock` needs no keys or funds and returns
deterministic pseudo transaction hashes, so the full demo works
offline. `contracts/GreenTrustCredential.sol` is the real registry
(issue / revoke / supersede / verify / get, with events). Only hashes,
scores, timestamps and status go on-chain; documents stay off-chain.

To go live: deploy the contract with Hardhat to Polygon Amoy testnet,
then implement `backend/src/phase2/chain.js` with ethers.js reading
RPC URL, contract address and signer key from environment variables.
Never commit secrets.

### Demo (teacher-friendly)

1. Frontend only: `npm install && npm run dev` — with the backend
   offline, Score / Claims / Auditor / Credential views show sample
   Phase 2 data, and `/verify/azure-mornings-demo` shows the guest page.
2. Full stack: start processor, backend (with `MONGODB_URI`) and
   frontend; register a hotel, upload evidence, open
   **Sustainability Score → Analyse documents**.
3. Set `AUDITOR_REGISTRATION_CODE` in `backend/.env`, restart the
   backend, sign out, register a separate **Auditor** account with the
   invite code, open each claim in the **Auditor Review** decision workspace, complete the checklist and reason, select the hotel in
   **Hotels & Credentials**, then issue its credential and scan the QR.
4. Sample fixtures for tests/demo: `backend/src/phase2/fixtures.js`
   (good Gold hotel, average hotel, expired/duplicate/mismatch hotel).

### Tests

```bash
cd backend && npm test        # AI-claim consumption, fallback, scoring gates
npm run typecheck             # frontend (repo root)
npm run build                 # frontend production build
cd processor && python -m unittest discover -s tests -v
python evaluation/ai_evaluation.py
python evaluation/ai_benchmark.py            # add --transformer for NLI mode
python3 -m py_compile processor/app.py processor/ai_engine.py
```

### Full-flow E2E test with real MongoDB

`backend/scripts/e2e-local.mjs` boots a real local `mongod` (via the
`mongodb-memory-server` devDependency; binary cached under
`~/workspace/.cache/mongodb-binaries`, override with
`MONGOMS_DOWNLOAD_DIR`), the FastAPI processor and the Express backend,
then drives the whole flow over HTTP with generated sample evidence:
register/login → upload PDF/DOCX → processor extraction + AI analysis →
analyse/score → auditor review → credential issue → public QR verify →
revoke/reissue → duplicate/expired/invalid/oversize negatives → backend
restart persistence → direct MongoDB collection counts. It prints a
PASS/FAIL line per check and exits non-zero on failure.

```bash
cd backend && npm install
# PYTHON_BIN must have processor/requirements.txt installed:
PYTHON_BIN=/path/to/venv/bin/python npm run test:e2e
# Optional: MONGODB_URI=mongodb://127.0.0.1:27017/greentrust_e2e npm run test:e2e
#           (use an existing MongoDB instead of mongodb-memory-server)
# Optional: AI_EMBEDDING_BACKEND=auto for transformer mode (slower),
#           E2E_SKIP_FRONTEND=1 to skip the /verify/:slug preview check
```

Verified run (18 Dec 2026, MongoDB 7.0.24, TF-IDF AI mode): 50/50
checks passed — 7 sample documents processed, 27 claims
(11 verified / 16 self-declared), performance 69.87, trust 80.91,
coverage 100%, Silver credential issued, public verify safe-summary
only, revoke/reissue worked, duplicate + expired evidence flagged, and
data persisted across a backend restart. Sample documents are
synthetic and the chain adapter was `local-mock`.

### Limitations (say this honestly in viva)

- GreenTrust is an evidence-based trust profile / pre-audit tool, **not**
  an official GSTC or government certification.
- The ML classifier is trained on curated seed/synthetic examples, so it
  can inherit seed bias and miss real-world wording, languages and document
  layouts. Low-confidence and contradicted claims therefore go to an auditor
  (human-in-the-loop), and real labelled hotel data is needed for calibration.
- Sentence-transformer embeddings and cross-encoder NLI are optional
  integrations (verified run: all-MiniLM-L6-v2 +
  cross-encoder/nli-MiniLM2-L6-H768; see benchmark above). Unless
  `model_info` says they ran, the active path is local TF-IDF semantic
  retrieval + ML classification + fallback entailment. LLM extraction
  remains an untested-with-real-key optional adapter.
- Blockchain cannot make a false document true (oracle problem); it
  only makes the issued credential tamper-evident, expirable and
  revocable.
- Initial weights/benchmarks are configurable and versioned
  (`greentrust-scoring-v3`); validate them with auditor comparisons and
  sensitivity analysis before claiming scientific calibration.
