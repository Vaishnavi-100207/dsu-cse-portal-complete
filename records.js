// Main API: events, guests, event photographs, student certificates, achievements, summaries.
// Every route runs behind requireLogin (see server.js), so req.user = { email, role } is always trusted.
const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
// Node's built-in SQLite (no native add-on to compile, so no Visual Studio / Python needed). Requires Node 22.13 or newer.
const { DatabaseSync } = require("node:sqlite");
const multer = require("multer");
const { readUsers } = require("./users");

const router = express.Router();
const db = new DatabaseSync(path.join(__dirname, "portal.db"));
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA foreign_keys = ON");

// ---------------------------------------------------------------- database
db.exec(`
CREATE TABLE IF NOT EXISTS events (
 id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, date TEXT NOT NULL,
 description TEXT DEFAULT '', location TEXT DEFAULT '',
 status TEXT NOT NULL DEFAULT 'pending', completed INTEGER NOT NULL DEFAULT 0, completed_at TEXT,
 created_by TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
 reviewed_by TEXT, reviewed_at TEXT, review_note TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS event_guests (
 id INTEGER PRIMARY KEY AUTOINCREMENT, event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
 name TEXT NOT NULL, designation TEXT DEFAULT '', organization TEXT DEFAULT '', bio TEXT DEFAULT '',
 added_by TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS event_photos (
 id INTEGER PRIMARY KEY AUTOINCREMENT, event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
 uploaded_by TEXT NOT NULL, original_name TEXT NOT NULL, stored_name TEXT NOT NULL UNIQUE,
 mime_type TEXT NOT NULL, size INTEGER NOT NULL, caption TEXT DEFAULT '',
 status TEXT NOT NULL DEFAULT 'pending', reviewed_by TEXT, reviewed_at TEXT, review_note TEXT DEFAULT '',
 uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS certificates (
 id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, original_name TEXT NOT NULL,
 stored_name TEXT NOT NULL UNIQUE, mime_type TEXT NOT NULL, size INTEGER NOT NULL,
 title TEXT DEFAULT '', issuer TEXT DEFAULT '',
 status TEXT NOT NULL DEFAULT 'pending', reviewed_by TEXT, reviewed_at TEXT, review_note TEXT DEFAULT '',
 uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS achievements (
 id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT DEFAULT '',
 owner TEXT NOT NULL, owner_role TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
 reviewed_by TEXT, reviewed_at TEXT, review_note TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
`);

// Upgrade databases created by the earlier version of this project (adds the new columns).
// Rows that already existed are marked 'approved' so nothing disappears after the upgrade.
function addColumn(table, column, definition) {
  const exists = db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column);
  if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
addColumn("events", "location", "TEXT DEFAULT ''");
addColumn("events", "status", "TEXT NOT NULL DEFAULT 'approved'");
addColumn("events", "completed", "INTEGER NOT NULL DEFAULT 0");
addColumn("events", "completed_at", "TEXT");
addColumn("events", "reviewed_by", "TEXT");
addColumn("events", "reviewed_at", "TEXT");
addColumn("events", "review_note", "TEXT DEFAULT ''");
addColumn("event_guests", "added_by", "TEXT DEFAULT ''");
addColumn("event_photos", "caption", "TEXT DEFAULT ''");
addColumn("event_photos", "status", "TEXT NOT NULL DEFAULT 'approved'");
addColumn("event_photos", "reviewed_by", "TEXT");
addColumn("event_photos", "reviewed_at", "TEXT");
addColumn("event_photos", "review_note", "TEXT DEFAULT ''");
addColumn("certificates", "issuer", "TEXT DEFAULT ''");
addColumn("certificates", "status", "TEXT NOT NULL DEFAULT 'approved'");
addColumn("certificates", "reviewed_by", "TEXT");
addColumn("certificates", "reviewed_at", "TEXT");
addColumn("certificates", "review_note", "TEXT DEFAULT ''");
addColumn("achievements", "reviewed_at", "TEXT");
addColumn("achievements", "review_note", "TEXT DEFAULT ''");

// ---------------------------------------------------------------- helpers
const STAFF = ["faculty", "admin"];
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_CERTIFICATES_PER_STUDENT = 50;
const fail = (res, code, msg) => res.status(code).json({ error: msg });
const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user.role) ? next() : fail(res, 403, "You do not have permission for this action.");
const clean = (v, max = 500) => String(v ?? "").trim().slice(0, max);
const nowIso = () => new Date().toISOString();
const rm = p => { try { fs.unlinkSync(p); } catch {} };

function todayLocal() {
  const d = new Date(), p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
// Browsers send UTF-8 file names that multer reads as latin1; repair them when that is clearly what happened.
function fixName(name) {
  const fixed = Buffer.from(String(name), "latin1").toString("utf8");
  return clean(fixed.includes("\uFFFD") ? name : fixed, 200);
}

router.param("id", (req, res, next, value) => {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, "Invalid id.");
  req.id = id;
  next();
});

// ---- who may do what with an event (enforced here, never trusted from the browser)
const getEvent = id => db.prepare("SELECT * FROM events WHERE id=?").get(id);
// Admins see everything. Faculty see approved events plus their own. Students see approved events only.
const canSeeEvent = (u, e) => u.role === "admin" || e.status === "approved" || (u.role === "faculty" && e.created_by === u.email);
const canDeleteEvent = (u, e) => u.role === "admin" || (u.role === "faculty" && e.created_by === u.email && e.status !== "approved");
const canCompleteEvent = (u, e) => STAFF.includes(u.role) && e.status === "approved" && !e.completed && e.date <= todayLocal();
const canAddPhotos = (u, e) => STAFF.includes(u.role) && e.status === "approved" && !!e.completed;

function loadEvent(req, res, next) {
  const e = getEvent(req.id);
  if (!e || !canSeeEvent(req.user, e)) return fail(res, 404, "Event not found.");
  req.event = e;
  next();
}

// ---- uploads
const certDir = path.join(__dirname, "uploads", "certificates");
const photoDir = path.join(__dirname, "uploads", "event-photos");
fs.mkdirSync(certDir, { recursive: true });
fs.mkdirSync(photoDir, { recursive: true });
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const CERT_TYPES = new Set([...IMAGE_TYPES, "application/pdf"]);

function uploader(dir, allowed, maxFiles) {
  return multer({
    storage: multer.diskStorage({ destination: (req, file, cb) => cb(null, dir), filename: (req, file, cb) => cb(null, crypto.randomUUID()) }),
    limits: { fileSize: MAX_BYTES, files: maxFiles },
    fileFilter: (req, file, cb) => allowed.has(file.mimetype) ? cb(null, true)
      : cb(new Error(allowed === IMAGE_TYPES ? "Only JPG, PNG and WEBP images are allowed." : "Only PDF, JPG, PNG and WEBP files are allowed."))
  });
}
const certUpload = uploader(certDir, CERT_TYPES, 1).single("certificate");
const photoUpload = uploader(photoDir, IMAGE_TYPES, 8).array("photos", 8);

const handleUpload = mw => (req, res, next) => mw(req, res, err => {
  if (!err) return next();
  let msg = err.message;
  if (err.code === "LIMIT_FILE_SIZE") msg = "File is too large. The maximum is 8 MB per file.";
  else if (err.code === "LIMIT_UNEXPECTED_FILE") msg = "Too many files (certificates: 1 file, photos: up to 8 at a time).";
  fail(res, 400, msg);
});

// The browser-supplied MIME type can be faked, so check the real file signature ("magic bytes") too.
function sniffType(file) {
  const fd = fs.openSync(file, "r");
  const b = Buffer.alloc(16);
  fs.readSync(fd, b, 0, 16, 0);
  fs.closeSync(fd);
  if (b.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}
const verifyUploads = (allowed, emptyMsg) => (req, res, next) => {
  const files = req.files || (req.file ? [req.file] : []);
  if (!files.length) return fail(res, 400, emptyMsg);
  for (const f of files) {
    const type = sniffType(f.path);
    if (!type || !allowed.has(type)) {
      files.forEach(x => rm(x.path));
      return fail(res, 400, `"${fixName(f.originalname)}" is not a valid ${allowed === IMAGE_TYPES ? "JPG, PNG or WEBP image" : "PDF, JPG, PNG or WEBP file"}.`);
    }
    f.detectedType = type;
  }
  next();
};

function sendStored(res, dir, row, { inline = false, cache = "private, no-store" } = {}) {
  if (!fs.existsSync(path.join(dir, row.stored_name))) return fail(res, 404, "File not found.");
  const encoded = encodeURIComponent(row.original_name).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  res.setHeader("Content-Type", row.mime_type);
  res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encoded}`);
  res.setHeader("Cache-Control", cache);
  res.sendFile(row.stored_name, { root: dir, dotfiles: "allow" }, err => { if (err && !res.headersSent) fail(res, 500, "Could not send the file."); });
}

// One review handler for every kind of record an admin can approve or reject.
const reviewHandler = table => (req, res) => {
  const status = req.body.status;
  if (!["approved", "rejected"].includes(status)) return fail(res, 400, "Status must be approved or rejected.");
  const result = db.prepare(`UPDATE ${table} SET status=?, reviewed_by=?, reviewed_at=?, review_note=? WHERE id=?`)
    .run(status, req.user.email, nowIso(), clean(req.body.note, 500), req.id);
  if (!result.changes) return fail(res, 404, "Record not found.");
  res.json({ ok: true, status });
};

// ---------------------------------------------------------------- events
router.get("/events", (req, res) => {
  const u = req.user, staff = STAFF.includes(u.role), order = "ORDER BY date DESC, id DESC";
  const events = u.role === "admin" ? db.prepare(`SELECT * FROM events ${order}`).all()
    : u.role === "faculty" ? db.prepare(`SELECT * FROM events WHERE status='approved' OR created_by=? ${order}`).all(u.email)
    : db.prepare(`SELECT * FROM events WHERE status='approved' ${order}`).all();
  const group = (rows) => { const m = new Map(); rows.forEach(r => { if (!m.has(r.event_id)) m.set(r.event_id, []); m.get(r.event_id).push(r); }); return m; };
  const guests = group(db.prepare("SELECT * FROM event_guests ORDER BY id").all());
  const photos = group(db.prepare("SELECT * FROM event_photos ORDER BY id DESC").all());
  const photoVisible = p => u.role === "admin" || p.status === "approved" || (u.role === "faculty" && p.uploaded_by === u.email);

  res.json(events.map(e => ({
    id: e.id, title: e.title, date: e.date, location: e.location, description: e.description,
    status: e.status, completed: !!e.completed,
    ...(staff ? { created_by: e.created_by, review_note: e.review_note, reviewed_by: e.reviewed_by } : {}),
    canDelete: canDeleteEvent(u, e), canComplete: canCompleteEvent(u, e), canAddPhotos: canAddPhotos(u, e), canAddGuests: staff,
    guests: (guests.get(e.id) || []).map(g => ({
      id: g.id, name: g.name, designation: g.designation, organization: g.organization, bio: g.bio,
      canDelete: u.role === "admin" || (staff && g.added_by === u.email)
    })),
    photos: (photos.get(e.id) || []).filter(photoVisible).map(p => ({
      id: p.id, caption: p.caption, original_name: p.original_name, status: p.status, uploaded_at: p.uploaded_at,
      ...(staff ? { uploaded_by: p.uploaded_by } : {}),
      canDelete: u.role === "admin" || (u.role === "faculty" && p.uploaded_by === u.email)
    }))
  })));
});

// Faculty propose events (they wait for admin approval); an admin's own events are approved immediately.
router.post("/events", requireRole(...STAFF), (req, res) => {
  const title = clean(req.body.title, 150), date = clean(req.body.date, 10);
  if (!title || !validDate(date)) return fail(res, 400, "Event title and a valid date are required.");
  const admin = req.user.role === "admin";
  const info = db.prepare(`INSERT INTO events(title,date,description,location,created_by,status,reviewed_by,reviewed_at) VALUES(?,?,?,?,?,?,?,?)`)
    .run(title, date, clean(req.body.description, 2000), clean(req.body.location, 150), req.user.email,
      admin ? "approved" : "pending", admin ? req.user.email : null, admin ? nowIso() : null);
  res.status(201).json({ id: info.lastInsertRowid, status: admin ? "approved" : "pending" });
});

router.patch("/events/:id/review", requireRole("admin"), reviewHandler("events"));

router.patch("/events/:id/complete", requireRole(...STAFF), loadEvent, (req, res) => {
  const e = req.event;
  if (e.status !== "approved") return fail(res, 409, "Only approved events can be marked completed.");
  if (e.completed) return fail(res, 409, "This event is already marked completed.");
  if (e.date > todayLocal()) return fail(res, 409, "This event is on a future date, so it cannot be marked completed yet.");
  db.prepare("UPDATE events SET completed=1, completed_at=? WHERE id=?").run(nowIso(), e.id);
  res.json({ ok: true });
});

router.delete("/events/:id", requireRole(...STAFF), loadEvent, (req, res) => {
  if (!canDeleteEvent(req.user, req.event)) return fail(res, 403, "Only an admin can delete an approved event.");
  const photos = db.prepare("SELECT stored_name FROM event_photos WHERE event_id=?").all(req.id);
  db.prepare("DELETE FROM events WHERE id=?").run(req.id);
  photos.forEach(p => rm(path.join(photoDir, p.stored_name)));
  res.json({ ok: true });
});

// ---------------------------------------------------------------- guests
router.post("/events/:id/guests", requireRole(...STAFF), loadEvent, (req, res) => {
  const name = clean(req.body.name, 150);
  if (!name) return fail(res, 400, "Guest name is required.");
  const info = db.prepare("INSERT INTO event_guests(event_id,name,designation,organization,bio,added_by) VALUES(?,?,?,?,?,?)")
    .run(req.id, name, clean(req.body.designation, 150), clean(req.body.organization, 150), clean(req.body.bio, 1000), req.user.email);
  res.status(201).json({ id: info.lastInsertRowid });
});
router.delete("/guests/:id", requireRole(...STAFF), (req, res) => {
  const g = db.prepare("SELECT * FROM event_guests WHERE id=?").get(req.id);
  if (!g) return fail(res, 404, "Guest not found.");
  if (req.user.role !== "admin" && g.added_by !== req.user.email) return fail(res, 403, "You can only remove guests you added.");
  db.prepare("DELETE FROM event_guests WHERE id=?").run(req.id);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- event photographs
// Allowed only for approved events that staff have marked completed. Faculty uploads wait for admin approval.
function checkPhotoUploadAllowed(req, res, next) {
  const e = req.event;
  if (e.status !== "approved") return fail(res, 409, "Photographs can only be added to approved events.");
  if (!e.completed) return fail(res, 409, "Mark the event as completed before uploading photographs.");
  next();
}
router.post("/events/:id/photos", requireRole(...STAFF), loadEvent, checkPhotoUploadAllowed,
  handleUpload(photoUpload), verifyUploads(IMAGE_TYPES, "Choose at least one photograph."), (req, res) => {
    const admin = req.user.role === "admin", caption = clean(req.body.caption, 200);
    try {
      const insert = db.prepare(`INSERT INTO event_photos(event_id,uploaded_by,original_name,stored_name,mime_type,size,caption,status,reviewed_by,reviewed_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`);
      const ids = req.files.map(f => insert.run(req.id, req.user.email, fixName(f.originalname), f.filename, f.detectedType, f.size, caption,
        admin ? "approved" : "pending", admin ? req.user.email : null, admin ? nowIso() : null).lastInsertRowid);
      res.status(201).json({ ids, status: admin ? "approved" : "pending" });
    } catch (err) {
      req.files.forEach(f => rm(f.path));
      throw err;
    }
  });

router.get("/photos/pending", requireRole("admin"), (req, res) => {
  res.json(db.prepare(`SELECT p.id, p.event_id, p.caption, p.original_name, p.uploaded_by, p.uploaded_at, e.title AS event_title
    FROM event_photos p JOIN events e ON e.id = p.event_id WHERE p.status='pending' ORDER BY p.id`).all());
});
router.get("/photos/:id", (req, res) => {
  const row = db.prepare("SELECT * FROM event_photos WHERE id=?").get(req.id);
  const u = req.user;
  const visible = row && (u.role === "admin" || row.status === "approved" || (u.role === "faculty" && row.uploaded_by === u.email));
  if (!visible) return fail(res, 404, "Photo not found.");
  sendStored(res, photoDir, row, { inline: true, cache: "private, max-age=300" });
});
router.patch("/photos/:id/review", requireRole("admin"), reviewHandler("event_photos"));
router.delete("/photos/:id", requireRole(...STAFF), (req, res) => {
  const row = db.prepare("SELECT * FROM event_photos WHERE id=?").get(req.id);
  if (!row) return fail(res, 404, "Photo not found.");
  if (req.user.role !== "admin" && row.uploaded_by !== req.user.email) return fail(res, 403, "You can only delete photographs you uploaded.");
  db.prepare("DELETE FROM event_photos WHERE id=?").run(row.id);
  rm(path.join(photoDir, row.stored_name));
  res.json({ ok: true });
});

// ---------------------------------------------------------------- certificates
// Students: their own certificates (all statuses). Faculty: approved certificates only. Admin: everything.
const certificateCols = "id, owner, original_name, title, issuer, size, status, review_note, reviewed_by, uploaded_at";
router.get("/certificates", (req, res) => {
  const u = req.user;
  const rows = u.role === "admin" ? db.prepare(`SELECT ${certificateCols} FROM certificates ORDER BY id DESC`).all()
    : u.role === "faculty" ? db.prepare(`SELECT ${certificateCols} FROM certificates WHERE status='approved' ORDER BY id DESC`).all()
    : db.prepare(`SELECT ${certificateCols} FROM certificates WHERE owner=? ORDER BY id DESC`).all(u.email);
  res.json(rows.map(r => ({ ...r, canDelete: u.role === "admin" || (r.owner === u.email && r.status !== "approved") })));
});
function checkCertificateQuota(req, res, next) {
  const count = db.prepare("SELECT COUNT(*) c FROM certificates WHERE owner=?").get(req.user.email).c;
  if (count >= MAX_CERTIFICATES_PER_STUDENT) return fail(res, 400, `You have reached the limit of ${MAX_CERTIFICATES_PER_STUDENT} certificates. Delete one to upload another.`);
  next();
}
router.post("/certificates", requireRole("student"), checkCertificateQuota, handleUpload(certUpload),
  verifyUploads(CERT_TYPES, "Choose a certificate file."), (req, res) => {
    const f = req.file, original = fixName(f.originalname);
    const title = clean(req.body.title, 150) || original.replace(/\.[^.]+$/, "").slice(0, 150);
    try {
      const info = db.prepare("INSERT INTO certificates(owner,original_name,stored_name,mime_type,size,title,issuer,status) VALUES(?,?,?,?,?,?,?,'pending')")
        .run(req.user.email, original, f.filename, f.detectedType, f.size, title, clean(req.body.issuer, 150));
      res.status(201).json({ id: info.lastInsertRowid, status: "pending" });
    } catch (err) { rm(f.path); throw err; }
  });
router.get("/certificates/:id/download", (req, res) => {
  const row = db.prepare("SELECT * FROM certificates WHERE id=?").get(req.id);
  const u = req.user;
  const allowed = row && (u.role === "admin" || row.owner === u.email || (u.role === "faculty" && row.status === "approved"));
  if (!allowed) return fail(res, 404, "Certificate not found.");
  sendStored(res, certDir, row);
});
router.patch("/certificates/:id/review", requireRole("admin"), reviewHandler("certificates"));
router.delete("/certificates/:id", (req, res) => {
  const row = db.prepare("SELECT * FROM certificates WHERE id=?").get(req.id);
  const u = req.user;
  if (!row || (u.role !== "admin" && row.owner !== u.email)) return fail(res, 404, "Certificate not found.");
  if (u.role !== "admin" && row.status === "approved") return fail(res, 403, "Approved certificates can only be removed by an admin.");
  db.prepare("DELETE FROM certificates WHERE id=?").run(row.id);
  rm(path.join(certDir, row.stored_name));
  res.json({ ok: true });
});

// ---------------------------------------------------------------- achievements
// Admin sees all. Students and faculty see their own. Student and faculty submissions need admin approval.
router.get("/achievements", (req, res) => {
  const u = req.user;
  const rows = u.role === "admin" ? db.prepare("SELECT * FROM achievements ORDER BY id DESC").all()
    : db.prepare("SELECT * FROM achievements WHERE owner=? ORDER BY id DESC").all(u.email);
  res.json(rows.map(r => ({ ...r, canDelete: u.role === "admin" || (r.owner === u.email && r.status !== "approved") })));
});
router.post("/achievements", (req, res) => {
  const title = clean(req.body.title, 150);
  if (!title) return fail(res, 400, "Title is required.");
  const admin = req.user.role === "admin", status = admin ? "approved" : "pending";
  const info = db.prepare("INSERT INTO achievements(title,description,owner,owner_role,status,reviewed_by,reviewed_at) VALUES(?,?,?,?,?,?,?)")
    .run(title, clean(req.body.description, 1000), req.user.email, req.user.role, status, admin ? req.user.email : null, admin ? nowIso() : null);
  res.status(201).json({ id: info.lastInsertRowid, status });
});
router.patch("/achievements/:id/review", requireRole("admin"), reviewHandler("achievements"));
router.delete("/achievements/:id", (req, res) => {
  const row = db.prepare("SELECT * FROM achievements WHERE id=?").get(req.id);
  const u = req.user;
  if (!row || (u.role !== "admin" && row.owner !== u.email)) return fail(res, 404, "Achievement not found.");
  if (u.role !== "admin" && row.status === "approved") return fail(res, 403, "Approved achievements can only be removed by an admin.");
  db.prepare("DELETE FROM achievements WHERE id=?").run(row.id);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- dashboard numbers
const count = (sql, ...args) => db.prepare(sql).get(...args).c;
router.get("/summary", (req, res) => {
  const u = req.user;
  if (u.role === "admin") return res.json({
    role: "admin",
    events: count("SELECT COUNT(*) c FROM events WHERE status='approved'"),
    certificates: count("SELECT COUNT(*) c FROM certificates WHERE status='approved'"),
    achievements: count("SELECT COUNT(*) c FROM achievements WHERE status='approved'"),
    users: readUsers().filter(x => x.active !== false).length,
    pendingEvents: count("SELECT COUNT(*) c FROM events WHERE status='pending'"),
    pendingCertificates: count("SELECT COUNT(*) c FROM certificates WHERE status='pending'"),
    pendingPhotos: count("SELECT COUNT(*) c FROM event_photos WHERE status='pending'"),
    pendingAchievements: count("SELECT COUNT(*) c FROM achievements WHERE status='pending'")
  });
  if (u.role === "faculty") return res.json({
    role: "faculty",
    events: count("SELECT COUNT(*) c FROM events WHERE status='approved'"),
    upcomingEvents: count("SELECT COUNT(*) c FROM events WHERE status='approved' AND completed=0"),
    myPendingEvents: count("SELECT COUNT(*) c FROM events WHERE created_by=? AND status='pending'", u.email),
    myPendingPhotos: count("SELECT COUNT(*) c FROM event_photos WHERE uploaded_by=? AND status='pending'", u.email),
    myAchievements: count("SELECT COUNT(*) c FROM achievements WHERE owner=?", u.email)
  });
  res.json({
    role: "student",
    myCertificates: count("SELECT COUNT(*) c FROM certificates WHERE owner=?", u.email),
    approvedCertificates: count("SELECT COUNT(*) c FROM certificates WHERE owner=? AND status='approved'", u.email),
    pendingCertificates: count("SELECT COUNT(*) c FROM certificates WHERE owner=? AND status='pending'", u.email),
    myAchievements: count("SELECT COUNT(*) c FROM achievements WHERE owner=?", u.email)
  });
});

module.exports = router;
