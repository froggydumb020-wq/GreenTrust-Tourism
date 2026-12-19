// GreenTrust full-flow E2E test against a REAL local MongoDB.
//
// Boots: mongodb-memory-server (real mongod binary, cached under
// ~/workspace/.cache/mongodb-binaries or $MONGOMS_DOWNLOAD_DIR), the FastAPI
// processor and the Express backend, then drives the whole product flow over
// HTTP: register/login -> upload evidence -> processor extraction -> analyse
// -> auditor review -> credential issue -> public QR verify -> revoke ->
// reissue -> duplicate/expired negatives -> backend restart persistence.
//
// Usage:
//   cd backend && npm run test:e2e
// Env overrides: PYTHON_BIN (default python3; needs processor/requirements.txt),
//   E2E_PROCESSOR_PORT, E2E_BACKEND_PORT, E2E_FRONTEND_PORT,
//   E2E_SKIP_FRONTEND=1, MONGODB_URI (use an existing MongoDB instead of
//   mongodb-memory-server), AI_EMBEDDING_BACKEND (default tfidf for speed).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(scriptDir, '..');
const repoDir = path.resolve(backendDir, '..');
const processorDir = path.join(repoDir, 'processor');
const cacheDir = process.env.E2E_CACHE_DIR || path.join(os.homedir(), 'workspace', '.cache', 'greentrust-e2e');
const uploadDir = path.join(cacheDir, 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });
process.env.MONGOMS_DOWNLOAD_DIR ||= path.join(os.homedir(), 'workspace', '.cache', 'mongodb-binaries');

const PROCESSOR_PORT = Number(process.env.E2E_PROCESSOR_PORT || 18000);
const BACKEND_PORT = Number(process.env.E2E_BACKEND_PORT || 14000);
const FRONTEND_PORT = Number(process.env.E2E_FRONTEND_PORT || 14173);
const PROCESSOR_URL = `http://127.0.0.1:${PROCESSOR_PORT}`;
const API = `http://127.0.0.1:${BACKEND_PORT}`;
const PYTHON_BIN = process.env.PYTHON_BIN || 'python3';
const stamp = Date.now().toString(36);
const HOTEL_NAME = 'Azure Mornings';
const hotelEmail = `e2e-hotel-${stamp}@example.test`;
const auditorEmail = `e2e-auditor-${stamp}@example.test`;
const password = 'e2e-password-123';

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  return Boolean(ok);
}
function assert(name, ok, detail = '') {
  if (!check(name, ok, detail)) throw new Error(`E2E assertion failed: ${name} ${detail}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isoDaysAgo = (days) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

// ---------- minimal PDF / DOCX generators (no extra deps) ----------
function makePdf(lines) {
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const content = ['BT', '/F1 11 Tf', '50 800 Td', '14 TL',
    ...lines.flatMap((line) => [`(${esc(line)}) Tj`, 'T*']), 'ET'].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((obj, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function makeDocx(lines) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${
    lines.map((line) => `<w:p><w:r><w:t xml:space="preserve">${esc(line)}</w:t></w:r></w:p>`).join('')
  }</w:body></w:document>`;
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`],
    ['word/document.xml', documentXml],
  ];
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of files) {
    const data = Buffer.from(text, 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6);
    cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}

// ---------- sample evidence (synthetic, generated fresh each run) ----------
function sampleDocuments() {
  const pdf = (fileName, packageType, lines) => ({
    fileName, packageType, buffer: makePdf(lines), type: 'application/pdf',
  });
  return [
    pdf('Solar Electricity Invoice.pdf', 'Energy & Water', [
      `${HOTEL_NAME} electricity invoice from GreenGrid Utilities.`,
      'Rooftop panels generate 62% of the electricity used by the hotel.',
      'Solar renewable energy supplied 62% of power this month.',
      'Energy consumed 4200 kWh. Electricity consumption measured by meter.',
      'LED lighting energy efficiency reduced demand by 32%.',
      'Energy monitoring meter reading recorded monthly.',
      'EV charging for electric vehicle guests is available.',
      `Invoice date ${isoDaysAgo(15)}.`,
    ]),
    pdf('Water Utility Statement.pdf', 'Energy & Water', [
      `${HOTEL_NAME} water utility statement.`,
      'Water consumption was 310 kilolitres this month.',
      'Greywater is treated and reused for gardens, saving 48% of fresh water.',
      'Wastewater treatment and water reuse recycle 48%.',
      'Rainwater harvesting captures 46% of roof runoff.',
      'Low-flow water saving fixtures and towel reuse cut use by 34%.',
      'Water meter monitoring and leak detection are in place.',
      `Statement date ${isoDaysAgo(18)}.`,
    ]),
    pdf('Waste Collection Receipt.pdf', 'Waste Management', [
      `${HOTEL_NAME} waste collection receipt from CityClean vendor.`,
      'Waste segregation in separate bins reached 90%.',
      'Recycling and composting divert 82% of waste from landfill.',
      'Guests receive refillable glass bottles instead of disposable plastic bottles.',
      'Single-use plastic reduction of 95% was recorded.',
      'Food waste donation programme cut food waste by 55%.',
      'Authorised waste disposal vendor collects hazardous waste safely.',
      `Receipt date ${isoDaysAgo(12)}.`,
    ]),
    pdf('Local Supplier Invoice.pdf', 'Environmental Practices', [
      `${HOTEL_NAME} supplier invoice from Kochi Fresh Collective.`,
      'Local sourcing from local suppliers is 82% of food purchases.',
      'Fair trade certified products are 80% with responsible sourcing.',
      'Seasonal menu uses seasonal produce from nearby farms.',
      'Supplier policy and ethical sourcing code are signed by vendors.',
      `Invoice date ${isoDaysAgo(25)}.`,
    ]),
    pdf('Community and Staff Audit Record.pdf', 'Sustainability & Legal', [
      `${HOTEL_NAME} community and staff audit record.`,
      'Local employment: 85% local staff from nearby villages.',
      'Fair wages and staff training for 42 employees are documented.',
      'Community engagement with local community and local artisans.',
      'Cultural heritage tours support local artisans and performers.',
      `Audit date ${isoDaysAgo(30)}.`,
    ]),
    pdf('Sustainability Certificate and Policy.pdf', 'Sustainability & Legal', [
      `${HOTEL_NAME} sustainability policy and environmental policy.`,
      'Operating licence number GT-2026-01 with legal compliance audited.',
      'Sustainability training for staff reached 96%.',
      'Guest engagement and guest awareness programme reached 62%.',
      'Sustainability report, improvement plan and sustainability targets reviewed annually.',
      `Certificate valid until ${isoDaysAgo(-300)}.`,
      `Issued ${isoDaysAgo(20)}.`,
    ]),
    {
      fileName: 'Eco Friendly Brochure.docx',
      packageType: 'Environmental Practices',
      buffer: makeDocx([
        `${HOTEL_NAME} is an eco-friendly green hotel.`,
        'We care for nature and follow best green practices.',
        'We are a sustainable hotel that loves the environment.',
      ]),
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    },
  ];
}

// ---------- process helpers ----------
const children = [];
function startProcess(name, command, args, options) {
  const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  child.logText = '';
  const capture = (chunk) => {
    child.logText += chunk.toString();
    if (child.logText.length > 200000) child.logText = child.logText.slice(-200000);
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  children.push(child);
  child.on('exit', (code) => { child.exitCode = code; });
  console.log(`[e2e] started ${name} (pid ${child.pid})`);
  return child;
}
async function stopProcess(child) {
  if (!child || child.exitCode !== undefined) return;
  child.kill('SIGTERM');
  for (let i = 0; i < 50 && child.exitCode === undefined; i++) await sleep(100);
  if (child.exitCode === undefined) child.kill('SIGKILL');
}
async function waitFor(name, fn, timeoutMs = 90000) {
  const start = Date.now();
  let lastError;
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) { lastError = error; }
    await sleep(500);
  }
  throw new Error(`Timed out waiting for ${name}${lastError ? `: ${lastError.message}` : ''}`);
}

async function http(method, url, { token, json, form } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
  const response = await fetch(url, { method, headers, body });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: response.status, data, text };
}

function registration(email, regNumber, name = HOTEL_NAME, extra = {}) {
  return {
    hotel_name: name, registration_number: regNumber, email, password,
    confirm_password: password, hotel_type: 'Eco Lodge', number_of_rooms: 24,
    contact_person: 'E2E Tester', phone: '+91-90000-00000',
    street_address: '1 Beach Road', city: 'Kochi', state: 'Kerala',
    pin_zip: '682001', country: 'India',
    ...extra,
  };
}

async function uploadAndWait(token, doc) {
  const form = new FormData();
  form.append('file', new Blob([doc.buffer], { type: doc.type }), doc.fileName);
  form.append('package_type', doc.packageType);
  const uploaded = await http('POST', `${API}/api/documents/upload`, { token, form });
  assert(`upload ${doc.fileName}`, uploaded.status === 202, `status ${uploaded.status}`);
  const documentId = uploaded.data.document.document_id;
  const processed = await waitFor(`processing ${doc.fileName}`, async () => {
    const result = await http('GET', `${API}/api/documents/${documentId}`, { token });
    if (result.data?.document?.status === 'FAILED') {
      throw new Error(`processing failed: ${result.data.document.error_message}`);
    }
    return result.data?.document?.status === 'PROCESSED' ? result.data : null;
  }, 120000);
  return { documentId, ...processed };
}

async function main() {
  let mongoServer = null;
  let mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    mongoServer = await MongoMemoryServer.create({
      instance: { dbName: 'greentrust_e2e' },
      binary: { downloadDir: process.env.MONGOMS_DOWNLOAD_DIR },
    });
    mongoUri = mongoServer.getUri('greentrust_e2e');
    console.log(`[e2e] real mongod via mongodb-memory-server at ${mongoUri.replace(/\/\/[^@]*@/, '//')}`);
  } else {
    console.log('[e2e] using MONGODB_URI from environment');
  }

  const baseEnv = {
    ...process.env,
    TMPDIR: path.join(cacheDir, 'tmp'),
    HF_HOME: process.env.HF_HOME || path.join(os.homedir(), 'workspace', '.cache', 'greentrust'),
  };
  fs.mkdirSync(baseEnv.TMPDIR, { recursive: true });

  const processor = startProcess('processor', PYTHON_BIN,
    ['-m', 'uvicorn', 'app:app', '--host', '127.0.0.1', '--port', String(PROCESSOR_PORT)],
    {
      cwd: processorDir,
      env: { ...baseEnv, AI_EMBEDDING_BACKEND: process.env.AI_EMBEDDING_BACKEND || 'tfidf' },
    });
  await waitFor('processor health', async () => {
    const r = await http('GET', `${PROCESSOR_URL}/health`);
    return r.status === 200;
  });
  const modelInfo = await http('GET', `${PROCESSOR_URL}/ai/model-info`);
  check('processor /ai/model-info', modelInfo.status === 200,
    JSON.stringify(modelInfo.data?.model_info || modelInfo.data).slice(0, 220));

  const backendEnv = {
    ...baseEnv,
    MONGODB_URI: mongoUri,
    PORT: String(BACKEND_PORT),
    PROCESSOR_URL,
    FRONTEND_URL: `http://127.0.0.1:${FRONTEND_PORT}`,
    PUBLIC_BASE_URL: `http://127.0.0.1:${FRONTEND_PORT}`,
    JWT_SECRET: '<redacted>',
    // Deliberately include the hotel email too: separation means a hotel
    // account must still be blocked from auditor actions.
    AUDITOR_EMAILS: `${auditorEmail},${hotelEmail}`,
    AUDITOR_REGISTRATION_CODE: 'e2e-auditor-code',
    CHAIN_MODE: 'local-mock',
    UPLOAD_DIR: uploadDir,
    MAX_FILE_SIZE_MB: '1',
  };
  let backend = startProcess('backend', process.execPath, ['src/index.js'],
    { cwd: backendDir, env: backendEnv });
  const waitBackend = () => waitFor('backend + MongoDB connection', async () => {
    if (backend.logText.includes('MongoDB connection failed')) {
      throw new Error(backend.logText.slice(-500));
    }
    const r = await http('GET', `${API}/api/health`);
    return r.status === 200 && backend.logText.includes('Connected to MongoDB');
  });
  await waitBackend();
  check('backend connected to real MongoDB', true, `port ${BACKEND_PORT}`);

  // --- auth ---
  const unauth = await http('GET', `${API}/api/auth/me`);
  check('unauthenticated /api/auth/me rejected', unauth.status === 401, `status ${unauth.status}`);
  const hotelReg = await http('POST', `${API}/api/auth/register`,
    { json: registration(hotelEmail, `E2E-HOTEL-${stamp}`) });
  assert('register hotel', hotelReg.status === 201, `status ${hotelReg.status}`);
  check('hotel account type is hotel', hotelReg.data.hotel.account_type === 'hotel' && hotelReg.data.hotel.is_auditor === false);
  const hotelId = hotelReg.data.hotel._id;
  const hotelLogin = await http('POST', `${API}/api/auth/login`,
    { json: { email: hotelEmail, password, account_type: 'hotel' } });
  assert('login hotel', hotelLogin.status === 200 && hotelLogin.data.token);
  const hotelToken = hotelLogin.data.token;
  const auditorReg = await http('POST', `${API}/api/auth/register`,
    { json: registration(auditorEmail, `E2E-AUD-${stamp}`, 'GreenTrust Auditor', {
      account_type: 'auditor',
      auditor_code: 'e2e-auditor-code',
    }) });
  assert('register auditor account', auditorReg.status === 201, `status ${auditorReg.status}`);
  check('auditor account type is auditor', auditorReg.data.hotel.account_type === 'auditor' && auditorReg.data.hotel.is_auditor === true);
  const auditorLogin = await http('POST', `${API}/api/auth/login`,
    { json: { email: auditorEmail, password, account_type: 'auditor' } });
  assert('login auditor', auditorLogin.status === 200 && auditorLogin.data.token);
  const auditorToken = auditorLogin.data.token;
  const hotelAsAuditorLogin = await http('POST', `${API}/api/auth/login`,
    { json: { email: hotelEmail, password, account_type: 'auditor' } });
  check('hotel account blocked from auditor login', hotelAsAuditorLogin.status === 403, `status ${hotelAsAuditorLogin.status}`);
  const auditorAsHotelLogin = await http('POST', `${API}/api/auth/login`,
    { json: { email: auditorEmail, password, account_type: 'hotel' } });
  check('auditor account blocked from hotel login', auditorAsHotelLogin.status === 403, `status ${auditorAsHotelLogin.status}`);
  const hotelQueue = await http('GET', `${API}/api/auditor/queue`, { token: hotelToken });
  check('hotel token blocked from auditor queue', hotelQueue.status === 403, `status ${hotelQueue.status}`);
  const hotelAuditorHotels = await http('GET', `${API}/api/auditor/hotels`, { token: hotelToken });
  check('hotel token blocked from auditor hotels list', hotelAuditorHotels.status === 403, `status ${hotelAuditorHotels.status}`);
  const auditorHotels = await http('GET', `${API}/api/auditor/hotels`, { token: auditorToken });
  check('auditor hotels list contains hotel account only',
    auditorHotels.status === 200
      && auditorHotels.data.hotels.some((row) => String(row.hotel._id) === String(hotelId))
      && auditorHotels.data.hotels.every((row) => row.hotel.account_type === 'hotel'),
    `${auditorHotels.data.hotels?.length} hotels`);
  const auditorUploadForm = new FormData();
  auditorUploadForm.append('package_type', 'Energy & Water');
  auditorUploadForm.append('file', new Blob([makePdf(['Auditor should not upload hotel evidence.'])], { type: 'application/pdf' }), 'Auditor Upload.pdf');
  const auditorUpload = await http('POST', `${API}/api/documents/upload`, { token: auditorToken, form: auditorUploadForm });
  check('auditor token blocked from hotel evidence upload', auditorUpload.status === 403, `status ${auditorUpload.status}`);

  // --- upload + process evidence ---
  const docs = sampleDocuments();
  const processedDocs = [];
  for (const doc of docs) processedDocs.push(await uploadAndWait(hotelToken, doc));
  check('all sample documents PROCESSED', processedDocs.length === docs.length,
    `${processedDocs.length}/${docs.length}`);
  check('document hashes persisted',
    processedDocs.every((d) => /^[a-f0-9]{64}$/.test(d.document.document_hash || '')));
  const aiDocs = processedDocs.filter(
    (d) => (d.extracted_data?.structured_data?.ai_analysis?.claims || []).length > 0);
  check('structured_data.ai_analysis claims persisted', aiDocs.length >= 6,
    `${aiDocs.length}/${docs.length} documents have AI claims`);
  const solarAi = processedDocs[0].extracted_data.structured_data.ai_analysis.claims
    .find((c) => c.indicator_id === 'renewable_energy');
  check('solar AI claim measurable 62%',
    solarAi && Number(solarAi.measurable_value) === 62,
    JSON.stringify(solarAi && { confidence: solarAi.confidence, routing: solarAi.routing, value: solarAi.measurable_value, unit: solarAi.unit }));

  // --- analyse ---
  const analysis = await http('POST', `${API}/api/hotels/${hotelId}/analyse`, { token: hotelToken, json: {} });
  assert('analyse documents', analysis.status === 200, `status ${analysis.status}${analysis.status === 200 ? '' : ` ${JSON.stringify(analysis.data)}`}`);
  const claims = analysis.data.claims;
  const score = analysis.data.score;
  const byStatus = {};
  for (const claim of claims) byStatus[claim.status] = (byStatus[claim.status] || 0) + 1;
  console.log(`[e2e] claims=${claims.length} byStatus=${JSON.stringify(byStatus)}`);
  console.log(`[e2e] score performance=${score.performance_score} trust=${score.trust_score} `
    + `coverage=${score.coverage_percent}% index=${score.green_trust_index} level=${score.credential_level}`);
  check('claims generated across categories', claims.length >= 15, `${claims.length} claims`);
  check('score snapshot persisted with level',
    Boolean(score.snapshot_id && score.credential_level),
    `${score.credential_level} performance=${score.performance_score} trust=${score.trust_score} coverage=${score.coverage_percent}%`);
  const renewable = claims.find((c) => c.indicator_id === 'renewable_energy');
  check('renewable claim verified with 62%',
    renewable?.status === 'VERIFIED' && Number(renewable.measurable_value) === 62,
    JSON.stringify(renewable && { status: renewable.status, value: renewable.measurable_value, confidence: renewable.ai_confidence, routing: renewable.ai_routing }));
  const flagCodes = [...new Set((analysis.data.flags || []).map((f) => f.code))];
  console.log(`[e2e] flags=${flagCodes.join(',') || 'none'}`);

  // --- auditor review ---
  const queue = await http('GET', `${API}/api/auditor/queue`, { token: auditorToken });
  assert('auditor queue loads', queue.status === 200, `${queue.data.claims?.length} queued`);
  const reviewTarget = queue.data.claims.find((c) => String(c.hotel?._id || c.hotel) === String(hotelId))
    || claims.find((c) => c.ai_routing === 'auditor_review' || c.status !== 'VERIFIED');
  assert('auditor review target exists', Boolean(reviewTarget),
    reviewTarget && `${reviewTarget.indicator_id} ${reviewTarget.status}`);
  const workspace = await http('GET', `${API}/api/auditor/claims/${reviewTarget.claim_id}/workspace`, { token: auditorToken });
  assert('auditor decision workspace loads', workspace.status === 200
    && workspace.data.checklist?.length === 8
    && Boolean(workspace.data.decision_previews?.approve),
  `checklist=${workspace.data.checklist?.length} previews=${Object.keys(workspace.data.decision_previews || {}).join(',')}`);
  const hotelWorkspace = await http('GET', `${API}/api/auditor/claims/${reviewTarget.claim_id}/workspace`, { token: hotelToken });
  check('hotel token blocked from auditor workspace', hotelWorkspace.status === 403, `status ${hotelWorkspace.status}`);
  const checklist = Object.fromEntries(workspace.data.checklist.map((item) => [item.key, true]));
  const review = await http('POST', `${API}/api/claims/${reviewTarget.claim_id}/review`,
    { token: auditorToken, json: { decision: 'approve', reason: 'E2E auditor approval after evidence, source, date, value and consistency check.', checklist } });
  assert('auditor approves claim', review.status === 200,
    `${reviewTarget.indicator_id} -> ${review.data.claim?.status}, trust=${review.data.score?.trust_score}`);
  check('auditor decision audit trail persisted', Boolean(review.data.review?.reason && review.data.review?.score_after),
    `review=${review.data.review?.review_id} history=${review.data.history?.length}`);
  const hotelReview = await http('POST', `${API}/api/claims/${reviewTarget.claim_id}/review`,
    { token: hotelToken, json: { decision: 'approve', reason: 'Hotel must not approve itself.', checklist } });
  check('hotel token blocked from claim review', hotelReview.status === 403, `status ${hotelReview.status}`);


  // --- professional request-more-evidence lifecycle ---
  const requestTarget = claims.find((c) => c.indicator_id === 'energy_efficiency')
    || claims.find((c) => c.claim_id !== reviewTarget.claim_id && c.status !== 'VERIFIED');
  assert('evidence request target exists', Boolean(requestTarget), requestTarget?.indicator_id);
  const evidenceRequestReview = await http('POST', `${API}/api/claims/${requestTarget.claim_id}/review`, {
    token: auditorToken,
    json: {
      decision: 'request_more_evidence',
      reason: 'E2E private reason: meter identity and current period need confirmation.',
      checklist,
      request_category: 'recent_bill',
      requested_document: 'Current electricity bill with meter number and LED efficiency savings',
      hotel_message: 'Upload the current electricity bill showing Azure Mornings, meter number, total kWh and LED efficiency savings.',
      priority: 'high',
      deadline_days: 14,
      credential_hold: true,
    },
  });
  assert('auditor creates structured evidence request', evidenceRequestReview.status === 200
    && evidenceRequestReview.data.evidence_request?.status === 'open'
    && evidenceRequestReview.data.evidence_request?.credential_hold === true,
  JSON.stringify(evidenceRequestReview.data.evidence_request && {
    status: evidenceRequestReview.data.evidence_request.status,
    category: evidenceRequestReview.data.evidence_request.category,
    due_at: evidenceRequestReview.data.evidence_request.due_at,
  }));
  const evidenceRequestId = evidenceRequestReview.data.evidence_request.request_id;
  const blockedIssue = await http('POST', `${API}/api/hotels/${hotelId}/credentials/issue`, { token: auditorToken, json: {} });
  check('credential issue blocked by evidence hold', blockedIssue.status === 409
    && blockedIssue.data.credential_hold?.blocking_requests?.length === 1,
  `status ${blockedIssue.status}`);
  const hotelInbox = await http('GET', `${API}/api/hotel/evidence-requests`, { token: hotelToken });
  const inboxRequest = hotelInbox.data.requests?.find((item) => item.request_id === evidenceRequestId);
  check('hotel evidence inbox shows exact ask without private reason', hotelInbox.status === 200
    && Boolean(inboxRequest?.requested_document)
    && !('private_reason' in (inboxRequest || {}))
    && !JSON.stringify(hotelInbox.data).includes('E2E private reason'),
  `requests=${hotelInbox.data.requests?.length}`);
  const timeoutRun = await http('POST', `${API}/api/evidence-requests/run-timeouts`, { token: auditorToken, json: {} });
  check('evidence timeout/reminder sweep runs', timeoutRun.status === 200 && timeoutRun.data.checked >= 1,
    JSON.stringify(timeoutRun.data));
  const linkedForm = new FormData();
  linkedForm.append('hotel_note', 'Updated current bill attached; meter details are on page 1.');
  linkedForm.append('file', new Blob([makePdf([
    `${HOTEL_NAME} electricity invoice from GreenGrid Utilities.`,
    'Rooftop panels generate 62% of the electricity used by the hotel.',
    'Solar renewable energy supplied 62% of power this month.',
    'Energy consumed 4200 kWh. Electricity consumption measured by meter MTR-8891.',
    'LED lighting energy efficiency reduced demand by 35%.',
    'Energy monitoring meter reading recorded monthly.',
    'EV charging for electric vehicle guests is available.',
    `Invoice date ${isoDaysAgo(2)}.`,
  ])], { type: 'application/pdf' }), 'Updated Solar Electricity Invoice.pdf');
  const linkedUpload = await http('POST', `${API}/api/evidence-requests/${evidenceRequestId}/upload`, {
    token: hotelToken,
    form: linkedForm,
  });
  assert('hotel linked evidence upload re-analyses', linkedUpload.status === 201
    && linkedUpload.data.request?.status === 'under_review'
    && linkedUpload.data.document?.evidence_version === 2,
  `status ${linkedUpload.status} ${JSON.stringify(linkedUpload.data).slice(0, 300)}`);
  check('linked upload returns old-vs-new comparison', Boolean(linkedUpload.data.comparison)
    && linkedUpload.data.comparison.document_changed === true,
  JSON.stringify(linkedUpload.data.comparison));
  const requestWorkspace = await http('GET', `${API}/api/auditor/claims/${requestTarget.claim_id}/workspace`, { token: auditorToken });
  const workspaceRequest = requestWorkspace.data.evidence_requests?.find((item) => item.request_id === evidenceRequestId);
  check('auditor workspace shows submitted request comparison', requestWorkspace.status === 200
    && workspaceRequest?.status === 'under_review'
    && workspaceRequest?.submissions?.length === 1
    && Boolean(workspaceRequest?.latest_comparison),
  `status=${workspaceRequest?.status} submissions=${workspaceRequest?.submissions?.length}`);
  const auditorNotifications = await http('GET', `${API}/api/notifications`, { token: auditorToken });
  const hotelNotifications = await http('GET', `${API}/api/notifications`, { token: hotelToken });
  check('evidence notifications reach auditor and hotel',
    auditorNotifications.data.notifications?.some((item) => item.evidence_request_id === evidenceRequestId)
      && hotelNotifications.data.notifications?.some((item) => item.evidence_request_id === evidenceRequestId),
    `auditor=${auditorNotifications.data.unread_count} hotel=${hotelNotifications.data.unread_count}`);
  const fulfilReview = await http('POST', `${API}/api/claims/${requestTarget.claim_id}/review`, {
    token: auditorToken,
    json: {
      decision: 'approve',
      reason: 'Updated bill names Azure Mornings, shows meter identity, current date and clear LED savings.',
      checklist,
    },
  });
  assert('auditor approval fulfils evidence request', fulfilReview.status === 200
    && fulfilReview.data.evidence_request?.status === 'fulfilled',
  `status ${fulfilReview.status} request=${fulfilReview.data.evidence_request?.status}`);

  // --- credential issue (hotel must not issue; auditor issues) ---
  const hotelIssue = await http('POST', `${API}/api/hotels/${hotelId}/credentials/issue`,
    { token: hotelToken, json: {} });
  check('hotel token blocked from credential issue', hotelIssue.status === 403, `status ${hotelIssue.status}`);
  const issued = await http('POST', `${API}/api/hotels/${hotelId}/credentials/issue`,
    { token: auditorToken, json: {} });
  assert('auditor issues credential', issued.status === 201, `status ${issued.status}`);
  const credential = issued.data.credential;
  console.log(`[e2e] credential=${credential.credential_id} level=${credential.level} `
    + `hash=${credential.credential_hash.slice(0, 16)}… slug=${credential.public_slug} `
    + `chain=${credential.chain?.mode} tx=${String(credential.chain?.tx_hash || '').slice(0, 18)}… `
    + `expires=${credential.expires_at}`);
  check('credential hash + expiry + local-mock chain record',
    /^[a-f0-9]{64}$/.test(credential.credential_hash)
      && new Date(credential.expires_at) > new Date()
      && credential.chain?.mode === 'local-mock' && Boolean(credential.chain?.tx_hash));
  check('verify URL uses public slug',
    issued.data.verify_url.endsWith(`/verify/${credential.public_slug}`), issued.data.verify_url);

  // --- public verify (unauthenticated, safe summary only) ---
  const publicProfile = await http('GET', `${API}/api/public/verify/${credential.public_slug}`);
  assert('public verify loads unauthenticated', publicProfile.status === 200,
    `status=${publicProfile.data.credential?.status} level=${publicProfile.data.credential?.level} claims=${publicProfile.data.claims?.length}`);
  const publicText = JSON.stringify(publicProfile.data);
  check('public profile exposes no private data',
    !/password_hash|document_hash|extracted_text|90000-00000|example\.test|Beach Road/.test(publicText));

  // --- frontend /verify/:slug route ---
  if (!process.env.E2E_SKIP_FRONTEND && fs.existsSync(path.join(repoDir, 'dist', 'index.html'))) {
    const viteBin = path.join(repoDir, 'node_modules', '.bin', 'vite');
    startProcess('frontend-preview', viteBin,
      ['preview', '--host', '127.0.0.1', '--port', String(FRONTEND_PORT)],
      { cwd: repoDir, env: baseEnv });
    const page = await waitFor('frontend preview', async () => {
      const r = await http('GET', `http://127.0.0.1:${FRONTEND_PORT}/verify/${credential.public_slug}`);
      return r.status === 200 ? r : null;
    }, 30000).catch(() => null);
    check('frontend serves /verify/:slug', Boolean(page), page ? `status ${page.status}` : 'preview unavailable');
  } else {
    console.log('[e2e] frontend preview skipped (no dist build or E2E_SKIP_FRONTEND set)');
  }

  // --- revoke, then reissue (supersede path) ---
  const revoked = await http('POST', `${API}/api/credentials/${credential.credential_id}/revoke`,
    { token: auditorToken, json: { reason: 'E2E revoke test' } });
  assert('revoke credential', revoked.status === 200 && revoked.data.credential.status === 'revoked');
  const afterRevoke = await http('GET', `${API}/api/public/verify/${credential.public_slug}`);
  check('public verify shows revoked', afterRevoke.data.credential?.status === 'revoked',
    `status=${afterRevoke.data.credential?.status}`);
  const reissued = await http('POST', `${API}/api/hotels/${hotelId}/credentials/issue`,
    { token: auditorToken, json: {} });
  assert('reissue credential after revoke', reissued.status === 201,
    `new=${reissued.data.credential?.credential_id}`);
  const activeCredential = reissued.data.credential;
  const afterReissue = await http('GET', `${API}/api/public/verify/${credential.public_slug}`);
  check('public verify shows reissued active credential',
    afterReissue.data.credential?.status === 'active'
      && afterReissue.data.credential?.credential_id === activeCredential.credential_id);

  // --- negatives: duplicate + expired evidence, invalid + oversize files ---
  await uploadAndWait(hotelToken, docs[0]); // exact duplicate of solar invoice
  await uploadAndWait(hotelToken, {
    fileName: 'Expired Green Certificate.pdf',
    packageType: 'Sustainability & Legal',
    buffer: makePdf([
      `${HOTEL_NAME} green certificate.`,
      'Solar renewable energy supplied 90% of power.',
      'Sustainability policy certified.',
      'Certificate valid until 2023-01-01.',
    ]),
    type: 'application/pdf',
  });
  const reanalysis = await http('POST', `${API}/api/hotels/${hotelId}/analyse`,
    { token: hotelToken, json: {} });
  assert('re-analyse after duplicate/expired uploads', reanalysis.status === 200);
  const negativeFlags = [...new Set((reanalysis.data.flags || []).map((f) => f.code))];
  check('duplicate document flagged', negativeFlags.includes('DUPLICATE_DOCUMENT'),
    negativeFlags.join(','));
  check('expired evidence flagged', negativeFlags.includes('EXPIRED_EVIDENCE'),
    negativeFlags.join(','));
  console.log(`[e2e] post-negative score performance=${reanalysis.data.score.performance_score} `
    + `trust=${reanalysis.data.score.trust_score} level=${reanalysis.data.score.credential_level}`);

  const invalidForm = new FormData();
  invalidForm.append('file', new Blob(['not a document'], { type: 'text/plain' }), 'notes.txt');
  invalidForm.append('package_type', 'Energy & Water');
  const invalid = await http('POST', `${API}/api/documents/upload`, { token: hotelToken, form: invalidForm });
  check('invalid file type rejected with 400 JSON',
    invalid.status === 400 && Boolean(invalid.data?.error), `status ${invalid.status}`);

  const bigForm = new FormData();
  bigForm.append('file',
    new Blob([Buffer.alloc(1100 * 1024, 0x25)], { type: 'application/pdf' }), 'Oversize Invoice.pdf');
  bigForm.append('package_type', 'Energy & Water');
  const oversize = await http('POST', `${API}/api/documents/upload`, { token: hotelToken, form: bigForm });
  check('oversize file rejected with 413 JSON',
    oversize.status === 413 && Boolean(oversize.data?.error), `status ${oversize.status}`);

  // --- persistence across backend restart (same MongoDB) ---
  await stopProcess(backend);
  backend = startProcess('backend-restarted', process.execPath, ['src/index.js'],
    { cwd: backendDir, env: backendEnv });
  await waitBackend();
  const relogin = await http('POST', `${API}/api/auth/login`,
    { json: { email: hotelEmail, password } });
  assert('login after backend restart', relogin.status === 200);
  const persistedScore = await http('GET', `${API}/api/hotels/${hotelId}/score`,
    { token: relogin.data.token });
  check('score + credential persist after restart',
    persistedScore.status === 200
      && Boolean(persistedScore.data.score?.snapshot_id)
      && persistedScore.data.credential?.credential_id === activeCredential.credential_id,
    `level=${persistedScore.data.score?.credential_level} credential=${persistedScore.data.credential?.credential_id}`);
  const persistedClaims = await http('GET', `${API}/api/hotels/${hotelId}/claims`,
    { token: relogin.data.token });
  check('claims persist after restart', (persistedClaims.data.claims || []).length >= 15,
    `${persistedClaims.data.claims?.length} claims`);
  const persistedPublic = await http('GET', `${API}/api/public/verify/${credential.public_slug}`);
  check('public verify persists after restart',
    persistedPublic.data.credential?.credential_id === activeCredential.credential_id);

  // --- direct MongoDB inspection ---
  const mongoose = (await import('mongoose')).default;
  const connection = await mongoose.createConnection(mongoUri).asPromise();
  const buildInfo = await connection.db.admin().buildInfo();
  const collections = await connection.db.listCollections().toArray();
  const counts = {};
  for (const { name } of collections.sort((a, b) => a.name.localeCompare(b.name))) {
    counts[name] = await connection.db.collection(name).countDocuments();
  }
  console.log(`[e2e] MongoDB version=${buildInfo.version} collections=${JSON.stringify(counts)}`);
  check('MongoDB collections populated',
    counts.hotels >= 2 && counts.documents >= 9 && counts.extracteddatas >= 9
      && counts.claims >= 15 && counts.scoresnapshots >= 3
      && counts.auditorreviews >= 3 && counts.credentials >= 2 && counts.evidencerequests >= 1 && counts.notifications >= 3,
    JSON.stringify(counts));
  await connection.close();

  await stopProcess(backend);
  await stopProcess(processor);
  if (mongoServer) await mongoServer.stop();

  const failed = checks.filter((c) => !c.ok);
  console.log(`\n[e2e] ${checks.length - failed.length}/${checks.length} checks passed`);
  if (failed.length) {
    console.log(`[e2e] FAILED: ${failed.map((f) => f.name).join('; ')}`);
    process.exitCode = 1;
  } else {
    console.log('[e2e] FULL FLOW PASS');
  }
}

main().catch(async (error) => {
  console.error(`\n[e2e] ERROR: ${error.message}`);
  for (const child of children) {
    if (child.logText) console.error(`--- child pid ${child.pid} log tail ---\n${child.logText.slice(-1500)}`);
  }
  process.exitCode = 1;
}).finally(async () => {
  for (const child of [...children].reverse()) await stopProcess(child);
  // Child pipes / keep-alive sockets can hold the event loop open after a
  // successful run; exit explicitly with the recorded status.
  process.exit(process.exitCode || 0);
});
