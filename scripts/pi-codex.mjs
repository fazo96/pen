import { readFile } from "node:fs/promises";

// Keep pi's built-in model catalog and leave the server user's auth.json alone.
export default async function codex(pi) {
  const { token, expires } = JSON.parse(await readFile(process.env.PEN_CODEX_FILE, "utf8"));
  if (expires > Date.now()) {
    pi.registerProvider("openai-codex", { baseUrl: "https://chatgpt.com/backend-api", apiKey: token });
  }
}
