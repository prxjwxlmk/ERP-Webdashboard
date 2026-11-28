const express  = require('express');
const fs       = require('fs');
const path     = require('path');
const crypto   = require('crypto');
const os       = require('os');
const Database = require('better-sqlite3');
const multer   = require('multer');
const nodemailer = require('nodemailer');

const app     = express();
const PORT    = Number(process.env.PORT) || 8080;
const DB_FILE    = process.env.DB_FILE ? path.resolve(process.env.DB_FILE) : path.join(__dirname, 'motorstock.db');
const AUTH_FILE  = path.join(__dirname, 'auth.json');
const ALERT_FILE = path.join(__dirname, 'alert-config.json');
const UPLOADS_DIR  = path.join(__dirname, 'uploads');

// ── Create upload folder if it doesn't exist ────────────────────
fs.mkdirSync(UPLOADS_DIR,   { recursive: true });

app.use(express.static(__dirname));
app.use(express.json({ limit: '20mb' }));

// JSON body parser error handling
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body too large' });
  }
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }
  next(err);
});

// ── Serve uploaded images ─────────────────────────────────────────
app.use('/uploads', express.static(UPLOADS_DIR));

// ════════════════════════════════════════════════════
// MULTER — image upload config (materials/motors)
// ════════════════════════════════════════════════════
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const ext    = path.extname(file.originalname).toLowerCase();
    const prefix = req.query.type === 'motor' ? 'mot' : 'mat';
    const unique = crypto.randomBytes(8).toString('hex');
    cb(null, `${prefix}_${unique}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) cb(null, true);
    else cb(new Error('Images only (jpg, png, gif, webp)'));
  }
});

// ════════════════════════════════════════════════════
// DATABASE SETUP
// ════════════════════════════════════════════════════
const db = new Database(DB_FILE);

// WAL mode = multiple people can read at the same time,
// and a crash mid-write won't corrupt the database
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS materials (
    id         INTEGER PRIMARY KEY,
    name       TEXT    NOT NULL,
    unit       TEXT    NOT NULL,
    qty        REAL    NOT NULL DEFAULT 0,
    min_qty    REAL    NOT NULL DEFAULT 0,
    category   TEXT    NOT NULL DEFAULT 'General',
    type       TEXT    NOT NULL DEFAULT 'raw',
    image      TEXT    NOT NULL DEFAULT '',
    created_at TEXT    DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS motors (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    power      TEXT DEFAULT '',
    frame      TEXT DEFAULT '',
    image      TEXT NOT NULL DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS bom (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    motor_id    INTEGER NOT NULL REFERENCES motors(id)    ON DELETE CASCADE,
    material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
    qty_per     REAL    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS productions (
    id         INTEGER PRIMARY KEY,
    motor_id   INTEGER,
    motor_name TEXT    NOT NULL,
    qty        INTEGER NOT NULL,
    prod_date  TEXT    NOT NULL,
    timestamp  TEXT    NOT NULL,
    logged_by  TEXT    DEFAULT '—'
  );

  CREATE TABLE IF NOT EXISTS activity_log (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    ts   TEXT NOT NULL,
    type TEXT NOT NULL,
    msg  TEXT NOT NULL,
    by   TEXT DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS id_counter (
    name  TEXT PRIMARY KEY,
    value INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS stock_in (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    material_id         INTEGER NOT NULL,
    material_name       TEXT    NOT NULL,
    qty_received        REAL    NOT NULL,
    invoice_no          TEXT    NOT NULL DEFAULT '',
    received_date       TEXT    NOT NULL,
    timestamp           TEXT    NOT NULL,
    received_by         TEXT    NOT NULL DEFAULT '—',
    notes               TEXT    NOT NULL DEFAULT '',
    payment_reminder_sent INTEGER NOT NULL DEFAULT 0,
    po_item_id          INTEGER DEFAULT NULL,
    allocated_order_qty REAL    NOT NULL DEFAULT 0,
    stock_yard_qty      REAL    NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS material_process_bom (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    output_material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
    input_material_id  INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
    qty_required      REAL    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS material_processing_log (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    output_material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
    qty_produced      REAL    NOT NULL,
    timestamp         TEXT    NOT NULL,
    processed_by      TEXT    NOT NULL DEFAULT '—'
  );

  CREATE TABLE IF NOT EXISTS vendors (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    name           TEXT    NOT NULL,
    contact_person TEXT    NOT NULL DEFAULT '',
    phone          TEXT    NOT NULL DEFAULT '',
    email          TEXT    NOT NULL DEFAULT '',
    address        TEXT    NOT NULL DEFAULT '',
    gst_no         TEXT    NOT NULL DEFAULT '',
    notes          TEXT    NOT NULL DEFAULT '',
    created_by     TEXT    NOT NULL DEFAULT '',
    created_at     TEXT    DEFAULT (datetime('now','localtime')),
    updated_at     TEXT    DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS numbering_settings (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    type            TEXT    NOT NULL UNIQUE,
    prefix          TEXT    NOT NULL,
    separator       TEXT    NOT NULL DEFAULT '-',
    year_format     TEXT    NOT NULL DEFAULT 'YYYY',
    counter_digits  INTEGER NOT NULL DEFAULT 3,
    current_counter INTEGER NOT NULL DEFAULT 0,
    reset_yearly    INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS orders (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    order_no             TEXT    NOT NULL UNIQUE,
    customer_name        TEXT    NOT NULL,
    customer_code        TEXT    NOT NULL DEFAULT '',
    customer_contact     TEXT    NOT NULL DEFAULT '',
    customer_order_no    TEXT    NOT NULL DEFAULT '',
    customer_order_date  TEXT    NOT NULL DEFAULT '',
    quotation_no         TEXT    NOT NULL DEFAULT '',
    quotation_date       TEXT    NOT NULL DEFAULT '',
    motor_id             INTEGER NOT NULL,
    motor_name           TEXT    NOT NULL,
    qty                  INTEGER NOT NULL,
    unit_price           REAL    NOT NULL DEFAULT 0,
    total_price          REAL    NOT NULL DEFAULT 0,
    delivery_requested   TEXT    NOT NULL DEFAULT '',
    delivery_confirmed   TEXT    NOT NULL DEFAULT '',
    status               TEXT    NOT NULL DEFAULT 'Booked',
    notes                TEXT    NOT NULL DEFAULT '',
    booked_by            TEXT    NOT NULL DEFAULT '—',
    created_at           TEXT    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS order_bom (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id      INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    material_id   INTEGER NOT NULL,
    material_name TEXT    NOT NULL,
    unit          TEXT    NOT NULL DEFAULT '',
    qty_per       REAL    NOT NULL,
    required_qty  REAL    NOT NULL,
    tagged_qty    REAL    NOT NULL DEFAULT 0,
    shortfall_qty REAL    NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS purchase_proposals (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    proposal_no      TEXT    NOT NULL UNIQUE,
    proposal_type    TEXT    NOT NULL DEFAULT 'order_shortfall',
    order_id         INTEGER REFERENCES orders(id) ON DELETE SET NULL,
    order_no         TEXT    NOT NULL DEFAULT '',
    department       TEXT    NOT NULL DEFAULT 'Motor Manufacturing',
    source_type      TEXT    NOT NULL DEFAULT 'Indigenous',
    type_recommended TEXT    NOT NULL DEFAULT 'Standardised',
    ref_type         TEXT    NOT NULL DEFAULT 'WO',
    ref_no           TEXT    NOT NULL DEFAULT '',
    ref_date         TEXT    NOT NULL DEFAULT '',
    enquiry_mode     TEXT    NOT NULL DEFAULT 'Written',
    enquiry_summary  TEXT    NOT NULL DEFAULT '{}',
    import_details   TEXT    NOT NULL DEFAULT '{}',
    remarks          TEXT    NOT NULL DEFAULT '',
    status           TEXT    NOT NULL DEFAULT 'Draft',
    approved_by      TEXT    NOT NULL DEFAULT '',
    approved_at      TEXT    NOT NULL DEFAULT '',
    audit_status     TEXT    NOT NULL DEFAULT 'not_required',
    audit_notes      TEXT    NOT NULL DEFAULT '',
    dept_reply       TEXT    NOT NULL DEFAULT '',
    approval_remarks TEXT    NOT NULL DEFAULT '',
    selected_quote_slot INTEGER NOT NULL DEFAULT 0,
    created_by       TEXT    NOT NULL DEFAULT '—',
    created_at       TEXT    NOT NULL,
    updated_at       TEXT    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS purchase_proposal_items (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    proposal_id   INTEGER NOT NULL REFERENCES purchase_proposals(id) ON DELETE CASCADE,
    material_id   INTEGER NOT NULL,
    description   TEXT    NOT NULL,
    unit          TEXT    NOT NULL DEFAULT '',
    desn_type     TEXT    NOT NULL DEFAULT '',
    annual_req    REAL    NOT NULL DEFAULT 0,
    reorder_level REAL    NOT NULL DEFAULT 0,
    stock_as_at   REAL    NOT NULL DEFAULT 0,
    qty_pending   REAL    NOT NULL DEFAULT 0,
    qty_proposed  REAL    NOT NULL,
    target_date   TEXT    NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS purchase_proposal_quotes (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    proposal_id        INTEGER NOT NULL REFERENCES purchase_proposals(id) ON DELETE CASCADE,
    slot               INTEGER NOT NULL,
    vendor_id          INTEGER,
    supplier_name      TEXT    NOT NULL DEFAULT '',
    previous_po_no     TEXT    NOT NULL DEFAULT '',
    previous_price     REAL    NOT NULL DEFAULT 0,
    discount_allowed   TEXT    NOT NULL DEFAULT '',
    quoted_items       TEXT    NOT NULL DEFAULT '[]',
    price_variation    TEXT    NOT NULL DEFAULT 'Firm',
    packing_forwarding TEXT    NOT NULL DEFAULT '',
    freight            TEXT    NOT NULL DEFAULT '',
    insurance          TEXT    NOT NULL DEFAULT '',
    excise_duty        TEXT    NOT NULL DEFAULT '',
    gst_igst           TEXT    NOT NULL DEFAULT '',
    discount           TEXT    NOT NULL DEFAULT '',
    total_order_value  REAL    NOT NULL DEFAULT 0,
    delivery_terms     TEXT    NOT NULL DEFAULT '',
    payment_terms      TEXT    NOT NULL DEFAULT '',
    penalty_clause     TEXT    NOT NULL DEFAULT '',
    drawing_supplied   TEXT    NOT NULL DEFAULT 'No',
    test_certificate   TEXT    NOT NULL DEFAULT 'No',
    other_terms        TEXT    NOT NULL DEFAULT '',
    is_selected        INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS purchase_orders (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    po_no          TEXT    NOT NULL UNIQUE,
    proposal_id    INTEGER NOT NULL REFERENCES purchase_proposals(id),
    proposal_no    TEXT    NOT NULL,
    order_id       INTEGER NOT NULL,
    order_no       TEXT    NOT NULL,
    vendor_id      INTEGER,
    vendor_name    TEXT    NOT NULL,
    payment_terms  TEXT    NOT NULL DEFAULT '',
    delivery_terms TEXT    NOT NULL DEFAULT '',
    total_value    REAL    NOT NULL DEFAULT 0,
    status         TEXT    NOT NULL DEFAULT 'Issued',
    notes          TEXT    NOT NULL DEFAULT '',
    created_by     TEXT    NOT NULL DEFAULT '—',
    created_at     TEXT    NOT NULL
  );

  CREATE TABLE IF NOT EXISTS purchase_order_items (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    po_id        INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
    material_id  INTEGER NOT NULL,
    description  TEXT    NOT NULL,
    unit         TEXT    NOT NULL DEFAULT '',
    qty_ordered  REAL    NOT NULL,
    qty_received REAL    NOT NULL DEFAULT 0,
    unit_price   REAL    NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS work_orders (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    wo_no           TEXT    NOT NULL UNIQUE,
    order_id        INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    order_no        TEXT    NOT NULL,
    customer_name   TEXT    NOT NULL,
    motor_id        INTEGER NOT NULL,
    motor_name      TEXT    NOT NULL,
    motor_no        TEXT    NOT NULL DEFAULT '',
    qty             INTEGER NOT NULL,
    specs           TEXT    NOT NULL DEFAULT '{}',
    handover_log    TEXT    NOT NULL DEFAULT '{}',
    status          TEXT    NOT NULL DEFAULT 'Issued',
    md_signed_by    TEXT    NOT NULL DEFAULT '',
    md_signed_at    TEXT    NOT NULL DEFAULT '',
    md_remarks      TEXT    NOT NULL DEFAULT '',
    issued_by       TEXT    NOT NULL DEFAULT '—',
    created_at      TEXT    NOT NULL,
    updated_at      TEXT    NOT NULL
  );
`);

// ── Add image and type columns to existing tables if missing ──────
// SQLite ALTER TABLE does not support IF NOT EXISTS,
// so try/catch silently skips if the column already exists
try { db.exec("ALTER TABLE materials ADD COLUMN image TEXT NOT NULL DEFAULT ''"); } catch(e) {}
try { db.exec("ALTER TABLE materials ADD COLUMN type TEXT NOT NULL DEFAULT 'raw'"); } catch(e) {}
try { db.exec("ALTER TABLE motors    ADD COLUMN image TEXT NOT NULL DEFAULT ''"); } catch(e) {}
try { db.exec('ALTER TABLE stock_in ADD COLUMN payment_reminder_sent INTEGER NOT NULL DEFAULT 0'); } catch(e) {}

// Seed id counter on first run
if (!db.prepare("SELECT value FROM id_counter WHERE name='nextId'").get()) {
  db.prepare("INSERT INTO id_counter (name,value) VALUES ('nextId',1)").run();
}

// ── Add production extra columns if missing ──────
try { db.exec("ALTER TABLE productions ADD COLUMN invoice TEXT DEFAULT '—'"); } catch(e) {}
try { db.exec("ALTER TABLE productions ADD COLUMN customer_name TEXT DEFAULT '—'"); } catch(e) {}
try { db.exec("ALTER TABLE productions ADD COLUMN customer_contact TEXT DEFAULT '—'"); } catch(e) {}
try { db.exec("ALTER TABLE productions ADD COLUMN received_date TEXT DEFAULT '—'"); } catch(e) {}
try { db.exec("ALTER TABLE productions ADD COLUMN delivery_date TEXT DEFAULT '—'"); } catch(e) {}
try { db.exec("ALTER TABLE purchase_proposals ADD COLUMN approval_remarks TEXT NOT NULL DEFAULT ''"); } catch(e) {}
try { db.exec("ALTER TABLE purchase_proposals ADD COLUMN selected_quote_slot INTEGER NOT NULL DEFAULT 0"); } catch(e) {}
try { db.exec("ALTER TABLE purchase_proposals ADD COLUMN proposal_type TEXT NOT NULL DEFAULT 'order_shortfall'"); } catch(e) {}
try { db.exec("ALTER TABLE work_orders ADD COLUMN md_signed_by TEXT NOT NULL DEFAULT ''"); } catch(e) {}
try { db.exec("ALTER TABLE work_orders ADD COLUMN md_signed_at TEXT NOT NULL DEFAULT ''"); } catch(e) {}
try { db.exec("ALTER TABLE work_orders ADD COLUMN md_remarks TEXT NOT NULL DEFAULT ''"); } catch(e) {}
try { db.exec("ALTER TABLE stock_in ADD COLUMN po_item_id INTEGER DEFAULT NULL"); } catch(e) {}
try { db.exec("ALTER TABLE stock_in ADD COLUMN allocated_order_qty REAL NOT NULL DEFAULT 0"); } catch(e) {}
try { db.exec("ALTER TABLE stock_in ADD COLUMN stock_yard_qty REAL NOT NULL DEFAULT 0"); } catch(e) {}

// Allow NULL order_id on purchase_proposals for standalone/general proposals
try {
  const ppCols = db.prepare("PRAGMA table_info(purchase_proposals)").all();
  const oidCol = ppCols.find(c => c.name === 'order_id');
  if (oidCol && oidCol.notnull === 1) {
    db.pragma('foreign_keys = OFF');
    db.transaction(() => {
      db.exec(`
        CREATE TABLE purchase_proposals_new (
          id                  INTEGER PRIMARY KEY AUTOINCREMENT,
          proposal_no         TEXT    NOT NULL UNIQUE,
          proposal_type       TEXT    NOT NULL DEFAULT 'order_shortfall',
          order_id            INTEGER REFERENCES orders(id) ON DELETE SET NULL,
          order_no            TEXT    NOT NULL DEFAULT '',
          department          TEXT    NOT NULL DEFAULT 'Motor Manufacturing',
          source_type         TEXT    NOT NULL DEFAULT 'Indigenous',
          type_recommended    TEXT    NOT NULL DEFAULT 'Standardised',
          ref_type            TEXT    NOT NULL DEFAULT 'WO',
          ref_no              TEXT    NOT NULL DEFAULT '',
          ref_date            TEXT    NOT NULL DEFAULT '',
          enquiry_mode        TEXT    NOT NULL DEFAULT 'Written',
          enquiry_summary     TEXT    NOT NULL DEFAULT '{}',
          import_details      TEXT    NOT NULL DEFAULT '{}',
          remarks             TEXT    NOT NULL DEFAULT '',
          status              TEXT    NOT NULL DEFAULT 'Draft',
          approved_by         TEXT    NOT NULL DEFAULT '',
          approved_at         TEXT    NOT NULL DEFAULT '',
          audit_status        TEXT    NOT NULL DEFAULT 'not_required',
          audit_notes         TEXT    NOT NULL DEFAULT '',
          dept_reply          TEXT    NOT NULL DEFAULT '',
          approval_remarks    TEXT    NOT NULL DEFAULT '',
          selected_quote_slot INTEGER NOT NULL DEFAULT 0,
          created_by          TEXT    NOT NULL DEFAULT '—',
          created_at          TEXT    NOT NULL,
          updated_at          TEXT    NOT NULL
        );
        INSERT INTO purchase_proposals_new (
          id, proposal_no, proposal_type, order_id, order_no, department, source_type, type_recommended,
          ref_type, ref_no, ref_date, enquiry_mode, enquiry_summary, import_details, remarks, status,
          approved_by, approved_at, audit_status, audit_notes, dept_reply, approval_remarks,
          selected_quote_slot, created_by, created_at, updated_at
        )
        SELECT
          id, proposal_no, COALESCE(proposal_type, 'order_shortfall'), order_id, order_no, department,
          source_type, type_recommended, ref_type, ref_no, ref_date, enquiry_mode, enquiry_summary,
          import_details, remarks, status, approved_by, approved_at, audit_status, audit_notes, dept_reply,
          COALESCE(approval_remarks, ''), COALESCE(selected_quote_slot, 0), created_by, created_at, updated_at
        FROM purchase_proposals;
        DROP TABLE purchase_proposals;
        ALTER TABLE purchase_proposals_new RENAME TO purchase_proposals;
      `);
    })();
    db.pragma('foreign_keys = ON');
  }
} catch (e) {
  console.error('Migration purchase_proposals nullable order_id:', e.message);
  db.pragma('foreign_keys = ON');
}

// ── Seed default numbering settings if empty ──────
if (!db.prepare("SELECT id FROM numbering_settings WHERE type='proposal'").get()) {
  const insNum = db.prepare("INSERT INTO numbering_settings (type,prefix,separator,year_format,counter_digits,current_counter,reset_yearly) VALUES (?,?,?,?,?,?,?)");
  insNum.run('proposal',   'PP', '-', 'YYYY', 3, 0, 1);
  insNum.run('po',         'PO', '-', 'YYYY', 3, 0, 1);
  insNum.run('work_order', 'WO', '-', 'YYYY', 3, 0, 1);
}
if (!db.prepare("SELECT id FROM numbering_settings WHERE type='order'").get()) {
  db.prepare("INSERT INTO numbering_settings (type,prefix,separator,year_format,counter_digits,current_counter,reset_yearly) VALUES (?,?,?,?,?,?,?)")
    .run('order', 'MO', '-', 'YYYY', 3, 0, 1);
}

// ════════════════════════════════════════════════════
// AUTH
// ════════════════════════════════════════════════════
const DEFAULT_AUTH = {
  admin:       { password:'admin123',     role:'admin',       label:'Admin'                 },
  marketing:   { password:'marketing123', role:'marketing',   label:'Marketing'             },
  procurement: { password:'procure123',   role:'procurement', label:'Procurement'           },
  md:          { password:'md123',        role:'md',          label:'Managing Director'     },
  store:       { password:'store123',     role:'store',       label:'Stores'                },
  production:  { password:'prod123',      role:'production',  label:'Production Supervisor' },
  viewer:      { password:'view123',      role:'viewer',      label:'Viewer'                }
};

function loadAuth() {
  if (fs.existsSync(AUTH_FILE)) {
    const saved = JSON.parse(fs.readFileSync(AUTH_FILE,'utf8'));
    let changed = false;
    if ('transformer' in saved) {
      delete saved.transformer; // transformer module removed — ignore any leftover login
      changed = true;
    }
    for (const [key, val] of Object.entries(DEFAULT_AUTH)) {
      if (!saved[key]) {
        saved[key] = val;
        changed = true;
      }
    }
    if (changed) fs.writeFileSync(AUTH_FILE, JSON.stringify(saved, null, 2));
    return saved;
  }
  fs.writeFileSync(AUTH_FILE, JSON.stringify(DEFAULT_AUTH, null, 2));
  return DEFAULT_AUTH;
}

const DEFAULT_ALERT_CONFIG = {
  enabled: false,
  smtpUser: '',
  smtpPass: '',
  recipients: '',
  lastImmediate: '',
  lastDaily: '',
  lastImmediateHash: '',
  lastDailyKey: ''
};

const ALERT_TIMEZONE = 'Asia/Kolkata';
const ALERT_CHECK_INTERVAL_MS = 60 * 1000;
const ALERT_IMMEDIATE_COOLDOWN_MS = 60 * 60 * 1000;

function loadAlertConfig() {
  if (!fs.existsSync(ALERT_FILE)) {
    fs.writeFileSync(ALERT_FILE, JSON.stringify(DEFAULT_ALERT_CONFIG, null, 2));
    return { ...DEFAULT_ALERT_CONFIG };
  }

  try {
    const saved = JSON.parse(fs.readFileSync(ALERT_FILE, 'utf8'));
    return { ...DEFAULT_ALERT_CONFIG, ...saved };
  } catch (err) {
    console.error('Alert config read error:', err.message);
    return { ...DEFAULT_ALERT_CONFIG };
  }
}

function saveAlertConfigFile(config) {
  const next = { ...DEFAULT_ALERT_CONFIG, ...config };
  fs.writeFileSync(ALERT_FILE, JSON.stringify(next, null, 2));
  return next;
}

function parseRecipients(value = '') {
  return [...new Set(
    String(value)
      .split(',')
      .map(v => v.trim())
      .filter(Boolean)
  )];
}

function validateAlertConfig(config, { forTest = false } = {}) {
  const recipients = parseRecipients(config.recipients);
  const needsMailSettings = Boolean(config.enabled || forTest);

  if (!needsMailSettings) return null;
  if (!config.smtpUser) return 'Gmail address is required';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(config.smtpUser)) return 'Enter a valid Gmail address';
  if (!/gmail\.com$/i.test(config.smtpUser)) return 'Use a Gmail address as the sender';
  if (!config.smtpPass) return 'Gmail App Password is required';
  if (config.smtpPass.replace(/\s+/g, '').length !== 16) return 'App Password must be 16 characters (spaces are okay)';
  if (!recipients.length) return 'Enter at least one recipient email address';

  return null;
}

function createAlertTransport(config) {
  return nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: config.smtpUser,
      pass: config.smtpPass.replace(/\s+/g, '')
    }
  });
}

function getAlertErrorMessage(err) {
  if (!err) return 'Unknown email error';
  if (err.code === 'EAUTH') {
    return 'Gmail rejected the login. Recheck the Gmail address and 16-character App Password.';
  }
  if (['ESOCKET', 'ETIMEDOUT', 'ECONNECTION', 'ENOTFOUND', 'EAI_AGAIN'].includes(err.code)) {
    return 'Could not reach Gmail SMTP. Check internet access or firewall rules for smtp.gmail.com.';
  }

  const raw = String(err.response || err.message || err);
  return raw.length > 220 ? raw.slice(0, 217) + '...' : raw;
}

function getAlertNowInfo(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ALERT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(date);

  const get = type => parts.find(p => p.type === type)?.value || '';

  return {
    iso: date.toISOString(),
    dateKey: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour') || 0),
    minute: Number(get('minute') || 0),
    display: new Intl.DateTimeFormat('en-IN', {
      timeZone: ALERT_TIMEZONE,
      dateStyle: 'medium',
      timeStyle: 'short'
    }).format(date)
  };
}

function getLowStockMaterials() {
  return db.prepare(`
    SELECT id, name, unit, qty, min_qty AS min, category
    FROM materials
    WHERE min_qty > 0 AND qty <= min_qty
    ORDER BY
      CASE WHEN qty = 0 THEN 0 ELSE 1 END,
      (qty - min_qty),
      name COLLATE NOCASE
  `).all().map(m => ({
    ...m,
    status: m.qty === 0 ? 'OUT OF STOCK' : 'LOW'
  }));
}

function getLowStockSnapshotHash(materials) {
  const snapshot = materials.map(m => ({
    id: m.id,
    qty: Number(m.qty),
    min: Number(m.min),
    status: m.status
  }));
  return crypto.createHash('sha1').update(JSON.stringify(snapshot)).digest('hex');
}

function formatLowStockLines(materials) {
  if (!materials.length) return ['All materials are above their minimum threshold.'];
  return materials.map((m, index) =>
    `${index + 1}. ${m.name} — ${m.qty} ${m.unit} in stock, minimum ${m.min} ${m.unit} (${m.status})`
  );
}

function getDuePaymentStockInEntries() {
  return db.prepare(`
    SELECT si.id, si.material_id AS materialId, si.material_name AS materialName,
           si.qty_received AS qtyReceived, si.invoice_no AS invoiceNo,
           si.received_date AS receivedDate, m.unit, m.type
    FROM stock_in si
    LEFT JOIN materials m ON m.id = si.material_id
    WHERE si.payment_reminder_sent = 0
      AND date(si.received_date) <= date('now','-45 days')
      AND (m.type = 'raw' OR m.type IS NULL)
    ORDER BY si.received_date
  `).all();
}

function formatPaymentReminderLines(entries) {
  if (!entries.length) return ['No raw material stock-in entries are due for payment reminder.'];
  return entries.map((entry, index) => {
    const invoiceText = entry.invoiceNo ? ` · Invoice: ${entry.invoiceNo}` : '';
    return `${index + 1}. ${entry.materialName} — ${entry.qtyReceived} ${entry.unit || ''}${invoiceText} · Received: ${entry.receivedDate}`;
  });
}

async function sendConfiguredEmail(config, subject, lines) {
  const transporter = createAlertTransport(config);
  const recipients = parseRecipients(config.recipients);
  const text = Array.isArray(lines) ? lines.join('\n') : String(lines);

  await transporter.sendMail({
    from: `"MotorStock Alerts" <${config.smtpUser}>`,
    to: recipients.join(', '),
    subject,
    text
  });
}

function insertSystemLog(message) {
  try {
    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      new Date().toLocaleString('en-IN'),
      'add',
      message,
      'System'
    );
  } catch (err) {
    console.error('Alert activity log error:', err.message);
  }
}

let alertCheckRunning = false;
let alertCheckQueued = false;

async function runAlertChecks(reason = 'scheduled') {
  const config = loadAlertConfig();
  const validationError = validateAlertConfig(config);
  if (!config.enabled || validationError) return;

  const nowInfo = getAlertNowInfo();
  const lowStock = getLowStockMaterials();
  const duePayments = getDuePaymentStockInEntries();
  let updated = false;
  let dailySent = false;

  if (!lowStock.length && config.lastImmediateHash) {
    config.lastImmediateHash = '';
    updated = true;
  }

  if (duePayments.length) {
    const subject = `[MotorStock] Supplier payment reminder - ${duePayments.length} raw stock-in entry(ies) due`;
    const lines = [
      'MotorStock supplier payment reminder',
      `Time: ${nowInfo.display} (${ALERT_TIMEZONE})`,
      '',
      'The following raw material entries were received 45 or more days ago and are due for payment:',
      '',
      ...formatPaymentReminderLines(duePayments)
    ];

    try {
      await sendConfiguredEmail(config, subject, lines);
      const mark = db.prepare('UPDATE stock_in SET payment_reminder_sent = 1 WHERE id = ?');
      duePayments.forEach(entry => mark.run(entry.id));
      updated = true;
      insertSystemLog(`Payment reminder email sent (${duePayments.length} raw stock-in entry(ies))`);
    } catch (err) {
      console.error(`Payment reminder email failed [${reason}]:`, getAlertErrorMessage(err));
    }
  }

  const dailyDue = nowInfo.hour >= 8 && config.lastDailyKey !== nowInfo.dateKey;
  if (dailyDue) {
    const outCount = lowStock.filter(m => m.status === 'OUT OF STOCK').length;
    const subject = lowStock.length
      ? `[MotorStock] Daily low-stock summary - ${lowStock.length} item(s) need attention`
      : '[MotorStock] Daily stock summary - all materials above threshold';

    const lines = [
      'MotorStock daily summary',
      `Time: ${nowInfo.display} (${ALERT_TIMEZONE})`,
      '',
      `Low / out-of-stock items: ${lowStock.length}`,
      `Out of stock: ${outCount}`,
      ''
    ];

    lines.push(...formatLowStockLines(lowStock));

    try {
      await sendConfiguredEmail(config, subject, lines);
      config.lastDaily = nowInfo.iso;
      config.lastDailyKey = nowInfo.dateKey;
      updated = true;
      dailySent = true;
      insertSystemLog(`Daily stock summary email sent (${lowStock.length} item(s) need attention)`);
    } catch (err) {
      console.error(`Daily alert email failed [${reason}]:`, getAlertErrorMessage(err));
    }
  }

  if (lowStock.length && !dailySent) {
    const lowHash = getLowStockSnapshotHash(lowStock);
    const lastImmediateMs = config.lastImmediate ? Date.parse(config.lastImmediate) : 0;
    const cooldownPassed = !lastImmediateMs || (Date.now() - lastImmediateMs) >= ALERT_IMMEDIATE_COOLDOWN_MS;
    const changedSinceLastAlert = lowHash !== config.lastImmediateHash;

    if (changedSinceLastAlert && cooldownPassed) {
      const outCount = lowStock.filter(m => m.status === 'OUT OF STOCK').length;
      const subject = `[MotorStock] Low stock alert - ${lowStock.length} item(s) need attention`;
      const lines = [
        'MotorStock immediate low-stock alert',
        `Time: ${nowInfo.display} (${ALERT_TIMEZONE})`,
        '',
        `${lowStock.length} item(s) are now at or below their minimum threshold.`,
        `Out of stock: ${outCount}`,
        ''
      ];

      lines.push(...formatLowStockLines(lowStock));

      try {
        await sendConfiguredEmail(config, subject, lines);
        config.lastImmediate = nowInfo.iso;
        config.lastImmediateHash = lowHash;
        updated = true;
        insertSystemLog(`Immediate low-stock email sent (${lowStock.length} item(s) need attention)`);
      } catch (err) {
        console.error(`Immediate alert email failed [${reason}]:`, getAlertErrorMessage(err));
      }
    }
  }

  if (updated) {
    saveAlertConfigFile(config);
  }
}

function queueAlertCheck(reason = 'scheduled') {
  if (alertCheckRunning) {
    alertCheckQueued = true;
    return;
  }

  alertCheckRunning = true;
  Promise.resolve()
    .then(() => runAlertChecks(reason))
    .catch(err => {
      console.error(`Alert check failed [${reason}]:`, err);
    })
    .finally(() => {
      alertCheckRunning = false;
      if (alertCheckQueued) {
        alertCheckQueued = false;
        queueAlertCheck('queued');
      }
    });
}

// ════════════════════════════════════════════════════
// SESSIONS (in-memory, 8 hour TTL)
// ════════════════════════════════════════════════════
const sessions = {};
const SESSION_TTL = 8 * 60 * 60 * 1000;

function createSession(role, label) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions[token] = { role, label, createdAt: Date.now() };
  return token;
}

function getSession(token) {
  const s = sessions[token];
  if (!s) return null;
  if (Date.now() - s.createdAt > SESSION_TTL) { delete sessions[token]; return null; }
  return s;
}

setInterval(() => {
  const now = Date.now();
  for (const t in sessions) if (now - sessions[t].createdAt > SESSION_TTL) delete sessions[t];
}, 60 * 60 * 1000);

function requireAuth(roles) {
  return (req, res, next) => {
    const s = getSession(req.headers['x-session-token']);
    if (!s) return res.status(401).json({ error: 'Not logged in' });
    if (roles && !roles.includes(s.role)) return res.status(403).json({ error: 'Access denied' });
    req.session = s;
    next();
  };
}

// ════════════════════════════════════════════════════
// IMAGE UPLOAD ROUTES
// ════════════════════════════════════════════════════

// POST /api/upload?type=material  or  ?type=motor
// Returns: { url: '/uploads/mat_abc123.jpg' }
app.post('/api/upload',
  requireAuth(['admin', 'store']),
  upload.single('image'),
  (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file received' });
    res.json({ url: `/uploads/${req.file.filename}` });
  }
);

// DELETE /api/upload/:filename
// Deletes the file from disk when a material/motor is removed
app.delete('/api/upload/:filename', requireAuth(['admin', 'store']), (req, res) => {
  const filename = req.params.filename;
  // Block path traversal — only simple filenames allowed
  if (!/^[a-zA-Z0-9_\-\.]+$/.test(filename))
    return res.status(400).json({ error: 'Invalid filename' });
  const filePath = path.join(UPLOADS_DIR, filename);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  res.json({ success: true });
});

// ════════════════════════════════════════════════════
// LOGIN ROUTES
// ════════════════════════════════════════════════════
app.post('/api/login', (req, res) => {
  const { role, password } = req.body;
  const auth  = loadAuth();
  const entry = auth[role];
  if (!entry || entry.password !== password)
    return res.status(401).json({ error: 'Incorrect role or password' });
  const token = createSession(entry.role, entry.label);
  res.json({ token, role: entry.role, label: entry.label });
});

app.post('/api/logout', (req, res) => {
  const token = req.headers['x-session-token'];
  if (token) delete sessions[token];
  res.json({ success: true });
});

app.get('/api/me', (req, res) => {
  const s = getSession(req.headers['x-session-token']);
  if (!s) return res.status(401).json({ error: 'Not logged in' });
  res.json({ role: s.role, label: s.label });
});

app.post('/api/change-password', requireAuth(['admin']), (req, res) => {
  const { role, newPassword } = req.body;
  if (!role || !newPassword || newPassword.length < 5)
    return res.status(400).json({ error: 'Password must be at least 5 characters' });
  const auth = loadAuth();
  if (!auth[role]) return res.status(404).json({ error: 'Role not found' });
  auth[role].password = newPassword;
  fs.writeFileSync(AUTH_FILE, JSON.stringify(auth, null, 2));
  res.json({ success: true });
});

// ════════════════════════════════════════════════════
// DATA — READ  (image column added)
// ════════════════════════════════════════════════════
app.get('/api/data', requireAuth(null), (req, res) => {
  try {
    const materials = db.prepare(
      'SELECT id, name, unit, qty, min_qty AS min, category, type, image FROM materials ORDER BY id'
    ).all();

    const motors = db.prepare(
      'SELECT id, name, power, frame, image FROM motors ORDER BY id'
    ).all();

    const bomRows = db.prepare(
      'SELECT motor_id, material_id AS materialId, qty_per AS qtyPer FROM bom'
    ).all();

    // Attach BOM array to each motor
    motors.forEach(m => {
      m.bom = bomRows
        .filter(b => b.motor_id === m.id)
        .map(b => ({ materialId: b.materialId, qtyPer: b.qtyPer }));
    });

    const productions = db.prepare(
      `SELECT id, motor_id AS motorId, motor_name AS motorName,
              qty, prod_date AS date, timestamp, logged_by AS loggedBy,
              invoice, customer_name AS customerName,
              customer_contact AS customerContact,
              received_date AS receivedDate,
              delivery_date AS deliveryDate
       FROM productions ORDER BY id`
    ).all();

    const logRows = db.prepare(
      'SELECT ts, type, msg, by FROM activity_log ORDER BY id DESC LIMIT 200'
    ).all();

    const counter = db.prepare("SELECT value FROM id_counter WHERE name='nextId'").get();

    res.json({
      materials,
      motors,
      productions,
      log: logRows,
      nextId: counter ? counter.value : 1
    });

  } catch (err) {
    console.error('GET /api/data error:', err.message);
    res.status(500).json({ error: 'Database read failed' });
  }
});

// ════════════════════════════════════════════════════
// MATERIAL PROCESSING ROUTES

app.get('/api/process-bom', requireAuth(null), (req, res) => {
  try {
    const rows = db.prepare(
      `SELECT output_material_id AS outputMaterialId,
              input_material_id AS inputMaterialId,
              qty_required AS qtyRequired
       FROM material_process_bom
       ORDER BY output_material_id, id`
    ).all();
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/process-bom', requireAuth(['admin','production']), (req, res) => {
  const { outputMaterialId, inputs } = req.body;
  const outputId = parseInt(outputMaterialId);
  if (!outputId || !Array.isArray(inputs) || !inputs.length) {
    return res.status(400).json({ error: 'Output material and at least one input material are required' });
  }

  const outputMat = db.prepare('SELECT id, type FROM materials WHERE id = ?').get(outputId);
  if (!outputMat) return res.status(404).json({ error: 'Output material not found' });
  if (outputMat.type !== 'processed') return res.status(400).json({ error: 'Output material must be processed type' });

  const validInputs = inputs.map(item => ({
    materialId: parseInt(item.materialId),
    qtyRequired: parseFloat(item.qtyRequired)
  })).filter(item => item.materialId && item.qtyRequired > 0);

  if (!validInputs.length) {
    return res.status(400).json({ error: 'At least one valid input material is required' });
  }

  const invalidInput = validInputs.find(item => !db.prepare('SELECT id, type FROM materials WHERE id = ?').get(item.materialId));
  if (invalidInput) {
    return res.status(404).json({ error: 'One or more input materials were not found' });
  }
  const invalidType = validInputs.find(item => {
    const mat = db.prepare('SELECT type FROM materials WHERE id = ?').get(item.materialId);
    return mat && mat.type !== 'raw';
  });
  if (invalidType) {
    return res.status(400).json({ error: 'Input materials must be raw type' });
  }

  const saveBom = db.transaction(() => {
    db.prepare('DELETE FROM material_process_bom WHERE output_material_id = ?').run(outputId);
    const ins = db.prepare('INSERT INTO material_process_bom (output_material_id, input_material_id, qty_required) VALUES (?,?,?)');
    for (const item of validInputs) {
      ins.run(outputId, item.materialId, item.qtyRequired);
    }
  });

  try {
    saveBom();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/process-run', requireAuth(['admin','production']), (req, res) => {
  const outputId = parseInt(req.body.outputMaterialId);
  const qty      = parseFloat(req.body.qty);
  if (!outputId || !qty || qty <= 0) {
    return res.status(400).json({ error: 'Valid output material and quantity are required' });
  }

  const bom = db.prepare(
    'SELECT input_material_id AS materialId, qty_required AS qtyRequired FROM material_process_bom WHERE output_material_id = ?'
  ).all(outputId);

  if (!bom.length) {
    return res.status(400).json({ error: 'Process BOM not defined for this output material' });
  }

  const outputMat = db.prepare('SELECT id, name, qty, type FROM materials WHERE id = ?').get(outputId);
  if (!outputMat) return res.status(404).json({ error: 'Output material not found' });
  if (outputMat.type !== 'processed') return res.status(400).json({ error: 'Output material must be processed type' });

  const requirements = bom.map(item => ({
    materialId: item.materialId,
    qtyRequired: item.qtyRequired * qty
  }));

  for (const item of requirements) {
    const inv = db.prepare('SELECT id, name, qty FROM materials WHERE id = ?').get(item.materialId);
    if (!inv) return res.status(404).json({ error: 'Input material not found' });
    if (inv.qty < item.qtyRequired) {
      return res.status(400).json({ error: `Insufficient stock for ${inv.name}` });
    }
  }

  const who = req.session.label;
  const now = new Date().toLocaleString('en-IN');

  const runProcess = db.transaction(() => {
    const updInput = db.prepare('UPDATE materials SET qty = qty - ? WHERE id = ?');
    for (const item of requirements) {
      updInput.run(item.qtyRequired, item.materialId);
    }
    db.prepare('UPDATE materials SET qty = qty + ? WHERE id = ?').run(qty, outputId);
    db.prepare(
      'INSERT INTO material_processing_log (output_material_id, qty_produced, timestamp, processed_by) VALUES (?,?,?,?)'
    ).run(outputId, qty, now, who);
    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now,
      'produce',
      `Processed ${qty} qty of ${outputMat.name}`,
      who
    );
  });

  try {
    runProcess();
    const newQty = db.prepare('SELECT qty FROM materials WHERE id = ?').get(outputId).qty;
    queueAlertCheck('process-run');
    res.json({ success: true, newQty, outputMaterialId: outputId, outputMaterialName: outputMat.name, qtyProduced: qty, timestamp: now, processedBy: who });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/process-log', requireAuth(null), (req, res) => {
  try {
    const rows = db.prepare(
      `SELECT mpl.id,
              mpl.output_material_id AS outputMaterialId,
              m.name AS outputMaterialName,
              mpl.qty_produced AS qtyProduced,
              mpl.timestamp,
              mpl.processed_by AS processedBy
       FROM material_processing_log mpl
       LEFT JOIN materials m ON m.id = mpl.output_material_id
       ORDER BY mpl.id DESC`
    ).all();
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DATA — WRITE  (image column saved)
// ════════════════════════════════════════════════════
app.post('/api/data', requireAuth(['admin','store','production','marketing']), (req, res) => {
  const { materials=[], motors=[], productions=[], log=[], nextId } = req.body;

  const saveAll = db.transaction(() => {

    // ── Materials ──────────────────────────────────
    db.prepare('DELETE FROM materials').run();
    const insMat = db.prepare(
      'INSERT INTO materials (id,name,unit,qty,min_qty,category,type,image) VALUES (?,?,?,?,?,?,?,?)'
    );
    for (const m of materials) {
      insMat.run(m.id, m.name, m.unit, m.qty, m.min, m.category, m.type || 'raw', m.image||'');
    }

    // ── Motors + BOM ───────────────────────────────
    db.prepare('DELETE FROM bom').run();
    db.prepare('DELETE FROM motors').run();
    const insMot = db.prepare(
      'INSERT INTO motors (id,name,power,frame,image) VALUES (?,?,?,?,?)'
    );
    const insBom = db.prepare(
      'INSERT INTO bom (motor_id,material_id,qty_per) VALUES (?,?,?)'
    );
    for (const m of motors) {
      insMot.run(m.id, m.name, m.power||'', m.frame||'', m.image||'');
      for (const b of (m.bom||[])) {
        insBom.run(m.id, b.materialId, b.qtyPer);
      }
    }

    // ── Productions ────────────────────────────────
    db.prepare('DELETE FROM productions').run();
    const insProd = db.prepare(
      `INSERT INTO productions (id,motor_id,motor_name,qty,prod_date,timestamp,logged_by,invoice,customer_name,customer_contact,received_date,delivery_date)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    );
    for (const p of productions) {
      insProd.run(p.id, p.motorId||null, p.motorName, p.qty, p.date, p.timestamp, p.loggedBy||'—',
        p.invoice||'—', p.customerName||'—', p.customerContact||'—', p.receivedDate||'—', p.deliveryDate||'—');
    }

    // ── Activity Log ───────────────────────────────
    db.prepare('DELETE FROM activity_log').run();
    const insLog = db.prepare(
      'INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)'
    );
    for (const l of log) {
      insLog.run(l.ts, l.type, l.msg, l.by||'');
    }

    // ── ID Counter ─────────────────────────────────
    if (nextId) {
      db.prepare("UPDATE id_counter SET value=? WHERE name='nextId'").run(nextId);
    }
  });

  try {
    saveAll();
    queueAlertCheck('data-save');
    res.json({ success: true });
  } catch (err) {
    console.error('POST /api/data error:', err.message);
    res.status(500).json({ error: 'Save failed: ' + err.message });
  }
});

// ════════════════════════════════════════════════════
// STOCK-IN ROUTES
// ════════════════════════════════════════════════════

// GET all stock-in records, newest first
app.get('/api/stock-in', requireAuth(null), (req, res) => {
  try {
    const rows = db.prepare(`
      SELECT id, material_id AS materialId, material_name AS materialName,
             qty_received AS qtyReceived, invoice_no AS invoiceNo,
             received_date AS receivedDate, timestamp, received_by AS receivedBy, notes
      FROM stock_in ORDER BY id DESC LIMIT 300
    `).all();
    res.json(rows);
  } catch(err) {
    res.status(500).json({ error: err.message });
  }
});

// POST — record new stock received, increments material qty directly
app.post('/api/stock-in', requireAuth(['admin','store']), (req, res) => {
  const { materialId, qtyReceived, invoiceNo='', receivedDate, notes='' } = req.body;

  if (!materialId || !qtyReceived || qtyReceived <= 0 || !receivedDate)
    return res.status(400).json({ error: 'materialId, qtyReceived and receivedDate are required' });

  const mat = db.prepare('SELECT id, name, qty FROM materials WHERE id=?').get(materialId);
  if (!mat) return res.status(404).json({ error: 'Material not found' });

  const who = req.session.label;
  const now = new Date().toLocaleString('en-IN');

  const doStockIn = db.transaction(() => {
    // Increment the material qty
    db.prepare('UPDATE materials SET qty = qty + ? WHERE id = ?').run(qtyReceived, materialId);

    // Record the stock-in entry
    db.prepare(`
      INSERT INTO stock_in (material_id, material_name, qty_received, invoice_no, received_date, timestamp, received_by, notes)
      VALUES (?,?,?,?,?,?,?,?)
    `).run(materialId, mat.name, qtyReceived, invoiceNo, receivedDate, now, who, notes);

    // Add to activity log
    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now, 'restock',
      `Stock-In: ${mat.name} +${qtyReceived}${invoiceNo ? ' · Invoice: ' + invoiceNo : ''}`,
      who
    );
  });

  try {
    doStockIn();
    const newQty = db.prepare('SELECT qty FROM materials WHERE id=?').get(materialId).qty;
    queueAlertCheck('stock-in');
    res.json({ success: true, newQty });
  } catch(err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE — cancel a stock-in entry (Admin only), reverses qty and PO receipt if linked
app.delete('/api/stock-in/:id', requireAuth(['admin']), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const entry = db.prepare('SELECT * FROM stock_in WHERE id=?').get(id);
  if (!entry) return res.status(404).json({ error: 'Entry not found' });

  const who = req.session.label;
  const now = new Date().toLocaleString('en-IN');

  const doCancel = db.transaction(() => {
    if (entry.po_item_id) {
      const poItem = db.prepare('SELECT * FROM purchase_order_items WHERE id=?').get(entry.po_item_id);
      const stockYardToDeduct = entry.stock_yard_qty > 0 || entry.allocated_order_qty > 0
        ? entry.stock_yard_qty
        : entry.qty_received;

      if (stockYardToDeduct > 0) {
        db.prepare('UPDATE materials SET qty = MAX(0, ROUND(qty - ?, 3)) WHERE id = ?')
          .run(stockYardToDeduct, entry.material_id);
      }

      if (poItem) {
        const po = db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(poItem.po_id);
        if (entry.allocated_order_qty > 0 && po && po.order_id > 0) {
          db.prepare(`
            UPDATE order_bom
            SET tagged_qty = MAX(0, ROUND(tagged_qty - ?, 3)),
                shortfall_qty = ROUND(shortfall_qty + ?, 3)
            WHERE order_id = ? AND material_id = ?
          `).run(entry.allocated_order_qty, entry.allocated_order_qty, po.order_id, entry.material_id);

          db.prepare("UPDATE orders SET status='Shortfall - Proposal Needed' WHERE id=? AND status='Ready'")
            .run(po.order_id);
        }

        db.prepare('UPDATE purchase_order_items SET qty_received = MAX(0, ROUND(qty_received - ?, 3)) WHERE id = ?')
          .run(entry.qty_received, poItem.id);

        const updatedItems = db.prepare('SELECT qty_ordered, qty_received FROM purchase_order_items WHERE po_id=?').all(poItem.po_id);
        const allZero = updatedItems.every(x => x.qty_received <= 0);
        const allComplete = updatedItems.every(x => x.qty_received >= x.qty_ordered);
        const nextPoStatus = allZero ? 'Issued' : (allComplete ? 'Completed' : 'Partially Received');
        db.prepare('UPDATE purchase_orders SET status=? WHERE id=?').run(nextPoStatus, poItem.po_id);
      }
    } else {
      db.prepare('UPDATE materials SET qty = MAX(0, ROUND(qty - ?, 3)) WHERE id = ?')
        .run(entry.qty_received, entry.material_id);
    }

    db.prepare('DELETE FROM stock_in WHERE id=?').run(id);

    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now, 'add',
      `Stock-In CANCELLED: ${entry.material_name} -${entry.qty_received}${entry.invoice_no ? ' · Invoice: ' + entry.invoice_no : ''}`,
      who
    );
  });

  try {
    doCancel();
    queueAlertCheck('stock-in-cancel');
    res.json({ success: true });
  } catch(err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════════════════
// GRANULAR MATERIALS, MOTORS & LOG ROUTES (Concurrency-Safe)
// ════════════════════════════════════════════════════

function allocateEntityId() {
  const row = db.prepare("SELECT value FROM id_counter WHERE name='nextId'").get();
  const id = row ? row.value : 1;
  db.prepare("UPDATE id_counter SET value = ? WHERE name='nextId'").run(id + 1);
  return id;
}

app.post('/api/materials', requireAuth(['admin', 'store']), (req, res) => {
  const { name, unit = 'pcs', type = 'raw', qty = 0, min = 0, category = 'General', image = '' } = req.body;
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Material name is required' });
  const now = new Date().toLocaleString('en-IN');
  const who = req.session.label;
  try {
    const id = db.transaction(() => {
      const nextId = allocateEntityId();
      db.prepare('INSERT INTO materials (id,name,unit,qty,min_qty,category,type,image) VALUES (?,?,?,?,?,?,?,?)')
        .run(nextId, String(name).trim(), unit, Number(qty) || 0, Number(min) || 0, category, type || 'raw', image || '');
      db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)')
        .run(now, 'add', `Added material: ${String(name).trim()} (${Number(qty) || 0} ${unit})`, who);
      return nextId;
    })();
    queueAlertCheck('material-add');
    const material = db.prepare('SELECT id, name, unit, qty, min_qty AS min, category, type, image FROM materials WHERE id=?').get(id);
    res.json({ success: true, material });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.patch('/api/materials/:id', requireAuth(['admin', 'store']), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const mat = db.prepare('SELECT id, name, unit, qty, min_qty AS min, category, type, image FROM materials WHERE id=?').get(id);
  if (!mat) return res.status(404).json({ error: 'Material not found' });

  const newQty = req.body.qty !== undefined ? (parseFloat(req.body.qty) || 0) : mat.qty;
  const newMin = req.body.min !== undefined ? (parseFloat(req.body.min) || 0) : mat.min;
  const newType = req.body.type !== undefined ? req.body.type : mat.type;
  const reason = String(req.body.reason || '').trim();
  if (!reason) return res.status(400).json({ error: 'Reason for edit is required' });

  const changes = [];
  if (newQty !== mat.qty) changes.push(`stock ${mat.qty}→${newQty} ${mat.unit}`);
  if (newMin !== mat.min) changes.push(`min ${mat.min}→${newMin}`);
  if (newType !== mat.type) changes.push(`type ${mat.type}→${newType}`);
  if (!changes.length) return res.status(400).json({ error: 'No changes detected' });

  const now = new Date().toLocaleString('en-IN');
  const who = req.session.label;
  try {
    db.transaction(() => {
      db.prepare('UPDATE materials SET qty=?, min_qty=?, type=? WHERE id=?').run(newQty, newMin, newType, id);
      db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)')
        .run(now, 'restock', `Updated ${mat.name}: ${changes.join(', ')} — reason: ${reason}`, who);
    })();
    queueAlertCheck('material-edit');
    const material = db.prepare('SELECT id, name, unit, qty, min_qty AS min, category, type, image FROM materials WHERE id=?').get(id);
    res.json({ success: true, material });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/materials/:id', requireAuth(['admin', 'store']), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const mat = db.prepare('SELECT id, name FROM materials WHERE id=?').get(id);
  if (!mat) return res.status(404).json({ error: 'Material not found' });
  const now = new Date().toLocaleString('en-IN');
  try {
    db.transaction(() => {
      db.prepare('DELETE FROM materials WHERE id=?').run(id);
      db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)')
        .run(now, 'add', `Removed material: ${mat.name}`, req.session.label);
    })();
    queueAlertCheck('material-delete');
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/motors', requireAuth(['admin', 'marketing']), (req, res) => {
  const { name, power = '', frame = '', image = '', bom = [] } = req.body;
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Motor name is required' });
  const validBom = (bom || [])
    .map(b => ({ materialId: parseInt(b.materialId, 10), qtyPer: parseFloat(b.qtyPer) }))
    .filter(b => b.materialId && b.qtyPer > 0);
  if (!validBom.length) return res.status(400).json({ error: 'At least one BOM item is required' });

  const now = new Date().toLocaleString('en-IN');
  const who = req.session.label;
  try {
    const id = db.transaction(() => {
      const nextId = allocateEntityId();
      db.prepare('INSERT INTO motors (id,name,power,frame,image) VALUES (?,?,?,?,?)')
        .run(nextId, String(name).trim(), power, frame, image || '');
      const insBom = db.prepare('INSERT INTO bom (motor_id,material_id,qty_per) VALUES (?,?,?)');
      for (const b of validBom) insBom.run(nextId, b.materialId, b.qtyPer);
      db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)')
        .run(now, 'add', `Defined motor: ${String(name).trim()} with ${validBom.length} BOM items`, who);
      return nextId;
    })();
    const motor = db.prepare('SELECT id, name, power, frame, image FROM motors WHERE id=?').get(id);
    motor.bom = validBom;
    res.json({ success: true, motor });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/motors/:id', requireAuth(['admin', 'marketing']), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const motor = db.prepare('SELECT id, name FROM motors WHERE id=?').get(id);
  if (!motor) return res.status(404).json({ error: 'Motor not found' });
  const now = new Date().toLocaleString('en-IN');
  try {
    db.transaction(() => {
      db.prepare('DELETE FROM motors WHERE id=?').run(id);
      db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)')
        .run(now, 'add', `Deleted motor: ${motor.name}`, req.session.label);
    })();
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/log', requireAuth(['admin']), (req, res) => {
  try {
    db.prepare('DELETE FROM activity_log').run();
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ════════════════════════════════════════════════════
// VENDOR ROUTES
// ════════════════════════════════════════════════════

app.get('/api/vendors', requireAuth(['admin','procurement']), (req, res) => {
  try {
    const rows = db.prepare('SELECT * FROM vendors ORDER BY name COLLATE NOCASE').all();
    res.json(rows);
  } catch(err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/vendors', requireAuth(['admin','procurement']), (req, res) => {
  const { name, contact_person='', phone='', email='', address='', gst_no='', notes='' } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Vendor name is required' });
  const now = new Date().toLocaleString('en-IN');
  try {
    const result = db.prepare(
      `INSERT INTO vendors (name,contact_person,phone,email,address,gst_no,notes,created_by,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    ).run(name.trim(), contact_person.trim(), phone.trim(), email.trim(), address.trim(), gst_no.trim(), notes.trim(), req.session.label, now, now);
    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now, 'add', `Added vendor: ${name.trim()}`, req.session.label
    );
    res.json({ success: true, id: result.lastInsertRowid });
  } catch(err) { res.status(500).json({ error: err.message }); }
});

app.patch('/api/vendors/:id', requireAuth(['admin','procurement']), (req, res) => {
  const id = parseInt(req.params.id);
  const vendor = db.prepare('SELECT * FROM vendors WHERE id=?').get(id);
  if (!vendor) return res.status(404).json({ error: 'Vendor not found' });
  const {
    name=vendor.name, contact_person=vendor.contact_person, phone=vendor.phone,
    email=vendor.email, address=vendor.address, gst_no=vendor.gst_no, notes=vendor.notes
  } = req.body;
  const now = new Date().toLocaleString('en-IN');
  try {
    db.prepare(
      `UPDATE vendors SET name=?,contact_person=?,phone=?,email=?,address=?,gst_no=?,notes=?,updated_at=? WHERE id=?`
    ).run(name.trim(), contact_person.trim(), phone.trim(), email.trim(), address.trim(), gst_no.trim(), notes.trim(), now, id);
    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now, 'add', `Updated vendor: ${name.trim()}`, req.session.label
    );
    res.json({ success: true });
  } catch(err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/vendors/:id', requireAuth(['admin']), (req, res) => {
  const id = parseInt(req.params.id);
  const vendor = db.prepare('SELECT * FROM vendors WHERE id=?').get(id);
  if (!vendor) return res.status(404).json({ error: 'Vendor not found' });
  try {
    db.prepare('DELETE FROM vendors WHERE id=?').run(id);
    const now = new Date().toLocaleString('en-IN');
    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now, 'add', `Deleted vendor: ${vendor.name}`, req.session.label
    );
    res.json({ success: true });
  } catch(err) { res.status(500).json({ error: err.message }); }
});

// ════════════════════════════════════════════════════
// NUMBERING SETTINGS ROUTES
// ════════════════════════════════════════════════════

function previewNumber(setting, counterOverride) {
  const year = new Date().getFullYear();
  const yearStr = setting.year_format === 'YY' ? String(year).slice(-2) : String(year);
  const counter = String(counterOverride || setting.current_counter + 1).padStart(setting.counter_digits, '0');
  return `${setting.prefix}${setting.separator}${yearStr}${setting.separator}${counter}`;
}

function allocateNextNumber(type) {
  const setting = db.prepare('SELECT * FROM numbering_settings WHERE type=?').get(type);
  if (!setting) throw new Error(`Numbering setting missing for ${type}`);
  const nextCounter = setting.current_counter + 1;
  db.prepare('UPDATE numbering_settings SET current_counter=? WHERE type=?').run(nextCounter, type);
  return previewNumber(setting, nextCounter);
}

app.get('/api/numbering', requireAuth(['admin']), (req, res) => {
  try {
    const rows = db.prepare('SELECT * FROM numbering_settings ORDER BY type').all();
    const result = rows.map(r => ({ ...r, preview: previewNumber(r) }));
    res.json(result);
  } catch(err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/numbering', requireAuth(['admin']), (req, res) => {
  const { type, prefix, separator='-', year_format='YYYY', counter_digits=3, current_counter, reset_yearly=1 } = req.body;
  if (!type || !prefix) return res.status(400).json({ error: 'type and prefix are required' });
  try {
    const existing = db.prepare('SELECT * FROM numbering_settings WHERE type=?').get(type);
    if (!existing) return res.status(404).json({ error: 'Numbering type not found' });
    const newCounter = current_counter !== undefined ? parseInt(current_counter) : existing.current_counter;
    db.prepare(
      `UPDATE numbering_settings SET prefix=?,separator=?,year_format=?,counter_digits=?,current_counter=?,reset_yearly=? WHERE type=?`
    ).run(prefix.trim(), separator, year_format, Math.max(1, Math.min(6, parseInt(counter_digits))), Math.max(0, newCounter), reset_yearly ? 1 : 0, type);
    const updated = db.prepare('SELECT * FROM numbering_settings WHERE type=?').get(type);
    const now = new Date().toLocaleString('en-IN');
    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now, 'add', `Updated numbering for ${type}: ${previewNumber(updated)}`, req.session.label
    );
    res.json({ success: true, preview: previewNumber(updated) });
  } catch(err) { res.status(500).json({ error: err.message }); }
});

// ════════════════════════════════════════════════════
// ORDER BOOKING & STOCK TAGGING ROUTES (Phase 2)
// ════════════════════════════════════════════════════

app.get('/api/orders', requireAuth(['admin', 'marketing', 'procurement']), (req, res) => {
  try {
    const orders = db.prepare('SELECT * FROM orders ORDER BY id DESC').all();
    const bomRows = db.prepare('SELECT * FROM order_bom ORDER BY id').all();
    const byOrder = {};
    for (const b of bomRows) {
      if (!byOrder[b.order_id]) byOrder[b.order_id] = [];
      byOrder[b.order_id].push(b);
    }
    res.json(orders.map(o => ({ ...o, bom: byOrder[o.id] || [] })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/orders', requireAuth(['admin', 'marketing']), (req, res) => {
  const {
    customer_name,
    customer_code = '',
    customer_contact = '',
    customer_order_no = '',
    customer_order_date = '',
    quotation_no = '',
    quotation_date = '',
    motor_id,
    qty,
    unit_price = 0,
    delivery_requested = '',
    delivery_confirmed = '',
    notes = '',
    bom = []
  } = req.body;

  const orderQty = parseInt(qty, 10);
  const motorId = parseInt(motor_id, 10);
  if (!customer_name || !customer_name.trim()) {
    return res.status(400).json({ error: 'Customer name is required' });
  }
  if (!motorId || !orderQty || orderQty <= 0) {
    return res.status(400).json({ error: 'Valid motor type and quantity are required' });
  }
  if (!Array.isArray(bom) || !bom.length) {
    return res.status(400).json({ error: 'At least one BOM material is required' });
  }

  const motor = db.prepare('SELECT id, name FROM motors WHERE id=?').get(motorId);
  if (!motor) return res.status(404).json({ error: 'Motor type not found' });

  const validBom = bom
    .map(b => ({ materialId: parseInt(b.materialId, 10), qtyPer: parseFloat(b.qtyPer) }))
    .filter(b => b.materialId && b.qtyPer > 0);
  if (!validBom.length) {
    return res.status(400).json({ error: 'Valid BOM material quantities are required' });
  }

  const now = new Date().toLocaleString('en-IN');
  const who = req.session.label;
  const uPrice = parseFloat(unit_price) || 0;
  const tPrice = Math.round(uPrice * orderQty * 100) / 100;

  const bookOrder = db.transaction(() => {
    const orderNo = allocateNextNumber('order');
    let hasShortfall = false;
    const computedLines = [];

    for (const item of validBom) {
      const mat = db.prepare('SELECT id, name, unit, qty FROM materials WHERE id=?').get(item.materialId);
      if (!mat) throw new Error(`Material ID ${item.materialId} not found`);

      const requiredQty = Math.round(item.qtyPer * orderQty * 1000) / 1000;
      const available = Math.max(0, Number(mat.qty) || 0);
      const taggedQty = Math.round(Math.min(requiredQty, available) * 1000) / 1000;
      const shortfallQty = Math.round(Math.max(0, requiredQty - taggedQty) * 1000) / 1000;

      if (shortfallQty > 0) hasShortfall = true;

      if (taggedQty > 0) {
        db.prepare('UPDATE materials SET qty = MAX(0, ROUND(qty - ?, 3)) WHERE id = ?')
          .run(taggedQty, mat.id);
      }

      computedLines.push({
        material_id: mat.id,
        material_name: mat.name,
        unit: mat.unit,
        qty_per: item.qtyPer,
        required_qty: requiredQty,
        tagged_qty: taggedQty,
        shortfall_qty: shortfallQty
      });
    }

    const status = hasShortfall ? 'Shortfall - Proposal Needed' : 'Ready';
    const orderResult = db.prepare(`
      INSERT INTO orders (
        order_no, customer_name, customer_code, customer_contact,
        customer_order_no, customer_order_date, quotation_no, quotation_date,
        motor_id, motor_name, qty, unit_price, total_price,
        delivery_requested, delivery_confirmed, status, notes, booked_by, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      orderNo, customer_name.trim(), customer_code.trim(), customer_contact.trim(),
      customer_order_no.trim(), customer_order_date, quotation_no.trim(), quotation_date,
      motor.id, motor.name, orderQty, uPrice, tPrice,
      delivery_requested, delivery_confirmed, status, notes.trim(), who, now
    );

    const orderId = orderResult.lastInsertRowid;
    const insBom = db.prepare(`
      INSERT INTO order_bom (order_id, material_id, material_name, unit, qty_per, required_qty, tagged_qty, shortfall_qty)
      VALUES (?,?,?,?,?,?,?,?)
    `);
    for (const line of computedLines) {
      insBom.run(orderId, line.material_id, line.material_name, line.unit, line.qty_per, line.required_qty, line.tagged_qty, line.shortfall_qty);
    }

    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now, 'produce',
      `Booked order ${orderNo}: ${orderQty}× ${motor.name} for ${customer_name.trim()} (${status})`,
      who
    );

    return { orderId, orderNo, status, hasShortfall, bom: computedLines };
  });

  try {
    const result = bookOrder();
    queueAlertCheck('order-booked');
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/orders/:id/cancel', requireAuth(['admin', 'marketing']), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.status === 'Cancelled') return res.status(400).json({ error: 'Order is already cancelled' });

  const now = new Date().toLocaleString('en-IN');
  const who = req.session.label;

  const cancelTx = db.transaction(() => {
    const lines = db.prepare('SELECT material_id, tagged_qty FROM order_bom WHERE order_id=?').all(id);
    const restoreStmt = db.prepare('UPDATE materials SET qty = ROUND(qty + ?, 3) WHERE id = ?');
    for (const line of lines) {
      if (line.tagged_qty > 0) {
        restoreStmt.run(line.tagged_qty, line.material_id);
      }
    }
    db.prepare("UPDATE orders SET status='Cancelled' WHERE id=?").run(id);
    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now, 'add',
      `Cancelled order ${order.order_no} — tagged stock restored to inventory`,
      who
    );
  });

  try {
    cancelTx();
    queueAlertCheck('order-cancelled');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════════════════
// PURCHASE PROPOSALS ROUTES (Phase 3 — Form 8077)
// ════════════════════════════════════════════════════

function getFullProposal(id) {
  const prop = db.prepare('SELECT * FROM purchase_proposals WHERE id=?').get(id);
  if (!prop) return null;
  prop.items = db.prepare('SELECT * FROM purchase_proposal_items WHERE proposal_id=? ORDER BY id').all(id);
  prop.quotes = db.prepare('SELECT * FROM purchase_proposal_quotes WHERE proposal_id=? ORDER BY slot').all(id)
    .map(q => ({ ...q, quoted_items: JSON.parse(q.quoted_items || '[]') }));
  prop.enquiry_summary = JSON.parse(prop.enquiry_summary || '{}');
  prop.import_details = JSON.parse(prop.import_details || '{}');
  return prop;
}

app.get('/api/proposals', requireAuth(['admin', 'procurement', 'md']), (req, res) => {
  try {
    const props = db.prepare('SELECT id FROM purchase_proposals ORDER BY id DESC').all();
    res.json(props.map(p => getFullProposal(p.id)));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/proposals/from-order/:orderId', requireAuth(['admin', 'marketing', 'procurement']), (req, res) => {
  const orderId = parseInt(req.params.orderId, 10);
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(orderId);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.status === 'Cancelled') return res.status(400).json({ error: 'Cannot create proposal for a cancelled order' });

  const existing = db.prepare("SELECT id FROM purchase_proposals WHERE order_id=? AND status != 'Rejected'").get(orderId);
  if (existing) {
    return res.json({ success: true, existing: true, proposal: getFullProposal(existing.id) });
  }

  const shortfalls = db.prepare('SELECT * FROM order_bom WHERE order_id=? AND shortfall_qty > 0 ORDER BY id').all(orderId);
  if (!shortfalls.length) {
    return res.status(400).json({ error: 'This order has no material shortfalls' });
  }

  const now = new Date().toLocaleString('en-IN');
  const who = req.session.label;
  const targetDate = order.delivery_confirmed || order.delivery_requested || '';

  const createTx = db.transaction(() => {
    const proposalNo = allocateNextNumber('proposal');
    const propRes = db.prepare(`
      INSERT INTO purchase_proposals (
        proposal_no, order_id, order_no, ref_type, ref_no, ref_date,
        status, created_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?)
    `).run(proposalNo, order.id, order.order_no, 'MO', order.order_no, order.created_at, 'Draft', who, now, now);

    const proposalId = propRes.lastInsertRowid;
    const insItem = db.prepare(`
      INSERT INTO purchase_proposal_items (
        proposal_id, material_id, description, unit, desn_type,
        annual_req, reorder_level, stock_as_at, qty_pending, qty_proposed, target_date
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?)
    `);

    for (const s of shortfalls) {
      const mat = db.prepare('SELECT qty, min_qty FROM materials WHERE id=?').get(s.material_id);
      insItem.run(
        proposalId, s.material_id, s.material_name, s.unit, '',
        0, mat ? mat.min_qty : 0, mat ? mat.qty : 0, 0, s.shortfall_qty, targetDate
      );
    }

    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now, 'add', `Created Purchase Proposal ${proposalNo} from Order ${order.order_no} (${shortfalls.length} item(s))`, who
    );

    return proposalId;
  });

  try {
    const proposalId = createTx();
    res.json({ success: true, existing: false, proposal: getFullProposal(proposalId) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Standalone / General Purchase Proposal (non-motor-order items)
app.post('/api/proposals/general', requireAuth(['admin', 'procurement']), (req, res) => {
  const { department = 'General / Stores', remarks = '', items = [] } = req.body;
  const validItems = (items || [])
    .map(it => ({
      material_id: parseInt(it.material_id, 10) || 0,
      description: String(it.description || '').trim(),
      unit: String(it.unit || 'pcs').trim(),
      qty_proposed: parseFloat(it.qty_proposed) || 0,
      target_date: String(it.target_date || '')
    }))
    .filter(it => it.description && it.qty_proposed > 0);

  if (!validItems.length) {
    return res.status(400).json({ error: 'Add at least one item with description and quantity' });
  }

  const now = new Date().toLocaleString('en-IN');
  const who = req.session.label;

  const createGeneralTx = db.transaction(() => {
    const proposalNo = allocateNextNumber('proposal');
    const propRes = db.prepare(`
      INSERT INTO purchase_proposals (
        proposal_no, proposal_type, order_id, order_no, department,
        ref_type, ref_no, ref_date, remarks, status, created_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(proposalNo, 'general', null, 'GENERAL', department.trim(), 'MPR', '', now, remarks.trim(), 'Draft', who, now, now);

    const proposalId = propRes.lastInsertRowid;
    const insItem = db.prepare(`
      INSERT INTO purchase_proposal_items (
        proposal_id, material_id, description, unit, desn_type,
        annual_req, reorder_level, stock_as_at, qty_pending, qty_proposed, target_date
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?)
    `);

    for (const it of validItems) {
      const mat = it.material_id ? db.prepare('SELECT qty, min_qty FROM materials WHERE id=?').get(it.material_id) : null;
      insItem.run(
        proposalId, it.material_id, it.description, it.unit, '',
        0, mat ? mat.min_qty : 0, mat ? mat.qty : 0, 0, it.qty_proposed, it.target_date
      );
    }

    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now, 'add', `Created General Purchase Proposal ${proposalNo} (${validItems.length} item(s))`, who
    );

    return proposalId;
  });

  try {
    const proposalId = createGeneralTx();
    res.json({ success: true, proposal: getFullProposal(proposalId) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/proposals/:id', requireAuth(['admin', 'procurement', 'marketing']), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const prop = db.prepare('SELECT * FROM purchase_proposals WHERE id=?').get(id);
  if (!prop) return res.status(404).json({ error: 'Proposal not found' });

  const {
    department = prop.department,
    source_type = prop.source_type,
    type_recommended = prop.type_recommended,
    ref_type = prop.ref_type,
    ref_no = prop.ref_no,
    ref_date = prop.ref_date,
    enquiry_mode = prop.enquiry_mode,
    enquiry_summary = {},
    import_details = {},
    remarks = prop.remarks,
    audit_notes = prop.audit_notes,
    dept_reply = prop.dept_reply,
    items = [],
    quotes = []
  } = req.body;

  const now = new Date().toLocaleString('en-IN');
  const who = req.session.label;

  const updateTx = db.transaction(() => {
    db.prepare(`
      UPDATE purchase_proposals SET
        department=?, source_type=?, type_recommended=?, ref_type=?, ref_no=?, ref_date=?,
        enquiry_mode=?, enquiry_summary=?, import_details=?, remarks=?,
        audit_notes=?, dept_reply=?, updated_at=?
      WHERE id=?
    `).run(
      department, source_type, type_recommended, ref_type, ref_no, ref_date,
      enquiry_mode, JSON.stringify(enquiry_summary), JSON.stringify(import_details), remarks,
      audit_notes, dept_reply, now, id
    );

    if (Array.isArray(items) && items.length) {
      db.prepare('DELETE FROM purchase_proposal_items WHERE proposal_id=?').run(id);
      const insItem = db.prepare(`
        INSERT INTO purchase_proposal_items (
          proposal_id, material_id, description, unit, desn_type,
          annual_req, reorder_level, stock_as_at, qty_pending, qty_proposed, target_date
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?)
      `);
      for (const it of items) {
        insItem.run(
          id, it.material_id || 0, it.description || '', it.unit || '', it.desn_type || '',
          parseFloat(it.annual_req) || 0, parseFloat(it.reorder_level) || 0,
          parseFloat(it.stock_as_at) || 0, parseFloat(it.qty_pending) || 0,
          parseFloat(it.qty_proposed) || 0, it.target_date || ''
        );
      }
    }

    if (Array.isArray(quotes)) {
      db.prepare('DELETE FROM purchase_proposal_quotes WHERE proposal_id=?').run(id);
      const insQ = db.prepare(`
        INSERT INTO purchase_proposal_quotes (
          proposal_id, slot, vendor_id, supplier_name, previous_po_no, previous_price,
          discount_allowed, quoted_items, price_variation, packing_forwarding, freight,
          insurance, excise_duty, gst_igst, discount, total_order_value,
          delivery_terms, payment_terms, penalty_clause, drawing_supplied, test_certificate,
          other_terms, is_selected
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `);
      for (const q of quotes.slice(0, 3)) {
        if (!q.supplier_name && !q.vendor_id) continue;
        insQ.run(
          id, q.slot || 1, q.vendor_id || null, q.supplier_name || '',
          q.previous_po_no || '', parseFloat(q.previous_price) || 0, q.discount_allowed || '',
          JSON.stringify(q.quoted_items || []), q.price_variation || 'Firm',
          q.packing_forwarding || '', q.freight || '', q.insurance || '',
          q.excise_duty || '', q.gst_igst || '', q.discount || '',
          parseFloat(q.total_order_value) || 0, q.delivery_terms || '', q.payment_terms || '',
          q.penalty_clause || '', q.drawing_supplied || 'No', q.test_certificate || 'No',
          q.other_terms || '', q.is_selected ? 1 : 0
        );
      }
    }

    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now, 'add', `Updated Purchase Proposal ${prop.proposal_no}`, who
    );
  });

  try {
    updateTx();
    res.json({ success: true, proposal: getFullProposal(id) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/proposals/:id', requireAuth(['admin']), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const prop = db.prepare('SELECT * FROM purchase_proposals WHERE id=?').get(id);
  if (!prop) return res.status(404).json({ error: 'Proposal not found' });
  if (prop.status !== 'Draft') return res.status(400).json({ error: 'Only Draft proposals can be deleted' });
  try {
    db.prepare('DELETE FROM purchase_proposals WHERE id=?').run(id);
    const now = new Date().toLocaleString('en-IN');
    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now, 'add', `Deleted Draft Proposal ${prop.proposal_no}`, req.session.label
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Proposal Approval Workflow (Phase 4) ──────────────────────────
app.post('/api/proposals/:id/submit', requireAuth(['admin', 'procurement', 'marketing']), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const prop = db.prepare('SELECT * FROM purchase_proposals WHERE id=?').get(id);
  if (!prop) return res.status(404).json({ error: 'Proposal not found' });
  if (!['Draft', 'Rejected'].includes(prop.status)) {
    return res.status(400).json({ error: `Cannot submit proposal in status "${prop.status}"` });
  }
  const now = new Date().toLocaleString('en-IN');
  db.prepare("UPDATE purchase_proposals SET status='Pending Approval', updated_at=? WHERE id=?").run(now, id);
  db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
    now, 'add', `Submitted Purchase Proposal ${prop.proposal_no} for MD Approval`, req.session.label
  );
  res.json({ success: true, proposal: getFullProposal(id) });
});

app.post('/api/proposals/:id/approve', requireAuth(['admin', 'md']), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const prop = db.prepare('SELECT * FROM purchase_proposals WHERE id=?').get(id);
  if (!prop) return res.status(404).json({ error: 'Proposal not found' });
  if (prop.status === 'Rejected') {
    return res.status(400).json({ error: 'Cannot approve a Rejected proposal' });
  }
  const { selected_quote_slot = 0, approval_remarks = '' } = req.body;
  const now = new Date().toLocaleString('en-IN');
  const who = req.session.label;
  const slot = parseInt(selected_quote_slot, 10) || 0;
  // Keep PO Raised status if PO was already released before MD documentation sign-off
  const nextStatus = prop.status === 'PO Raised' ? 'PO Raised' : 'Approved';

  db.transaction(() => {
    db.prepare(`
      UPDATE purchase_proposals
      SET status=?, approved_by=?, approved_at=?, approval_remarks=?, selected_quote_slot=?, updated_at=?
      WHERE id=?
    `).run(nextStatus, who, now, approval_remarks, slot, now, id);

    if (slot > 0) {
      db.prepare('UPDATE purchase_proposal_quotes SET is_selected = CASE WHEN slot=? THEN 1 ELSE 0 END WHERE proposal_id=?')
        .run(slot, id);
    }

    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now, 'add', `Approved Purchase Proposal ${prop.proposal_no}${slot ? ` (Supplier ${slot})` : ''}`, who
    );
  })();

  res.json({ success: true, proposal: getFullProposal(id) });
});

app.post('/api/proposals/:id/reject', requireAuth(['admin', 'md']), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const prop = db.prepare('SELECT * FROM purchase_proposals WHERE id=?').get(id);
  if (!prop) return res.status(404).json({ error: 'Proposal not found' });
  if (prop.status === 'PO Raised') return res.status(400).json({ error: 'Cannot reject a proposal with PO raised' });

  const { approval_remarks = '' } = req.body;
  const now = new Date().toLocaleString('en-IN');
  const who = req.session.label;
  db.prepare(`
    UPDATE purchase_proposals SET status='Rejected', approved_by=?, approved_at=?, approval_remarks=?, updated_at=? WHERE id=?
  `).run(who, now, approval_remarks, now, id);
  db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
    now, 'add', `Rejected Purchase Proposal ${prop.proposal_no}${approval_remarks ? ': ' + approval_remarks : ''}`, who
  );
  res.json({ success: true, proposal: getFullProposal(id) });
});

// ════════════════════════════════════════════════════
// PURCHASE ORDERS & GOODS RECEIPT ROUTES (Phase 4)
// ════════════════════════════════════════════════════

function getFullPO(id) {
  const po = db.prepare('SELECT * FROM purchase_orders WHERE id=?').get(id);
  if (!po) return null;
  po.items = db.prepare('SELECT * FROM purchase_order_items WHERE po_id=? ORDER BY id').all(id);
  return po;
}

app.get('/api/pos', requireAuth(['admin', 'procurement', 'md', 'store']), (req, res) => {
  try {
    const pos = db.prepare('SELECT id FROM purchase_orders ORDER BY id DESC').all();
    res.json(pos.map(p => getFullPO(p.id)));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/pos/from-proposal/:proposalId', requireAuth(['admin', 'procurement']), (req, res) => {
  const proposalId = parseInt(req.params.proposalId, 10);
  const prop = getFullProposal(proposalId);
  if (!prop) return res.status(404).json({ error: 'Proposal not found' });
  if (prop.status === 'Rejected') {
    return res.status(400).json({ error: 'Cannot raise a PO from a Rejected proposal' });
  }

  const existing = db.prepare("SELECT id FROM purchase_orders WHERE proposal_id=? AND status != 'Cancelled'").get(proposalId);
  if (existing) return res.json({ success: true, existing: true, po: getFullPO(existing.id) });

  const {
    vendor_id = null,
    vendor_name = '',
    payment_terms = '',
    delivery_terms = '',
    total_value = 0,
    notes = ''
  } = req.body;

  const selectedQuote = (prop.quotes || []).find(q => q.slot === prop.selected_quote_slot) || (prop.quotes || [])[0] || null;
  const finalVendorName = (vendor_name || selectedQuote?.supplier_name || '').trim();
  if (!finalVendorName) {
    return res.status(400).json({ error: 'Vendor name is required to raise a PO' });
  }

  const now = new Date().toLocaleString('en-IN');
  const who = req.session.label;

  const createPoTx = db.transaction(() => {
    const poNo = allocateNextNumber('po');
    const poRes = db.prepare(`
      INSERT INTO purchase_orders (
        po_no, proposal_id, proposal_no, order_id, order_no,
        vendor_id, vendor_name, payment_terms, delivery_terms,
        total_value, status, notes, created_by, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      poNo, prop.id, prop.proposal_no, prop.order_id || 0, prop.order_no || 'GENERAL',
      vendor_id || selectedQuote?.vendor_id || null,
      finalVendorName,
      payment_terms || selectedQuote?.payment_terms || '',
      delivery_terms || selectedQuote?.delivery_terms || '',
      parseFloat(total_value) || selectedQuote?.total_order_value || 0,
      'Issued', notes.trim(), who, now
    );

    const poId = poRes.lastInsertRowid;
    const insItem = db.prepare(`
      INSERT INTO purchase_order_items (po_id, material_id, description, unit, qty_ordered, qty_received, unit_price)
      VALUES (?,?,?,?,?,?,?)
    `);
    for (const it of (prop.items || [])) {
      insItem.run(poId, it.material_id, it.description, it.unit, it.qty_proposed, 0, 0);
    }

    db.prepare("UPDATE purchase_proposals SET status='PO Raised', updated_at=? WHERE id=?").run(now, prop.id);
    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now, 'add', `Raised Purchase Order ${poNo} to ${finalVendorName} from ${prop.proposal_no}`, who
    );

    return poId;
  });

  try {
    const poId = createPoTx();
    res.json({ success: true, existing: false, po: getFullPO(poId) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/pos/:id/receive', requireAuth(['admin', 'store']), (req, res) => {
  const poId = parseInt(req.params.id, 10);
  const po = getFullPO(poId);
  if (!po) return res.status(404).json({ error: 'Purchase Order not found' });
  if (po.status === 'Cancelled' || po.status === 'Completed') {
    return res.status(400).json({ error: `Cannot receive against a ${po.status} PO` });
  }

  const {
    invoice_no = '',
    received_date = new Date().toISOString().split('T')[0],
    notes = '',
    items = []
  } = req.body;

  const receipts = (items || [])
    .map(i => ({ id: parseInt(i.id, 10), qty: parseFloat(i.qty) || 0 }))
    .filter(i => i.id && i.qty > 0);

  if (!receipts.length) {
    return res.status(400).json({ error: 'Enter at least one received quantity greater than 0' });
  }

  const now = new Date().toLocaleString('en-IN');
  const who = req.session.label;

  const receiveTx = db.transaction(() => {
    for (const r of receipts) {
      const poItem = po.items.find(x => x.id === r.id);
      if (!poItem) throw new Error(`PO item ${r.id} not found`);

      db.prepare('UPDATE purchase_order_items SET qty_received = ROUND(qty_received + ?, 3) WHERE id = ?')
        .run(r.qty, poItem.id);

      let allocatedToOrder = 0;
      let stockYardQty = r.qty;

      if (poItem.material_id) {
        if (po.order_id > 0) {
          const bomLine = db.prepare(
            'SELECT id, shortfall_qty FROM order_bom WHERE order_id=? AND material_id=? AND shortfall_qty > 0'
          ).get(po.order_id, poItem.material_id);
          if (bomLine) {
            allocatedToOrder = Math.round(Math.min(r.qty, bomLine.shortfall_qty) * 1000) / 1000;
            stockYardQty = Math.round(Math.max(0, r.qty - allocatedToOrder) * 1000) / 1000;
            db.prepare(
              'UPDATE order_bom SET tagged_qty = ROUND(tagged_qty + ?, 3), shortfall_qty = MAX(0, ROUND(shortfall_qty - ?, 3)) WHERE id = ?'
            ).run(allocatedToOrder, allocatedToOrder, bomLine.id);
          }
        }

        if (stockYardQty > 0) {
          db.prepare('UPDATE materials SET qty = ROUND(qty + ?, 3) WHERE id = ?')
            .run(stockYardQty, poItem.material_id);
        }

        const splitNote = allocatedToOrder > 0
          ? `${po.po_no} (Order ${po.order_no}: ${allocatedToOrder}, Stock Yard: ${stockYardQty})`
          : `Against ${po.po_no}`;

        db.prepare(`
          INSERT INTO stock_in (material_id, material_name, qty_received, invoice_no, received_date, timestamp, received_by, notes, po_item_id, allocated_order_qty, stock_yard_qty)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)
        `).run(
          poItem.material_id,
          poItem.description,
          r.qty,
          invoice_no || po.po_no,
          received_date,
          now,
          who,
          notes ? `${splitNote} — ${notes}` : splitNote,
          poItem.id,
          allocatedToOrder,
          stockYardQty
        );
      }

      const logDetail = allocatedToOrder > 0
        ? ` (${allocatedToOrder} tagged to ${po.order_no}, ${stockYardQty} to Stock Yard)`
        : ' (to Stock Yard)';

      db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
        now, 'restock',
        `PO Receipt (${po.po_no}): ${poItem.description} +${r.qty} ${poItem.unit}${logDetail}${invoice_no ? ' · Invoice: ' + invoice_no : ''}`,
        who
      );
    }

    if (po.order_id > 0) {
      const remShort = db.prepare('SELECT COUNT(*) AS cnt FROM order_bom WHERE order_id=? AND shortfall_qty > 0').get(po.order_id);
      if (remShort && remShort.cnt === 0) {
        db.prepare("UPDATE orders SET status='Ready' WHERE id=? AND status='Shortfall - Proposal Needed'").run(po.order_id);
      }
    }

    const updatedItems = db.prepare('SELECT qty_ordered, qty_received FROM purchase_order_items WHERE po_id=?').all(poId);
    const allComplete = updatedItems.every(x => x.qty_received >= x.qty_ordered);
    const nextStatus = allComplete ? 'Completed' : 'Partially Received';
    db.prepare('UPDATE purchase_orders SET status=? WHERE id=?').run(nextStatus, poId);
  });

  try {
    receiveTx();
    queueAlertCheck('po-receive');
    res.json({ success: true, po: getFullPO(poId) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ════════════════════════════════════════════════════
// WORK ORDERS ROUTES (Phase 5 — Form 8267)
// ════════════════════════════════════════════════════

const WO_DEPTS = ['MKT', 'D&D', 'PSC', 'W/S', 'P&P', 'A/S', 'QST'];

function defaultHandoverLog() {
  const log = {};
  for (const d of WO_DEPTS) log[d] = { recd: '', desp: '', sign: '' };
  return log;
}

function hydrateWO(row) {
  if (!row) return null;
  return {
    ...row,
    specs: JSON.parse(row.specs || '{}'),
    handover_log: { ...defaultHandoverLog(), ...JSON.parse(row.handover_log || '{}') }
  };
}

app.get('/api/work-orders', requireAuth(['admin', 'marketing', 'md', 'production']), (req, res) => {
  try {
    const rows = db.prepare('SELECT * FROM work_orders ORDER BY id DESC').all();
    res.json(rows.map(hydrateWO));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/work-orders/from-order/:orderId', requireAuth(['admin', 'marketing']), (req, res) => {
  const orderId = parseInt(req.params.orderId, 10);
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(orderId);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.status === 'Cancelled') return res.status(400).json({ error: 'Cannot issue Work Order for a cancelled order' });

  let splits = Array.isArray(req.body.splits) ? req.body.splits : [req.body.qty || order.qty];
  splits = splits.map(n => parseInt(n, 10)).filter(n => n > 0);
  if (!splits.length) return res.status(400).json({ error: 'Enter at least one valid Work Order quantity' });

  const existingQtyRow = db.prepare("SELECT COALESCE(SUM(qty), 0) AS total FROM work_orders WHERE order_id=? AND status != 'Cancelled'").get(orderId);
  const alreadyAllocated = existingQtyRow ? existingQtyRow.total : 0;
  const requestedTotal = splits.reduce((a, b) => a + b, 0);
  if (alreadyAllocated + requestedTotal > order.qty) {
    return res.status(400).json({
      error: `Split total (${requestedTotal}) + existing (${alreadyAllocated}) exceeds order qty (${order.qty})`
    });
  }

  const motor = db.prepare('SELECT * FROM motors WHERE id=?').get(order.motor_id);
  const now = new Date().toLocaleString('en-IN');
  const who = req.session.label;
  const baseSpecs = {
    type: motor ? motor.name : order.motor_name,
    output_hp: motor ? motor.power : '',
    table_of_dimensions: motor ? motor.frame : '',
    customer_code: order.customer_code,
    customer_order_no: order.customer_order_no,
    customer_order_date: order.customer_order_date,
    quotation_no: order.quotation_no,
    quotation_date: order.quotation_date,
    unit_price: order.unit_price,
    delivery_requested: order.delivery_requested,
    delivery_confirmed: order.delivery_confirmed,
    wo_set_note: splits.length > 1 ? `Split into ${splits.length} W.O.s` : ''
  };

  const created = [];
  const createTx = db.transaction(() => {
    const ins = db.prepare(`
      INSERT INTO work_orders (
        wo_no, order_id, order_no, customer_name, motor_id, motor_name,
        motor_no, qty, specs, handover_log, status, issued_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);

    for (const q of splits) {
      const woNo = allocateNextNumber('work_order');
      const r = ins.run(
        woNo, order.id, order.order_no, order.customer_name, order.motor_id, order.motor_name,
        '', q, JSON.stringify(baseSpecs), JSON.stringify(defaultHandoverLog()),
        'Issued', who, now, now
      );
      created.push(hydrateWO(db.prepare('SELECT * FROM work_orders WHERE id=?').get(r.lastInsertRowid)));
      db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
        now, 'produce', `Issued Work Order ${woNo} (${q}× ${order.motor_name}) for ${order.order_no}`, who
      );
    }
  });

  try {
    createTx();
    res.json({ success: true, workOrders: created });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function syncOrderCompletion(orderId) {
  const order = db.prepare('SELECT id, qty, status FROM orders WHERE id=?').get(orderId);
  if (!order || order.status === 'Cancelled') return;

  const wos = db.prepare("SELECT qty, status FROM work_orders WHERE order_id=? AND status != 'Cancelled'").all(orderId);
  if (!wos.length) return;

  const totalWOQty = wos.reduce((sum, w) => sum + (Number(w.qty) || 0), 0);
  const allCompleted = wos.every(w => w.status === 'Completed');

  if (allCompleted && totalWOQty >= order.qty) {
    db.prepare("UPDATE orders SET status='Completed' WHERE id=?").run(orderId);
  } else if (order.status === 'Completed') {
    const remShort = db.prepare('SELECT COUNT(*) AS cnt FROM order_bom WHERE order_id=? AND shortfall_qty > 0').get(orderId);
    const nextStatus = (remShort && remShort.cnt > 0) ? 'Shortfall - Proposal Needed' : 'Ready';
    db.prepare('UPDATE orders SET status=? WHERE id=?').run(nextStatus, orderId);
  }
}

app.put('/api/work-orders/:id', requireAuth(['admin', 'marketing', 'production']), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const wo = db.prepare('SELECT * FROM work_orders WHERE id=?').get(id);
  if (!wo) return res.status(404).json({ error: 'Work Order not found' });

  const { motor_no = wo.motor_no, status = wo.status, specs = {} } = req.body;
  const now = new Date().toLocaleString('en-IN');
  const mergedSpecs = { ...JSON.parse(wo.specs || '{}'), ...specs };

  db.transaction(() => {
    db.prepare('UPDATE work_orders SET motor_no=?, status=?, specs=?, updated_at=? WHERE id=?')
      .run(motor_no, status, JSON.stringify(mergedSpecs), now, id);
    syncOrderCompletion(wo.order_id);
    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now, 'add', `Updated Work Order ${wo.wo_no} specs/status (${status})`, req.session.label
    );
  })();
  res.json({ success: true, workOrder: hydrateWO(db.prepare('SELECT * FROM work_orders WHERE id=?').get(id)) });
});

app.post('/api/work-orders/:id/md-sign', requireAuth(['admin', 'md']), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const wo = db.prepare('SELECT * FROM work_orders WHERE id=?').get(id);
  if (!wo) return res.status(404).json({ error: 'Work Order not found' });

  const { md_remarks = '' } = req.body;
  const now = new Date().toLocaleString('en-IN');
  const who = req.session.label;
  db.prepare('UPDATE work_orders SET md_signed_by=?, md_signed_at=?, md_remarks=?, updated_at=? WHERE id=?')
    .run(who, now, String(md_remarks || ''), now, id);
  db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
    now, 'add', `MD signed Work Order ${wo.wo_no} for documentation`, who
  );
  res.json({ success: true, workOrder: hydrateWO(db.prepare('SELECT * FROM work_orders WHERE id=?').get(id)) });
});

// ════════════════════════════════════════════════════
// PHASE 6: ORDER PIPELINE, DELAY ALERTS & ADMIN RESET
// ════════════════════════════════════════════════════

app.get('/api/pipeline', requireAuth(null), (req, res) => {
  try {
    const today = new Date().toISOString().split('T')[0];
    const orders = db.prepare('SELECT * FROM orders ORDER BY id DESC').all();
    const proposals = db.prepare('SELECT id, order_id, proposal_no, status, approved_by FROM purchase_proposals').all();
    const pos = db.prepare('SELECT id, order_id, po_no, status, vendor_name FROM purchase_orders').all();
    const wos = db.prepare('SELECT id, order_id, wo_no, qty, status, md_signed_by FROM work_orders').all();

    const pipeline = orders.map(o => {
      const prop = proposals.find(p => p.order_id === o.id) || null;
      const orderPOs = pos.filter(p => p.order_id === o.id);
      const orderWOs = wos.filter(w => w.order_id === o.id && w.status !== 'Cancelled');
      const allWOsDone = orderWOs.length > 0 && orderWOs.every(w => w.status === 'Completed');
      const targetDate = o.delivery_confirmed || o.delivery_requested || '';
      const isDelayed = Boolean(targetDate && targetDate < today && !['Cancelled', 'Completed'].includes(o.status) && !allWOsDone);

      return {
        ...o,
        proposal: prop,
        pos: orderPOs,
        workOrders: orderWOs,
        targetDate,
        isDelayed,
        allWOsDone
      };
    });

    res.json(pipeline);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/reset-specimen', requireAuth(['admin']), (req, res) => {
  const { clearMasterData = false } = req.body || {};
  const now = new Date().toLocaleString('en-IN');

  try {
    db.transaction(() => {
      db.exec(`
        DELETE FROM work_orders;
        DELETE FROM purchase_order_items;
        DELETE FROM purchase_orders;
        DELETE FROM purchase_proposal_quotes;
        DELETE FROM purchase_proposal_items;
        DELETE FROM purchase_proposals;
        DELETE FROM order_bom;
        DELETE FROM orders;
        DELETE FROM productions;
        DELETE FROM stock_in;
        DELETE FROM material_processing_log;
        DELETE FROM activity_log;
      `);
      db.prepare('UPDATE numbering_settings SET current_counter = 0').run();
      if (clearMasterData) {
        db.exec(`
          DELETE FROM bom;
          DELETE FROM motors;
          DELETE FROM material_process_bom;
          DELETE FROM materials;
          DELETE FROM vendors;
        `);
        db.prepare("UPDATE id_counter SET value = 1 WHERE name = 'nextId'").run();
      }
      db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
        now, 'add', `Admin reset specimen transaction data${clearMasterData ? ' (+ master data)' : ''}`, req.session.label
      );
    })();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/work-orders/:id/handover', requireAuth(['admin', 'marketing', 'production']), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const wo = db.prepare('SELECT * FROM work_orders WHERE id=?').get(id);
  if (!wo) return res.status(404).json({ error: 'Work Order not found' });

  const { handover_log = {}, status } = req.body;
  const current = { ...defaultHandoverLog(), ...JSON.parse(wo.handover_log || '{}') };
  for (const d of WO_DEPTS) {
    if (handover_log[d]) {
      current[d] = {
        recd: String(handover_log[d].recd || ''),
        desp: String(handover_log[d].desp || ''),
        sign: String(handover_log[d].sign || '')
      };
    }
  }
  const nextStatus = status || wo.status;
  const now = new Date().toLocaleString('en-IN');

  db.transaction(() => {
    db.prepare('UPDATE work_orders SET handover_log=?, status=?, updated_at=? WHERE id=?')
      .run(JSON.stringify(current), nextStatus, now, id);
    syncOrderCompletion(wo.order_id);
    db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
      now, 'add', `Updated department handover log for ${wo.wo_no} (${nextStatus})`, req.session.label
    );
  })();
  res.json({ success: true, workOrder: hydrateWO(db.prepare('SELECT * FROM work_orders WHERE id=?').get(id)) });
});

app.post('/api/work-orders/:id/md-sign', requireAuth(['admin', 'md']), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const wo = db.prepare('SELECT * FROM work_orders WHERE id=?').get(id);
  if (!wo) return res.status(404).json({ error: 'Work Order not found' });

  const { md_remarks = '' } = req.body;
  const now = new Date().toLocaleString('en-IN');
  const who = req.session.label;
  db.prepare('UPDATE work_orders SET md_signed_by=?, md_signed_at=?, md_remarks=?, updated_at=? WHERE id=?')
    .run(who, now, String(md_remarks || ''), now, id);
  db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
    now, 'add', `MD signed Work Order ${wo.wo_no} for documentation`, who
  );
  res.json({ success: true, workOrder: hydrateWO(db.prepare('SELECT * FROM work_orders WHERE id=?').get(id)) });
});

// ════════════════════════════════════════════════════
// PHASE 6: ORDER PIPELINE, DELAY ALERTS & ADMIN RESET
// ════════════════════════════════════════════════════

app.get('/api/pipeline', requireAuth(null), (req, res) => {
  try {
    const today = new Date().toISOString().split('T')[0];
    const orders = db.prepare('SELECT * FROM orders ORDER BY id DESC').all();
    const proposals = db.prepare('SELECT id, order_id, proposal_no, status, approved_by FROM purchase_proposals').all();
    const pos = db.prepare('SELECT id, order_id, po_no, status, vendor_name FROM purchase_orders').all();
    const wos = db.prepare('SELECT id, order_id, wo_no, qty, status, md_signed_by FROM work_orders').all();

    const pipeline = orders.map(o => {
      const prop = proposals.find(p => p.order_id === o.id) || null;
      const orderPOs = pos.filter(p => p.order_id === o.id);
      const orderWOs = wos.filter(w => w.order_id === o.id && w.status !== 'Cancelled');
      const allWOsDone = orderWOs.length > 0 && orderWOs.every(w => w.status === 'Completed');
      const targetDate = o.delivery_confirmed || o.delivery_requested || '';
      const isDelayed = Boolean(targetDate && targetDate < today && !['Cancelled', 'Completed'].includes(o.status) && !allWOsDone);

      return {
        ...o,
        proposal: prop,
        pos: orderPOs,
        workOrders: orderWOs,
        targetDate,
        isDelayed,
        allWOsDone
      };
    });

    res.json(pipeline);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/reset-specimen', requireAuth(['admin']), (req, res) => {
  const { clearMasterData = false } = req.body || {};
  const now = new Date().toLocaleString('en-IN');

  try {
    db.transaction(() => {
      db.exec(`
        DELETE FROM work_orders;
        DELETE FROM purchase_order_items;
        DELETE FROM purchase_orders;
        DELETE FROM purchase_proposal_quotes;
        DELETE FROM purchase_proposal_items;
        DELETE FROM purchase_proposals;
        DELETE FROM order_bom;
        DELETE FROM orders;
        DELETE FROM productions;
        DELETE FROM stock_in;
        DELETE FROM material_processing_log;
        DELETE FROM activity_log;
      `);
      db.prepare('UPDATE numbering_settings SET current_counter = 0').run();
      if (clearMasterData) {
        db.exec(`
          DELETE FROM bom;
          DELETE FROM motors;
          DELETE FROM material_process_bom;
          DELETE FROM materials;
          DELETE FROM vendors;
        `);
        db.prepare("UPDATE id_counter SET value = 1 WHERE name = 'nextId'").run();
      }
      db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)').run(
        now, 'add', `Admin reset specimen transaction data${clearMasterData ? ' (+ master data)' : ''}`, req.session.label
      );
    })();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════════════════
// MIGRATION — Import data.json into SQLite (one-time)
// ════════════════════════════════════════════════════
app.post('/api/migrate', requireAuth(['admin']), (req, res) => {
  const dataFile = path.join(__dirname, 'data.json');
  if (!fs.existsSync(dataFile))
    return res.status(404).json({ error: 'No data.json found in the folder' });

  try {
    const old = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    const { materials=[], motors=[], productions=[], log=[], nextId } = old;

    const migrate = db.transaction(() => {
      db.prepare('DELETE FROM materials').run();
      const insMat = db.prepare('INSERT INTO materials (id,name,unit,qty,min_qty,category,image) VALUES (?,?,?,?,?,?,?)');
      for (const m of materials) insMat.run(m.id, m.name, m.unit, m.qty, m.min, m.category, m.image||'');

      db.prepare('DELETE FROM bom').run();
      db.prepare('DELETE FROM motors').run();
      const insMot = db.prepare('INSERT INTO motors (id,name,power,frame,image) VALUES (?,?,?,?,?)');
      const insBom = db.prepare('INSERT INTO bom (motor_id,material_id,qty_per) VALUES (?,?,?)');
      for (const m of motors) {
        insMot.run(m.id, m.name, m.power||'', m.frame||'', m.image||'');
        for (const b of (m.bom||[])) insBom.run(m.id, b.materialId, b.qtyPer);
      }

      db.prepare('DELETE FROM productions').run();
      const insProd = db.prepare('INSERT INTO productions (id,motor_id,motor_name,qty,prod_date,timestamp,logged_by) VALUES (?,?,?,?,?,?,?)');
      for (const p of productions) insProd.run(p.id, p.motorId||null, p.motorName, p.qty, p.date, p.timestamp, p.loggedBy||'—');

      db.prepare('DELETE FROM activity_log').run();
      const insLog = db.prepare('INSERT INTO activity_log (ts,type,msg,by) VALUES (?,?,?,?)');
      for (const l of log) insLog.run(l.ts, l.type, l.msg, l.by||'');

      if (nextId) db.prepare("UPDATE id_counter SET value=? WHERE name='nextId'").run(nextId);
    });

    migrate();
    fs.renameSync(dataFile, path.join(__dirname, 'data.json.bak'));
    queueAlertCheck('migrate');

    res.json({
      success: true,
      message: `Migrated ${materials.length} materials, ${motors.length} motors, ${productions.length} production runs. data.json renamed to data.json.bak`
    });

  } catch (err) {
    console.error('Migration error:', err.message);
    res.status(500).json({ error: 'Migration failed: ' + err.message });
  }
});

// ─── LOCAL IP ────────────────────────────────────────────────────
app.get('/api/alert-config', requireAuth(['admin']), (req, res) => {
  res.json(loadAlertConfig());
});

app.post('/api/alert-config', requireAuth(['admin']), (req, res) => {
  try {
    const current = loadAlertConfig();
    const next = {
      ...current,
      enabled: !!req.body.enabled,
      smtpUser: String(req.body.smtpUser || '').trim(),
      smtpPass: String(req.body.smtpPass || ''),
      recipients: parseRecipients(req.body.recipients).join(', ')
    };

    const validationError = validateAlertConfig(next);
    if (validationError) {
      return res.status(400).json({ error: validationError });
    }

    saveAlertConfigFile(next);
    queueAlertCheck('alert-config-save');
    res.json({ success: true, config: next });
  } catch (err) {
    console.error('POST /api/alert-config error:', err.message);
    res.status(500).json({ error: 'Could not save alert settings' });
  }
});

app.post('/api/alert-config/test', requireAuth(['admin']), async (req, res) => {
  const config = loadAlertConfig();
  const validationError = validateAlertConfig(config, { forTest: true });
  if (validationError) {
    return res.status(400).json({ error: validationError });
  }

  const recipients = parseRecipients(config.recipients);

  try {
    await sendConfiguredEmail(config, 'MotorStock test email', [
      'This is a test email from MotorStock alert settings.',
      '',
      `Sender: ${config.smtpUser}`,
      `Recipients: ${recipients.join(', ')}`,
      `Sent at: ${new Date().toLocaleString('en-IN')}`
    ]);

    res.json({ success: true, message: `Test email sent to ${recipients.join(', ')}` });
  } catch (err) {
    console.error('POST /api/alert-config/test error:', err);
    res.status(502).json({ error: getAlertErrorMessage(err) });
  }
});

setInterval(() => {
  queueAlertCheck('interval');
}, ALERT_CHECK_INTERVAL_MS);

function getLocalIP() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets))
    for (const net of nets[name])
      if (net.family === 'IPv4' && !net.internal) return net.address;
  return 'YOUR-PC-IP';
}

// ─── START ───────────────────────────────────────────────────────
app.listen(PORT, '0.0.0.0', () => {
  queueAlertCheck('startup');
  console.log('');
  console.log('  ╔════════════════════════════════════════════╗');
  console.log('  ║   MOTORSTOCK — Server v6.0 (Full ERP)       ║');
  console.log('  ╠════════════════════════════════════════════╣');
  console.log(`  ║  Local  : http://localhost:${PORT}             ║`);
  console.log(`  ║  Network: http://${getLocalIP()}:${PORT}         ║`);
  console.log('  ╠════════════════════════════════════════════╣');
  console.log('  ║  DB      : motorstock.db                   ║');
  console.log('  ║  Uploads : uploads/                        ║');
  console.log('  ║  Passwords: auth.json                      ║');
  console.log('  ╚════════════════════════════════════════════╝');
  console.log('');
});