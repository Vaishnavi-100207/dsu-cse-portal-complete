require("dotenv").config();
const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const path = require("path");
const { ROLES, findUser } = require("./users");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === "production";

// ---- Session secret check (the server refuses to start without a strong secret) ----
const secret = process.env.SESSION_SECRET;
if (!secret || secret.length < 32) {
  console.error("Set SESSION_SECRET in .env to a random value of at least 32 characters.");
  console.error('Generate one with: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"');
  process.exit(1);
}

// Behind a reverse proxy (HTTPS terminated by nginx etc.) set TRUST_PROXY=1 so secure cookies work.
if (process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY) || 1);

app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      "img-src": ["'self'", "data:"],
      // Plain-HTTP localhost must not be force-upgraded to HTTPS during development.
      "upgrade-insecure-requests": isProd ? [] : null
    }
  }
}));
app.use(express.json({ limit: "30kb" }));
app.use("/api", (req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });

app.use(session({
  name: "dsu_portal_session", secret, resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: isProd, maxAge: 2 * 60 * 60 * 1000 }
}));

// Used so that unknown emails take as long to reject as wrong passwords (prevents account probing by timing).
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 12);

// Every API request re-reads the user record, so an admin changing a role or
// disabling an account takes effect immediately, even for people already logged in.
function requireLogin(req, res, next) {
  const sessionUser = req.session.user;
  if (!sessionUser) return res.status(401).json({ message: "Please log in first.", error: "Please log in first." });
  const user = findUser(sessionUser.email);
  if (!user || user.active === false || !ROLES.includes(user.role)) {
    return req.session.destroy(() => res.status(401).json({
      message: "Your access is no longer authorized.", error: "Your access is no longer authorized."
    }));
  }
  req.user = { email: user.email, role: user.role };
  next();
}

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false,
  message: { message: "Too many login attempts. Please wait 15 minutes and try again." } });

app.post("/api/login", loginLimiter, async (req, res, next) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    if (!email || !password) return res.status(400).json({ message: "Enter both email and password." });
    const user = findUser(email);
    const hash = user && typeof user.passwordHash === "string" ? user.passwordHash : DUMMY_HASH;
    const passwordOk = await bcrypt.compare(password, hash);
    if (!user || !passwordOk || !ROLES.includes(user.role) || user.active === false)
      return res.status(401).json({ message: "Email or password is incorrect, or access is not authorized." });
    // New session ID on login (prevents session fixation).
    req.session.regenerate(err => {
      if (err) return next(err);
      req.session.user = { email: user.email, role: user.role };
      req.session.save(saveErr => saveErr ? next(saveErr) : res.json({ message: "Login successful.", user: req.session.user }));
    });
  } catch (err) { next(err); }
});
app.get("/api/me", requireLogin, (req, res) => res.json({ user: req.user }));
app.post("/api/logout", (req, res) => req.session.destroy(err => {
  if (err) return res.status(500).json({ message: "Could not log out." });
  res.clearCookie("dsu_portal_session"); res.json({ message: "Logged out." });
}));

app.use("/api/admin", requireLogin, require("./admin"));
app.use("/api", requireLogin, require("./records"));
app.use("/api", (req, res) => res.status(404).json({ error: "Not found." }));

app.use(express.static(path.join(__dirname, "public")));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

// Central error handler: always JSON, never a stack trace.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = Number(err.status || err.statusCode) || 500;
  if (status >= 500) console.error(err);
  const message = status >= 500 ? "Something went wrong on the server."
    : err.type === "entity.parse.failed" ? "Invalid JSON in request." : err.message;
  res.status(status >= 400 && status < 600 ? status : 500).json({ error: message, message });
});

app.listen(PORT, () => console.log(`DSU CSE Portal running at http://localhost:${PORT}`));
