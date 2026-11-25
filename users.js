// Shared helpers for the authorized-user list (users.json).
// users.json is private: it holds emails, roles and bcrypt password hashes.
const fs = require("fs");
const path = require("path");

const USERS_FILE = path.join(__dirname, "users.json");
const ROLES = ["student", "faculty", "admin"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function readUsers() {
  try {
    const users = JSON.parse(fs.readFileSync(USERS_FILE, "utf8"));
    return Array.isArray(users) ? users : [];
  } catch {
    return [];
  }
}

// Write to a temporary file first, then rename, so a crash can never leave a half-written users.json.
function writeUsers(users) {
  const tmp = USERS_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(users, null, 2), "utf8");
  fs.renameSync(tmp, USERS_FILE);
}

function findUser(email) {
  const wanted = String(email || "").trim().toLowerCase();
  return readUsers().find(u => String(u.email).toLowerCase() === wanted);
}

module.exports = { USERS_FILE, ROLES, EMAIL_RE, readUsers, writeUsers, findUser };
