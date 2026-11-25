// Administrator-only routes: manage who may use the portal and what role they have.
const express = require("express");
const bcrypt = require("bcryptjs");
const { ROLES, EMAIL_RE, readUsers, writeUsers } = require("./users");

const router = express.Router();
const fail = (res, code, msg) => res.status(code).json({ error: msg });

router.use((req, res, next) =>
  req.user.role === "admin" ? next() : fail(res, 403, "Administrator access required."));

const publicUser = u => ({ email: u.email, role: u.role, active: u.active !== false });

router.get("/users", (req, res) => {
  res.json(readUsers().map(publicUser).sort((a, b) => a.email.localeCompare(b.email)));
});

// Create an authorized account (same rules as `npm run add-user`).
router.post("/users", async (req, res, next) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const role = String(req.body.role || "");
    const password = String(req.body.password || "");
    if (!EMAIL_RE.test(email) || email.length > 150) return fail(res, 400, "Enter a valid email address.");
    if (!ROLES.includes(role)) return fail(res, 400, "Role must be student, faculty or admin.");
    if (password.length < 8 || password.length > 72) return fail(res, 400, "Password must be 8 to 72 characters.");
    const users = readUsers();
    if (users.some(u => String(u.email).toLowerCase() === email)) return fail(res, 409, "That account already exists.");
    users.push({ email, role, passwordHash: await bcrypt.hash(password, 12), active: true });
    writeUsers(users);
    res.status(201).json(publicUser(users[users.length - 1]));
  } catch (err) { next(err); }
});

// Change a person's role or switch their access on/off.
router.patch("/users/:email", (req, res) => {
  const email = String(req.params.email || "").trim().toLowerCase();
  if (email === req.user.email.toLowerCase()) return fail(res, 400, "You cannot change your own role or access.");
  const users = readUsers();
  const user = users.find(u => String(u.email).toLowerCase() === email);
  if (!user) return fail(res, 404, "User not found.");
  if (req.body.role !== undefined) {
    if (!ROLES.includes(req.body.role)) return fail(res, 400, "Role must be student, faculty or admin.");
    user.role = req.body.role;
  }
  if (req.body.active !== undefined) user.active = Boolean(req.body.active);
  writeUsers(users);
  res.json(publicUser(user));
});

module.exports = router;
