import { availableAgents } from "@/lib/construct/agents";
import { codexStatus, removeCodexToken, saveCodexToken } from "@/lib/construct/codex";
import { badRequest, noStore, readJson, route } from "@/lib/route";

export const GET = route(async () => noStore(await codexStatus()));

export const PUT = route(async (req) => {
  if (!availableAgents().includes("pi")) return badRequest("pi is unavailable.");
  const body = await readJson(req);
  const status = await saveCodexToken(body && typeof body === "object" && "token" in body && body.token);
  return status ? noStore(status) : badRequest("Enter an unexpired Codex OAuth access token.");
});

export const DELETE = route(async () => noStore(await removeCodexToken()));
