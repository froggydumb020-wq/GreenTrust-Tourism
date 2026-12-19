import { ChangeEvent, DragEvent, MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  ClipboardCheck,
  QrCode,
  Banknote,
  Bell,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Clock3,
  CloudUpload,
  FileCheck2,
  FileText,
  FolderOpen,
  Gauge,
  Leaf,
  ListChecks,
  Loader2,
  LogOut,
  Menu,
  MoreHorizontal,
  Plus,
  PackageCheck,
  Ruler,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Tag,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import {
  PACKAGE_TYPES,
  computePackageStats,
  type DocumentItem,
  type DocStatus,
  type Financial,
  type Hotel,
  type Measurement,
  type PackageInfo,
  type PolicySection,
  type View,
  checkBackend,
  clearSession,
  fetchDocuments,
  fetchDocumentDetail,
  fetchMe,
  uploadDocument,
  getMockDocuments,
  createMockUpload,
  mockComplete,
  isAuditorAccount,
} from '@/api';
import AuthScreen from '@/AuthScreen';
import { AuditorHotelsView, AuditorView, ClaimsView, CredentialView, EvidenceRequestsView, PublicVerifyPage, ScoreView, usePhase2 } from '@/Phase2Views';

function initials(name: string): string {
  const parts = (name || '').trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return (parts[0] || 'HT').slice(0, 2).toUpperCase();
}

const packageMeta: Record<string, { description: string; icon: typeof ShieldCheck; color: string }> = {
  'Sustainability & Legal': { description: 'Policies, licenses, and sustainability commitments', icon: ShieldCheck, color: 'forest' },
  'Energy & Water': { description: 'Utility statements and resource consumption', icon: Gauge, color: 'teal' },
  'Waste Management': { description: 'Collection records and waste reduction plans', icon: Leaf, color: 'amber' },
  'Environmental Practices': { description: 'Biodiversity and conservation evidence', icon: Sparkles, color: 'sky' },
};

const hotelNavItems: { label: string; view: View; icon: typeof Gauge }[] = [
  { label: 'Dashboard', view: 'dashboard', icon: Gauge },
  { label: 'Evidence Packages', view: 'packages', icon: FolderOpen },
  { label: 'Upload Document', view: 'upload', icon: CloudUpload },
  { label: 'My Documents', view: 'documents', icon: FileText },
  { label: 'Sustainability Score', view: 'score', icon: Gauge },
  { label: 'Claims', view: 'claims', icon: ClipboardCheck },
  { label: 'Evidence Requests', view: 'evidence-requests', icon: ListChecks },
  { label: 'Credential & QR', view: 'credential', icon: QrCode },
];

const auditorNavItems: { label: string; view: View; icon: typeof Gauge }[] = [
  { label: 'Auditor Review', view: 'auditor', icon: ShieldCheck },
  { label: 'Hotels & Credentials', view: 'auditor-hotels', icon: FolderOpen },
  { label: 'Hotel Score', view: 'score', icon: Gauge },
  { label: 'Hotel Claims', view: 'claims', icon: ClipboardCheck },
  { label: 'Credential & QR', view: 'credential', icon: QrCode },
];

function App() {
  const [pathname, setPathname] = useState(window.location.pathname);
  const [view, setView] = useState<View>('dashboard');
  const [documents, setDocuments] = useState<DocumentItem[]>(getMockDocuments());
  const [selectedDocument, setSelectedDocument] = useState<DocumentItem | null>(null);
  const [isMobileNavOpen, setMobileNavOpen] = useState(false);
  const [isDragging, setDragging] = useState(false);
  const [search, setSearch] = useState('');
  const [backendOnline, setBackendOnline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [uploadingPackage, setUploadingPackage] = useState<string>(PACKAGE_TYPES[1]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [hotel, setHotel] = useState<Hotel | null>(null);
  const [selectedAuditorHotel, setSelectedAuditorHotel] = useState<Hotel | null>(null);
  const [booting, setBooting] = useState(true);
  const hotelRef = useRef<string | null>(null);
  const auditor = isAuditorAccount(hotel);
  const phase2TargetId = auditor ? selectedAuditorHotel?._id : hotel?._id;
  const phase2 = usePhase2(
    hotel ?? { _id: 'demo', hotel_name: 'Azure Mornings', account_type: 'hotel' },
    backendOnline,
    phase2TargetId,
  );

  useEffect(() => {
    const syncPathname = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', syncPathname);
    return () => window.removeEventListener('popstate', syncPathname);
  }, []);

  const navigate = useCallback((path: string) => {
    if (window.location.pathname !== path) window.history.pushState({}, '', path);
    setPathname(path);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setBooting(true);
      const online = await checkBackend();
      if (cancelled) return;
      setBackendOnline(online);
      if (online) {
        const me = await fetchMe();
        if (cancelled) return;
        if (me) {
          setHotel(me);
          hotelRef.current = me._id;
          setView(isAuditorAccount(me) ? 'auditor' : 'dashboard');
          if (!isAuditorAccount(me)) {
            try {
              const docs = await fetchDocuments(me._id);
              if (cancelled) return;
              if (docs.length > 0) setDocuments(docs);
            } catch { /* keep mock if fetch fails */
            }
          }
        }
      }
      setBooting(false);
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, []);

  const handleAuthed = useCallback((h: Hotel) => {
    setHotel(h);
    hotelRef.current = h._id;
    setSelectedAuditorHotel(null);
    setView(isAuditorAccount(h) ? 'auditor' : 'dashboard');
    setDocuments(getMockDocuments());
    setLoading(false);
  }, []);

  const handleLogout = useCallback(() => {
    clearSession();
    setHotel(null);
    setSelectedAuditorHotel(null);
    hotelRef.current = null;
    setDocuments(getMockDocuments());
    setView('dashboard');
    navigate('/');
  }, [navigate]);

  const refreshDocuments = useCallback(async () => {
    if (!hotelRef.current) return;
    try {
      const docs = await fetchDocuments(hotelRef.current);
      setDocuments(docs);
    } catch { /* ignore */
    }
  }, []);

  useEffect(() => {
    if (!backendOnline) return;
    const hasProcessing = documents.some((d) => d.status === 'Processing');
    if (!hasProcessing) return;
    const interval = setInterval(refreshDocuments, 3000);
    return () => clearInterval(interval);
  }, [backendOnline, documents, refreshDocuments]);

  const packageStats = useMemo(() => computePackageStats(documents), [documents]);

  useEffect(() => {
    if (!hotel) return;
    const allowed = auditor
      ? ['auditor', 'auditor-hotels', 'score', 'claims', 'credential', 'profile']
      : ['dashboard', 'packages', 'upload', 'documents', 'score', 'claims', 'evidence-requests', 'credential', 'profile'];
    if (!allowed.includes(view)) setView(auditor ? 'auditor' : 'dashboard');
  }, [auditor, hotel, view]);

  const filteredDocuments = useMemo(
    () => documents.filter((d) => d.name.toLowerCase().includes(search.toLowerCase()) || d.package.toLowerCase().includes(search.toLowerCase())),
    [documents, search],
  );

  const handleFiles = useCallback(async (files: FileList | null) => {
    if (!files?.length) return;
    const file = files[0];
    setUploadError(null);
    setUploading(true);

    if (!backendOnline || !hotelRef.current) {
      const mock = createMockUpload(file, uploadingPackage);
      setDocuments((cur) => [mock, ...cur]);
      setView('documents');
      setUploading(false);
      window.setTimeout(() => {
        setDocuments((cur) => cur.map((item) => (item.id === mock.id ? mockComplete(item) : item)));
      }, 1800);
      return;
    }

    try {
      const newDoc = await uploadDocument(file, hotelRef.current!, uploadingPackage);
      setDocuments((cur) => [newDoc, ...cur]);
      setView('documents');
    } catch (err: any) {
      setUploadError(err.message || 'Upload failed. Please try again.');
    } finally {
      setUploading(false);
    }
  }, [backendOnline, uploadingPackage]);

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    handleFiles(event.dataTransfer.files);
  };

  const openDocument = useCallback(async (document: DocumentItem) => {
    setSelectedDocument(document);
    if (backendOnline && document.status === 'Processed' && !document.extractedText) {
      try {
        const detail = await fetchDocumentDetail(document.id);
        setSelectedDocument(detail);
      } catch { /* keep existing */
      }
    }
  }, [backendOnline]);

  if (pathname.startsWith('/verify/')) {
    return <PublicVerifyPage slug={decodeURIComponent(pathname.replace('/verify/', ''))} />;
  }

  if (booting) {
    return <div className="loading-state" style={{ minHeight: '100vh' }}><Loader2 className="spin" size={28} /><p>Loading GreenTrust...</p></div>;
  }

  const authRoutes: Record<string, { mode: 'login' | 'register'; accountType: 'hotel' | 'auditor' }> = {
    '/login': { mode: 'login', accountType: 'hotel' },
    '/register': { mode: 'register', accountType: 'hotel' },
    '/hotel/login': { mode: 'login', accountType: 'hotel' },
    '/hotel/register': { mode: 'register', accountType: 'hotel' },
    '/auditor/login': { mode: 'login', accountType: 'auditor' },
    '/auditor/register': { mode: 'register', accountType: 'auditor' },
  };
  const authRoute = authRoutes[pathname];

  if (!hotel) {
    if (!authRoute) return <LandingPage onNavigate={navigate} />;
    return <AuthScreen
      key={pathname}
      mode={authRoute.mode}
      initialAccountType={authRoute.accountType}
      onAuthed={handleAuthed}
      onSwitchMode={(mode, accountType) => navigate(`/${accountType}/${mode}`)}
    />;
  }

  const hotelName = hotel.hotel_name || 'Hotel';
  const hotelInitials = initials(hotelName);

  return (
    <div className="app-shell">
      <aside className={`sidebar ${isMobileNavOpen ? 'sidebar-open' : ''}`}>
        <div className="brand-lockup">
          <div className="brand-mark"><img src="/ChatGPT_Image_Sep_26,_2026,_08_43_25_PM.png" alt="GreenTrust" /></div>
          <div><strong>GreenTrust</strong><span>SUSTAINABLE TOURISM</span></div>
          <button className="icon-button mobile-close" onClick={() => setMobileNavOpen(false)} aria-label="Close navigation"><X size={18} /></button>
        </div>
        <div className="workspace-label">{auditor ? 'AUDITOR WORKSPACE' : 'HOTEL WORKSPACE'}</div>
        <nav className="main-nav">
          {(auditor ? auditorNavItems : hotelNavItems).map(({ label, view: navView, icon: Icon }) => <button key={navView} className={view === navView ? 'nav-item active' : 'nav-item'} onClick={() => { setView(navView); setMobileNavOpen(false); }}><Icon size={19} /><span>{label}</span>{navView === 'upload' && <span className="nav-badge">+</span>}{navView === 'evidence-requests' && phase2.evidenceRequests.some((request) => ['open', 'expired'].includes(request.status)) && <span className="nav-badge">{phase2.evidenceRequests.filter((request) => ['open', 'expired'].includes(request.status)).length}</span>}</button>)}
        </nav>
        <div className="sidebar-spacer" />
        <div className="sidebar-note"><Leaf size={17} /><p><strong>Phase 2</strong><br />Claim verification,<br />scoring & credential</p></div>
        <button className={view === 'profile' ? 'nav-item active' : 'nav-item'} onClick={() => setView('profile')}><Settings2 size={19} /><span>Profile & settings</span></button>
        <button className="nav-item" onClick={handleLogout}><LogOut size={19} /><span>Sign out</span></button>
        <div className="account-chip"><div className="avatar">{hotelInitials}</div><div><strong>{hotelName}</strong><span>{auditor ? 'Auditor workspace' : 'Hotel workspace'}</span></div><MoreHorizontal size={18} /></div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <button className="icon-button menu-trigger" onClick={() => setMobileNavOpen(true)} aria-label="Open navigation"><Menu size={21} /></button>
          <div className="breadcrumb"><span>{hotelName}</span><ChevronRight size={14} /><strong>{view === 'dashboard' ? 'Dashboard' : view === 'packages' ? 'Evidence Packages' : view === 'upload' ? 'Upload Document' : view === 'documents' ? 'My Documents' : view === 'score' ? 'Sustainability Score' : view === 'claims' ? 'Claims' : view === 'evidence-requests' ? 'Evidence Requests' : view === 'auditor' ? 'Auditor Review' : view === 'auditor-hotels' ? 'Hotels & Credentials' : view === 'credential' ? 'Credential & QR' : 'Profile'}</strong></div>
          <div className="topbar-actions">
            <div className={`connection-badge ${backendOnline ? 'online' : 'offline'}`}>
              <i />{backendOnline ? 'Live' : 'Demo'}
            </div>
            <label className="search-box"><Search size={17} /><input value={search} onChange={(event: ChangeEvent<HTMLInputElement>) => setSearch(event.target.value)} placeholder={auditor ? "Search" : "Search documents"} /></label>
            <button className="notification-button" aria-label={`Notifications${phase2.unreadNotifications ? `, ${phase2.unreadNotifications} unread` : ''}`} onClick={() => setView(auditor ? 'auditor' : 'evidence-requests')}><Bell size={19} />{phase2.unreadNotifications > 0 && <span className="notification-count">{phase2.unreadNotifications}</span>}</button>
            <div className="top-avatar">{hotelInitials}</div>
          </div>
        </header>

        <div className="page-content">
          {loading ? (
            <div className="loading-state"><Loader2 className="spin" size={28} /><p>Connecting to GreenTrust backend...</p></div>
          ) : (
            <>
              {!auditor && view === 'dashboard' && <Dashboard documents={documents} packageStats={packageStats} onNavigate={setView} onOpen={openDocument} backendOnline={backendOnline} hotelName={hotelName} />}
              {!auditor && view === 'packages' && <Packages packageStats={packageStats} onNavigate={setView} />}
              {!auditor && view === 'upload' && <UploadView isDragging={isDragging} setDragging={setDragging} handleFiles={handleFiles} uploadingPackage={uploadingPackage} setUploadingPackage={setUploadingPackage} uploadError={uploadError} uploading={uploading} backendOnline={backendOnline} />}
              {!auditor && view === 'documents' && <Documents documents={filteredDocuments} onOpen={openDocument} onNavigate={setView} />}
              {view === 'profile' && <Profile hotel={hotel} />}
              {view === 'score' && <ScoreView phase2={phase2} />}
              {view === 'claims' && <ClaimsView phase2={phase2} />}
              {!auditor && view === 'evidence-requests' && <EvidenceRequestsView phase2={phase2} backendOnline={backendOnline} />}
              {auditor && view === 'auditor' && <AuditorView phase2={phase2} backendOnline={backendOnline} />}
              {auditor && view === 'auditor-hotels' && (
                <AuditorHotelsView
                  phase2={phase2}
                  selectedHotelId={selectedAuditorHotel?._id}
                  onSelectHotel={(selected) => { setSelectedAuditorHotel(selected); setView('credential'); }}
                />
              )}
              {view === 'credential' && (
                <CredentialView
                  phase2={phase2}
                  hotelName={auditor ? (selectedAuditorHotel?.hotel_name || 'Select a hotel') : hotelName}
                  canManage={auditor && Boolean(selectedAuditorHotel)}
                />
              )}
            </>
          )}
        </div>
      </main>

      {selectedDocument && <DocumentDetails document={selectedDocument} onClose={() => setSelectedDocument(null)} />}
    </div>
  );
}

function LandingPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const navigateTo = (path: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    onNavigate(path);
  };

  return <main className="gt-landing">
    <section className="gt-hero" id="home">
      <header className="gt-header">
        <a className="gt-brand" href="#home" aria-label="GreenTrust home">
          <span className="gt-brand-mark"><img src="/ChatGPT_Image_Sep_26,_2026,_08_43_25_PM.png" alt="" /></span>
          <span className="gt-brand-copy"><strong>GreenTrust</strong><small>SUSTAINABLE TOURISM</small></span>
        </a>
        <nav className="gt-nav" aria-label="Main navigation">
          <a className="gt-nav-home" href="#home">Home</a>
          <a href="#how-it-works">How It Works</a>
          <a href="#features">About</a>
          <a href="#contact">Contact</a>
          <a className="gt-sign-in" href="/hotel/login" onClick={navigateTo('/hotel/login')}>Hotel Login</a>
          <a className="gt-sign-in" href="/auditor/login" onClick={navigateTo('/auditor/login')}>Auditor Login</a>
          <a className="gt-nav-register" href="/hotel/register" onClick={navigateTo('/hotel/register')}>Register Your Hotel</a>
        </nav>
      </header>
      <div className="gt-hero-content">
        <p className="gt-kicker">SUSTAINABLE HOTELS.<br />A GREENER TOMORROW.</p>
        <h1>Build Trust Through <span>Sustainable Tourism</span></h1>
        <p className="gt-hero-copy">Transform your sustainability evidence into clear, verifiable information with AI and global standards.</p>
        <div className="gt-hero-actions">
          <a className="gt-button gt-button-green" href="/hotel/register" onClick={navigateTo('/hotel/register')}>Register Your Hotel <ArrowRight size={17} /></a>
          <a className="gt-button gt-button-outline" href="#how-it-works">Explore How It Works</a>
        </div>
      </div>
    </section>

    <section className="gt-process" id="how-it-works">
      <div className="gt-section-heading">
        <p className="gt-eyebrow"><span /> OUR PROCESS</p>
        <h2>How GreenTrust Works</h2>
        <p>From evidence to verified sustainability credentials, in four simple steps.</p>
      </div>
      <div className="gt-steps">
        <article className="gt-step">
          <div className="gt-step-icon gt-step-green"><FileText size={27} /></div>
          <strong className="gt-step-number">01</strong><h3>Submit Evidence</h3><p>Upload your sustainability documents, policies and reports.</p>
        </article>
        <article className="gt-step">
          <div className="gt-step-icon gt-step-blue"><Sparkles size={27} /></div>
          <strong className="gt-step-number">02</strong><h3>Extract &amp; Structure</h3><p>Our AI extracts key information and converts it into structured data.</p>
        </article>
        <article className="gt-step">
          <div className="gt-step-icon gt-step-amber"><Search size={27} /></div>
          <strong className="gt-step-number">03</strong><h3>Analyze &amp; Verify</h3><p>We evaluate the evidence using AI and GSTC-based sustainability rules.</p>
        </article>
        <article className="gt-step">
          <div className="gt-step-icon gt-step-teal"><ShieldCheck size={27} /></div>
          <strong className="gt-step-number">04</strong><h3>Build Trust</h3><p>Get transparent, verifiable results to showcase your sustainability commitments.</p>
        </article>
      </div>
    </section>

    <section className="gt-features" id="features">
      <div className="gt-section-heading">
        <p className="gt-eyebrow"><span /> KEY FEATURES</p>
        <h2>A Smarter Way to Verify Sustainability</h2>
        <p>GreenTrust combines trusted standards, advanced AI and transparent verification<br className="gt-desktop-break" /> to help hotels showcase their sustainability efforts.</p>
      </div>
      <div className="gt-feature-grid">
        <article className="gt-feature-card"><FileText className="gt-feature-icon gt-icon-green" size={34} /><h3>Evidence<br />Management</h3><p>Upload, organize and manage your sustainability documents in one secure workspace.</p><span><ArrowRight size={14} /></span></article>
        <article className="gt-feature-card"><Sparkles className="gt-feature-icon gt-icon-blue" size={34} /><h3>AI-Powered<br />Analysis</h3><p>Extract and structure information using state-of-the-art NLP and AI models.</p><span><ArrowRight size={14} /></span></article>
        <article className="gt-feature-card"><ShieldCheck className="gt-feature-icon gt-icon-forest" size={34} /><h3>Sustainability<br />Verification</h3><p>Evaluate evidence using GSTC-based rules and transparency indicators.</p><span><ArrowRight size={14} /></span></article>
        <article className="gt-feature-card"><PackageCheck className="gt-feature-icon gt-icon-blue" size={34} /><h3>Trusted<br />Credentials</h3><p>Build credibility with verifiable results and expiring, revocable blockchain-anchored credentials.</p><span><ArrowRight size={14} /></span></article>
      </div>
    </section>

    <section className="gt-contact" id="contact">
      <div className="gt-contact-content">
        <h2>Ready to make your sustainability<br className="gt-desktop-break" /> efforts more transparent?</h2>
        <p>Join GreenTrust and be part of a more sustainable tourism industry.</p>
        <a className="gt-button gt-button-green" href="/hotel/register" onClick={navigateTo('/hotel/register')}>Register Your Hotel <ArrowRight size={17} /></a>
      </div>
    </section>
  </main>;
}

function Dashboard({ documents, packageStats, onNavigate, onOpen, backendOnline, hotelName }: { documents: DocumentItem[]; packageStats: PackageInfo[]; onNavigate: (view: View) => void; onOpen: (doc: DocumentItem) => void; backendOnline: boolean; hotelName: string }) {
  const processed = documents.filter((d) => d.status === 'Processed').length;
  const processing = documents.filter((d) => d.status === 'Processing').length;
  const failed = documents.filter((d) => d.status === 'Failed').length;
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  return <>
    <section className="welcome-row"><div><p className="eyebrow">{new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p><h1>{greeting}, {hotelName}.</h1><p className="subheading">{backendOnline ? 'Connected to live backend. Your data is synced.' : 'Running in demo mode. Start the backend to use the full pipeline.'}</p></div><button className="primary-button" onClick={() => onNavigate('upload')}><Plus size={18} /> Upload evidence</button></section>
    <section className="stat-grid"><StatCard label="Total documents" value={documents.length} detail="Across all packages" icon={FileText} tone="green" /><StatCard label="Processed" value={processed} detail="Ready for review" icon={CheckCircle2} tone="teal" /><StatCard label="Processing" value={processing} detail="Usually under 2 min" icon={Clock3} tone="amber" /><StatCard label="Failed" value={failed} detail="Needs your attention" icon={XCircle} tone="red" /></section>
    <section className="section-heading"><div><p className="eyebrow">YOUR WORKSPACE</p><h2>Evidence packages</h2></div><button className="text-button" onClick={() => onNavigate('packages')}>View all packages <ChevronRight size={16} /></button></section>
    <div className="package-grid">{packageStats.map((item) => <PackageCard key={item.name} item={item} onClick={() => onNavigate('packages')} />)}</div>
    <section className="section-heading latest-heading"><div><p className="eyebrow">RECENT ACTIVITY</p><h2>Latest documents</h2></div><button className="text-button" onClick={() => onNavigate('documents')}>View all documents <ChevronRight size={16} /></button></section>
    <DocumentTable documents={documents.slice(0, 5)} onOpen={onOpen} />
  </>;
}

function StatCard({ label, value, detail, icon: Icon, tone }: { label: string; value: number; detail: string; icon: typeof FileText; tone: string }) { return <div className="stat-card"><div className={`stat-icon ${tone}`}><Icon size={19} /></div><div><span>{label}</span><strong>{value}</strong><small>{detail}</small></div></div>; }

function PackageCard({ item, onClick }: { item: PackageInfo; onClick: () => void }) {
  const meta = packageMeta[item.name] || packageMeta['Sustainability & Legal'];
  const Icon = meta.icon;
  return <button className="package-card" onClick={onClick}><div className={`package-icon ${meta.color}`}><Icon size={20} /></div><div className="package-card-copy"><div className="package-title"><strong>{item.name}</strong><span>{item.count} docs</span></div><p>{meta.description}</p><div className="progress-label"><span>Completion</span><b>{item.progress}%</b></div><div className="progress-track"><i style={{ width: `${item.progress}%` }} /></div></div><ChevronRight className="package-arrow" size={18} /></button>;
}

function Documents({ documents, onOpen, onNavigate }: { documents: DocumentItem[]; onOpen: (doc: DocumentItem) => void; onNavigate: (view: View) => void }) { return <><section className="welcome-row compact"><div><p className="eyebrow">DOCUMENT LIBRARY</p><h1>My documents</h1><p className="subheading">Every uploaded file, parsed and organized in one place.</p></div><button className="primary-button" onClick={() => onNavigate('upload')}><Upload size={17} /> Upload document</button></section><DocumentTable documents={documents} onOpen={onOpen} /></>; }
function DocumentTable({ documents, onOpen }: { documents: DocumentItem[]; onOpen: (doc: DocumentItem) => void }) { return <div className="document-table"><div className="table-head"><span>Document</span><span>Package</span><span>Uploaded</span><span>Status</span><span /></div>{documents.map((doc) => <button className="document-row" key={doc.id} onClick={() => onOpen(doc)}><div className="document-name"><div className={`file-icon ${doc.type.toLowerCase()}`}>{doc.type === 'PDF' ? <FileText size={18} /> : <FileCheck2 size={18} />}</div><div><strong>{doc.name}</strong><span>{doc.type} · {doc.size}</span></div></div><span className="table-package">{doc.package}</span><span className="table-date">{doc.uploaded}</span><StatusPill status={doc.status} /><ChevronRight className="row-arrow" size={17} /></button>)}{documents.length === 0 && <div className="empty-state">No documents match that search.</div>}</div>; }
function StatusPill({ status }: { status: DocStatus }) { return <span className={`status-pill ${status.toLowerCase()}`}><i />{status}</span>; }

function Packages({ packageStats, onNavigate }: { packageStats: PackageInfo[]; onNavigate: (view: View) => void }) {
  return <><section className="welcome-row compact"><div><p className="eyebrow">ORGANIZE YOUR EVIDENCE</p><h1>Evidence packages</h1><p className="subheading">Keep related documents together and see what&apos;s ready to process.</p></div><button className="primary-button" onClick={() => onNavigate('upload')}><Plus size={18} /> Add evidence</button></section><div className="package-list">{packageStats.map((item) => <PackageCard key={item.name} item={item} onClick={() => onNavigate('upload')} />)}</div></>;
}

function UploadView({ isDragging, setDragging, handleFiles, uploadingPackage, setUploadingPackage, uploadError, uploading, backendOnline }: {
  isDragging: boolean; setDragging: (v: boolean) => void; handleFiles: (files: FileList | null) => void;
  uploadingPackage: string; setUploadingPackage: (v: string) => void; uploadError: string | null; uploading: boolean; backendOnline: boolean;
}) {
  return <><section className="welcome-row compact"><div><p className="eyebrow">NEW EVIDENCE</p><h1>Upload a document</h1><p className="subheading">{backendOnline ? 'Connected to live backend — your file will go through the full pipeline.' : 'Demo mode — upload will be simulated. Start the backend for real processing.'}</p></div></section>
    <div className="upload-layout">
      <div className="upload-card">
        <div className="upload-package-selector">
          <label>Evidence package</label>
          <select value={uploadingPackage} onChange={(e) => setUploadingPackage(e.target.value)}>
            {PACKAGE_TYPES.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </div>
        <div className={`drop-zone ${isDragging ? 'dragging' : ''}`} onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={(e) => { e.preventDefault(); setDragging(false); handleFiles(e.dataTransfer.files); }}>
          <div className="upload-orb">{uploading ? <Loader2 className="spin" size={28} /> : <CloudUpload size={28} />}</div>
          <h3>{uploading ? 'Uploading...' : 'Drop your document here'}</h3>
          <p>{uploading ? 'Please wait while your file is being uploaded' : 'or choose a file from your device'}</p>
          <label className="primary-button file-button"><Upload size={17} /> Choose file<input type="file" accept=".pdf,.docx,.png,.jpg,.jpeg" disabled={uploading} onChange={(e) => handleFiles(e.target.files)} /></label>
          <span>PDF, DOCX, PNG or JPG · Max 20 MB</span>
        </div>
        {uploadError && <div className="upload-error"><AlertCircle size={16} /> {uploadError}</div>}
      </div>
      <div className="upload-info"><div className="info-card"><div className="info-card-icon"><Sparkles size={19} /></div><div><strong>What happens next?</strong><p>GreenTrust validates your file, extracts its text, cleans up noise, and creates a searchable structured record.</p></div></div><div className="info-card"><div className="info-card-icon muted"><ShieldCheck size={19} /></div><div><strong>Your files stay organized</strong><p>Every document is linked to an evidence package and given a unique integrity hash.</p></div></div></div>
    </div>
  </>;
}

function Profile({ hotel }: { hotel: Hotel }) {
  const name = hotel.hotel_name || 'Hotel';
  const initialsVal = initials(name);
  const locationStr = [hotel.city, hotel.state, hotel.country].filter(Boolean).join(', ') || '—';
  return <><section className="welcome-row compact"><div><p className="eyebrow">WORKSPACE SETTINGS</p><h1>Profile</h1><p className="subheading">{isAuditorAccount(hotel) ? 'Manage your auditor workspace details.' : 'Manage your hotel workspace details.'}</p></div></section><div className="profile-card"><div className="profile-banner" /><div className="profile-body"><div className="profile-avatar">{initialsVal}</div><h2>{name}</h2><p>{isAuditorAccount(hotel) ? 'Auditor workspace' : 'Hotel workspace'} · {locationStr}</p><div className="profile-fields"><div><span>Contact email</span><strong>{hotel.email || '—'}</strong></div><div><span>Registration number</span><strong>{hotel.registration_number || '—'}</strong></div><div><span>Contact person</span><strong>{hotel.contact_person || '—'}</strong></div><div><span>Phone</span><strong>{hotel.phone || '—'}</strong></div>{isAuditorAccount(hotel) ? <div><span>Account type</span><strong>Auditor</strong></div> : <><div><span>Hotel type</span><strong>{hotel.hotel_type || '—'}</strong></div><div><span>Number of rooms</span><strong>{hotel.number_of_rooms ?? '—'}</strong></div></>}<div><span>Street address</span><strong>{hotel.street_address || '—'}</strong></div><div><span>PIN / ZIP</span><strong>{hotel.pin_zip || '—'}</strong></div></div></div></div></>;
}

function DetailList({ icon: Icon, title, items }: { icon: typeof Tag; title: string; items: string[] }) {
  if (!items || items.length === 0) return null;
  return <div className="detail-section"><h3>{title}</h3><div className="tag-list">{items.map((item, i) => <span key={i} className="extracted-tag"><Icon size={11} /> {item}</span>)}</div></div>;
}

function KeyValueGrid({ fields }: { fields: Record<string, string> }) {
  const entries = Object.entries(fields);
  if (entries.length === 0) return null;
  return <div className="detail-section"><h3>Key data</h3><div className="kv-grid">{entries.map(([key, value]) => <div key={key} className="kv-item"><span>{key.replace(/_/g, ' ')}</span><strong>{value}</strong></div>)}</div></div>;
}

function MeasurementList({ items }: { items: Measurement[] }) {
  if (!items || items.length === 0) return null;
  return <div className="detail-section"><h3>Measurements</h3><div className="kv-grid">{items.map((item, i) => <div key={i} className="kv-item"><span>{item.label || 'Value'}</span><strong>{item.value} {item.unit}</strong></div>)}</div></div>;
}

function FinancialList({ items }: { items: Financial[] }) {
  if (!items || items.length === 0) return null;
  return <div className="detail-section"><h3>Financial values</h3><div className="kv-grid">{items.map((item, i) => <div key={i} className="kv-item"><span>{item.label || 'Amount'}</span><strong>{item.currency} {item.amount.toLocaleString()}</strong></div>)}</div></div>;
}

function SectionList({ items }: { items: PolicySection[] }) {
  if (!items || items.length === 0) return null;
  return <div className="detail-section"><h3>Policy sections</h3><div className="commitment-list">{items.map((item, i) => <div key={i} className="commitment-item"><span className="commitment-num">{item.number || '§'}</span><span>{item.heading}</span></div>)}</div></div>;
}

function CommitmentList({ items }: { items: string[] }) {
  if (!items || items.length === 0) return null;
  return <div className="detail-section"><h3>Key commitments</h3><div className="commitment-list">{items.map((item, i) => <div key={i} className="commitment-item"><ListChecks size={14} /><span>{item}</span></div>)}</div></div>;
}

function ExcerptList({ items }: { items: string[] }) {
  if (!items || items.length === 0) return null;
  return <div className="detail-section"><h3>Key excerpts</h3><div className="excerpt-list">{items.map((item, i) => <p key={i}>{item}</p>)}</div></div>;
}

function DocumentDetails({ document, onClose }: { document: DocumentItem; onClose: () => void }) {
  const structured = document.structuredData;
  const meta = document.metadata;
  const isProcessed = document.status === 'Processed';
  const isFailed = document.status === 'Failed';

  const structuredJson = structured
    ? JSON.stringify(structured, null, 2)
    : JSON.stringify({ document: { file_name: document.name, file_type: document.type.toLowerCase() }, summary: 'Processing complete.', metadata: { extraction_method: document.method, page_count: document.pages, word_count: document.words } }, null, 2);

  const dates = structured?.dates || meta?.detected_dates || [];
  const measurements = structured?.measurements || [];
  const financials = structured?.financials || [];
  const keyData = structured?.key_data || {};
  const relevantTerms = structured?.relevant_terms || meta?.relevant_detected_terms || [];
  const sustainabilityTopics = structured?.sustainability_topics || [];
  const policySections = structured?.policy_sections || [];
  const keyCommitments = structured?.key_commitments || [];
  const keyExcerpts = structured?.key_excerpts || [];
  const summary = structured?.summary;
  const docInfo = structured?.document;
  const docType = structured?.document_type;
  const title = structured?.title;
  const organization = structured?.organization;

  return <div className="modal-backdrop" onClick={onClose}><aside className="details-drawer" onClick={(e) => e.stopPropagation()}>
    <div className="drawer-header"><div><p className="eyebrow">DOCUMENT DETAILS</p><h2>{document.name}</h2></div><button className="icon-button" onClick={onClose} aria-label="Close details"><X size={20} /></button></div>
    <div className="drawer-status"><StatusPill status={document.status} /><span>Uploaded {document.uploaded}</span></div>

    {isFailed && document.errorMessage && <div className="detail-error"><AlertCircle size={16} /> {document.errorMessage}</div>}

    {isProcessed && title && title !== document.name && <div className="detail-section"><h3>Title</h3><div className="text-preview">{title}</div></div>}

    {isProcessed && summary && <div className="detail-section"><h3>Summary</h3><div className="text-preview">{summary}</div></div>}

    <div className="detail-section"><h3>Extracted text</h3><div className="text-preview">{document.extractedText || (isProcessed ? 'No text was extracted from this document.' : 'Text will appear here once processing is complete.')}</div></div>

    {isProcessed && docType && <div className="detail-section"><h3>Document type</h3><div className="tag-list"><span className="extracted-tag"><Tag size={11} /> {docType.replace(/_/g, ' ')}</span></div></div>}

    {isProcessed && organization && <div className="detail-section"><h3>Organization</h3><div className="text-preview">{organization}</div></div>}

    {isProcessed && Object.keys(keyData).length > 0 && <KeyValueGrid fields={keyData} />}

    {isProcessed && <DetailList icon={Calendar} title="Dates" items={dates} />}

    {isProcessed && <MeasurementList items={measurements} />}

    {isProcessed && <FinancialList items={financials} />}

    {isProcessed && <DetailList icon={Tag} title="Relevant terms" items={relevantTerms} />}

    {isProcessed && <DetailList icon={Sparkles} title="Sustainability topics" items={sustainabilityTopics} />}

    {isProcessed && <SectionList items={policySections} />}

    {isProcessed && <CommitmentList items={keyCommitments} />}

    {isProcessed && <ExcerptList items={keyExcerpts} />}

    <div className="detail-section"><h3>Structured JSON</h3><pre>{structuredJson}</pre></div>

    <div className="detail-section"><h3>Metadata</h3><div className="metadata-grid">
      <span>File type<strong>{document.type}</strong></span>
      <span>Pages<strong>{docInfo?.page_count || meta?.page_count || document.pages || '—'}</strong></span>
      <span>Word count<strong>{meta?.word_count || document.words || '—'}</strong></span>
      <span>Line count<strong>{meta?.line_count ?? '—'}</strong></span>
      <span>Extraction method<strong>{document.method}</strong></span>
      <span>Confidence<strong>{document.confidence != null ? `${Math.round(document.confidence * 100)}%` : '—'}</strong></span>
      <span>Processed at<strong>{meta?.processed_timestamp ? new Date(meta.processed_timestamp).toLocaleString() : document.uploaded}</strong></span>
      <span>File size<strong>{document.size}</strong></span>
    </div></div>

    <div className="hash-block"><span>SHA-256 integrity hash</span><strong>{document.hash}</strong></div>
  </aside></div>;
}

export default App;
