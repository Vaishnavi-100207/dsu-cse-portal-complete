// Create (or update) an authorized portal account.  Usage:  npm run add-user
// The password is typed hidden and stored only as a bcrypt hash in users.json.
const readline = require("readline");
const bcrypt = require("bcryptjs");
const { ROLES, EMAIL_RE, readUsers, writeUsers } = require("../users");

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
let muted = false;
const realWrite = rl._writeToOutput;
rl._writeToOutput = function (text) { if (!muted) realWrite.call(rl, text); };

const ask = (question, { hidden = false } = {}) => new Promise(resolve => {
  rl.question(question, answer => { muted = false; if (hidden) process.stdout.write("\n"); resolve(answer); });
  muted = hidden;
});

(async () => {
  try {
    const email = (await ask("University email: ")).trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw new Error("That does not look like a valid email address.");

    const role = (await ask(`Role (${ROLES.join("/")}): `)).trim().toLowerCase();
    if (!ROLES.includes(role)) throw new Error(`Role must be one of: ${ROLES.join(", ")}.`);

    const users = readUsers();
    const existing = users.find(u => String(u.email).toLowerCase() === email);
    if (existing) {
      const answer = (await ask("That account already exists. Update its role and password? (y/N): ")).trim().toLowerCase();
      if (answer !== "y") { console.log("No changes made."); return; }
    }

    const password = await ask("Password (min 8 characters, hidden): ", { hidden: true });
    if (password.length < 8 || password.length > 72) throw new Error("Password must be 8 to 72 characters.");
    const confirm = await ask("Confirm password: ", { hidden: true });
    if (confirm !== password) throw new Error("Passwords do not match.");

    const passwordHash = await bcrypt.hash(password, 12);
    if (existing) { existing.role = role; existing.passwordHash = passwordHash; existing.active = true; }
    else users.push({ email, role, passwordHash, active: true });
    writeUsers(users);
    console.log(`${existing ? "Updated" : "Created"} ${role} account for ${email}.`);
  } catch (err) {
    console.error("Error: " + err.message);
    process.exitCode = 1;
  } finally {
    rl.close();
  }
})();
