import "server-only";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { writeAtomic } from "../files";
import { CACHE_DIR } from "../paths";

export const codexFile = path.join(CACHE_DIR, ".pen-codex.json");

export async function codexStatus() {
  try {
    const { expires } = JSON.parse(await readFile(codexFile, "utf8"));
    return { expires };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { expires: null };
    throw e;
  }
}

// Check the shape pi needs, not authenticity. Only the Codex backend can authorize a request.
export async function saveCodexToken(token: unknown) {
  if (typeof token !== "string" || token.length > 32768 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return null;
  let claims: { exp: number; "https://api.openai.com/auth"?: { chatgpt_account_id?: unknown } };
  try {
    claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
  } catch {
    return null;
  }
  const account = claims?.["https://api.openai.com/auth"]?.chatgpt_account_id;
  if (typeof account !== "string" || !account || !Number.isSafeInteger(claims.exp)) return null;
  const expires = claims.exp * 1000;
  if (expires <= Date.now() || !Number.isFinite(new Date(expires).getTime())) return null;
  await writeAtomic(codexFile, JSON.stringify({ token, expires }), { mode: 0o600 });
  return { expires };
}

export async function removeCodexToken() {
  await rm(codexFile, { force: true });
  return { expires: null };
}
