import express from 'express';
import cors from 'cors';
import multer from 'multer';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { config, connectMongo, isAllowedFile, detectExtension } from './config.js';
import { Hotel, Document, ExtractedData, EvidencePackage } from './models.js';
import { processDocument, ensurePackage } from './processor.js';
import { requireAuth, signToken, sanitizeHotel, isAuditor, requireHotelAccount, accountType } from './auth.js';
import { registerPhase2Routes } from './phase2/routes.js';
import bcrypt from 'bcryptjs';

const app = express();

app.use(cors({ origin: config.frontendUrl, credentials: true }));
app.use(express.json());

fs.mkdirSync(path.resolve(config.uploadDir), { recursive: true });

const upload = multer({
  dest: path.resolve(config.uploadDir),
  limits: { fileSize: config.maxFileSize },
  fileFilter: (_req, file, cb) => {
    if (isAllowedFile(file.mimetype, file.originalname)) cb(null, true);
    else cb(new Error('Only PDF, DOCX, PNG, and JPG files are allowed'));
  },
});

function shortHash() { return crypto.randomBytes(6).toString('hex'); }

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'greentrust-backend', timestamp: new Date().toISOString() });
});

const HOTEL_TYPES = ['Resort', 'Hotel', 'Boutique Hotel', 'Homestay', 'Villa', 'Lodge', 'Guest House', 'Hostel', 'Serviced Apartment', 'Eco Lodge'];
const REQUIRED_HOTEL_REGISTER = ['hotel_name', 'registration_number', 'email', 'password', 'contact_person', 'phone', 'street_address', 'city', 'state', 'pin_zip', 'country'];
const REQUIRED_AUDITOR_REGISTER = ['hotel_name', 'registration_number', 'email', 'password', 'contact_person', 'phone', 'city', 'state', 'country'];

app.post('/api/auth/register', async (req, res) => {
  try {
    const body = req.body || {};
    const accountType = String(body.account_type || 'hotel').trim().toLowerCase();
    if (!['hotel', 'auditor'].includes(accountType)) {
      return res.status(400).json({ error: 'Account type must be hotel or auditor' });
    }
    if (accountType === 'auditor') {
      if (!config.auditorRegistrationCode) {
        return res.status(403).json({ error: 'Auditor registration is disabled. Set AUDITOR_REGISTRATION_CODE in backend/.env first.' });
      }
      if (String(body.auditor_code || '') !== config.auditorRegistrationCode) {
        return res.status(403).json({ error: 'Invalid auditor invite code' });
      }
    }
    const required = accountType === 'auditor' ? REQUIRED_AUDITOR_REGISTER : REQUIRED_HOTEL_REGISTER;
    const missing = required.filter((f) => !body[f] || !String(body[f]).trim());
    if (missing.length) return res.status(400).json({ error: `Missing required fields: ${missing.join(', ')}` });

    const email = String(body.email).toLowerCase().trim();
    const registration_number = String(body.registration_number).trim();
    const password = String(body.password);
    if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    if (body.confirm_password !== undefined && String(body.confirm_password) !== password) {
      return res.status(400).json({ error: 'Passwords do not match' });
    }
    if (accountType === 'hotel' && body.hotel_type && !HOTEL_TYPES.includes(body.hotel_type)) {
      return res.status(400).json({ error: 'Invalid hotel type' });
    }

    const existing = await Hotel.findOne({ $or: [{ email }, { registration_number }] });
    if (existing) {
      if (existing.email === email) return res.status(409).json({ error: 'An account with this email already exists' });
      return res.status(409).json({ error: 'This registration number is already registered' });
    }

    const password_hash = await bcrypt.hash(password, 12);
    const rooms = body.number_of_rooms !== undefined && body.number_of_rooms !== ''
      ? parseInt(body.number_of_rooms, 10)
      : undefined;
    if (rooms !== undefined && (Number.isNaN(rooms) || rooms < 0)) {
      return res.status(400).json({ error: 'Number of rooms must be a positive number' });
    }

    const hotel = await Hotel.create({
      hotel_name: String(body.hotel_name).trim(),
      registration_number,
      account_type: accountType,
      role: accountType,
      hotel_type: accountType === 'hotel' && body.hotel_type ? String(body.hotel_type).trim() : undefined,
      number_of_rooms: accountType === 'hotel' ? rooms : undefined,
      street_address: body.street_address ? String(body.street_address).trim() : undefined,
      city: String(body.city).trim(),
      state: String(body.state).trim(),
      pin_zip: body.pin_zip ? String(body.pin_zip).trim() : undefined,
      country: String(body.country).trim(),
      contact_person: String(body.contact_person).trim(),
      phone: String(body.phone).trim(),
      email,
      password_hash,
      location: `${body.city}, ${body.state}, ${body.country}`,
      contact: `${body.contact_person} · ${body.phone}`,
    });

    const token = signToken(hotel);
    res.status(201).json({ token, hotel: sanitizeHotel(hotel) });
  } catch (error) {
    if (error.code === 11000) {
      const field = Object.keys(error.keyPattern || {})[0] || 'field';
      return res.status(409).json({ error: `That ${field} is already registered` });
    }
    res.status(400).json({ error: error.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const requestedType = req.body?.account_type
      ? String(req.body.account_type).trim().toLowerCase()
      : null;
    if (requestedType && !['hotel', 'auditor'].includes(requestedType)) {
      return res.status(400).json({ error: 'Account type must be hotel or auditor' });
    }
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });
    const hotel = await Hotel.findOne({ email: String(email).toLowerCase().trim() }).select('+password_hash');
    if (!hotel) return res.status(401).json({ error: 'Invalid email or password' });
    const ok = await bcrypt.compare(String(password), hotel.password_hash);
    if (!ok) return res.status(401).json({ error: 'Invalid email or password' });
    if (requestedType && accountType(hotel) !== requestedType) {
      return res.status(403).json({
        error: requestedType === 'auditor'
          ? 'This is a hotel account. Use Hotel Login.'
          : 'This is an auditor account. Use Auditor Login.',
      });
    }
    const token = signToken(hotel);
    res.json({ token, hotel: sanitizeHotel(hotel) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/auth/me', requireAuth, async (req, res) => {
  res.json({ hotel: sanitizeHotel(req.hotel) });
});

// Phase 2 security: hotel records are private. Public guests use
// /api/public/verify/:slug, which exposes only a safe summary.
function canAccessHotel(req, hotelId) {
  return isAuditor(req.hotel) || req.hotel._id.toString() === String(hotelId);
}

app.get('/api/hotels/:hotelId', requireAuth, async (req, res) => {
  try {
    if (!canAccessHotel(req, req.params.hotelId)) return res.status(403).json({ error: 'Forbidden' });
    const hotel = await Hotel.findById(req.params.hotelId);
    if (!hotel) return res.status(404).json({ error: 'Hotel not found' });
    res.json(sanitizeHotel(hotel));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/documents/upload', requireAuth, requireHotelAccount, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const hotelId = req.hotel._id.toString();
  const packageType = req.body.package_type || 'Energy & Water';

  const fileType = detectExtension(req.file.mimetype, req.file.originalname);
  if (!fileType) return res.status(400).json({ error: 'Unsupported file type' });

  try {
    const hotel = await Hotel.findById(hotelId);
    if (!hotel) return res.status(404).json({ error: 'Hotel not found' });

    const pkg = await ensurePackage(hotelId, packageType);
    const document = await Document.create({
      document_id: `doc-${shortHash()}`,
      package: pkg._id,
      hotel: hotelId,
      file_name: req.file.originalname,
      file_type: fileType,
      file_path: req.file.path,
      file_size: req.file.size,
      status: 'UPLOADED',
      uploaded_at: new Date(),
    });

    processDocument(document).catch((err) => console.error('[async] processing error:', err.message));

    res.status(202).json({ message: 'Document uploaded and processing started', document });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/documents/:id', requireAuth, async (req, res) => {
  try {
    const document = await Document.findOne({ document_id: req.params.id }).populate('hotel').populate('package');
    if (!document) return res.status(404).json({ error: 'Document not found' });
    if (!canAccessHotel(req, document.hotel?._id || document.hotel)) return res.status(403).json({ error: 'Forbidden' });
    const extracted = await ExtractedData.findOne({ document: document._id }).sort({ processed_at: -1 });
    res.json({ document, extracted_data: extracted });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/hotels/:hotelId/documents', requireAuth, async (req, res) => {
  try {
    if (!canAccessHotel(req, req.params.hotelId)) return res.status(403).json({ error: 'Forbidden' });
    const documents = await Document.find({ hotel: req.params.hotelId }).populate('package').sort({ uploaded_at: -1 });
    res.json({ documents });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/packages/:hotelId', requireAuth, async (req, res) => {
  try {
    if (!canAccessHotel(req, req.params.hotelId)) return res.status(403).json({ error: 'Forbidden' });
    const packages = await EvidencePackage.find({ hotel: req.params.hotelId }).sort({ created_at: -1 });
    res.json({ packages });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

registerPhase2Routes(app);

// Upload errors (wrong type, oversize) must return JSON, not Express's
// default HTML 500 page, so the frontend can show a useful message.
// eslint-disable-next-line no-unused-vars
app.use((error, _req, res, _next) => {
  if (error instanceof multer.MulterError) {
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return res.status(status).json({ error: error.message });
  }
  if (error && /Only PDF, DOCX, PNG, and JPG/.test(error.message || '')) {
    return res.status(400).json({ error: error.message });
  }
  return res.status(500).json({ error: error?.message || 'Internal server error' });
});

// Connect to MongoDB before accepting traffic so early requests cannot hit
// an unconnected Mongoose (which would buffer and time out).
await connectMongo();
const server = app.listen(config.port, () => {
  console.log(`[api] GreenTrust backend on http://localhost:${config.port}`);
});

export { server };
