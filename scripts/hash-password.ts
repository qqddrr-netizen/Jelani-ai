import crypto from "node:crypto";
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
rl.question("أدخل كلمة المرور (لن تُحفظ): ", (password) => {
  const N = 16384;
  const r = 8;
  const p = 1;
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64, { N, r, p });
  console.log(`scrypt$${N}$${r}$${p}$${salt.toString("hex")}$${derived.toString("hex")}`);
  rl.close();
});
