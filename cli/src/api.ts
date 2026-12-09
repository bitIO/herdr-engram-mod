// Writes to engram, only through its HTTP API (never the database file).

// The relations engram accepts for a judgment (`POST /conflicts/judge`, engram 3.7.2), with what each means for the newer memory.
export const RELATIONS = [
  ["supersedes", "the newer memory replaces the older one"],
  ["conflicts_with", "they contradict each other"],
  ["related", "about the same thing, both stay valid"],
  ["compatible", "they agree"],
  ["scoped", "both are true, in different scopes"],
  ["not_conflict", "a false alarm"],
] as const;

export type Relation = (typeof RELATIONS)[number][0];

const base = (env: NodeJS.ProcessEnv) => `http://127.0.0.1:${env.ENGRAM_PORT || 7437}`;

// Resolves on success; rejects with a message fit for the screen. Nothing is retried, so a failure changed nothing.
async function call(method: string, path: string, body: unknown, env: NodeJS.ProcessEnv): Promise<void> {
  const headers: Record<string, string> = body ? { "content-type": "application/json" } : {};
  if (env.ENGRAM_HTTP_TOKEN) headers.authorization = `Bearer ${env.ENGRAM_HTTP_TOKEN}`;
  let res: Response;
  try {
    res = await fetch(base(env) + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
  } catch {
    throw new Error(`engram's HTTP API is not reachable at ${base(env).slice(7)}. Nothing was changed.`);
  }
  if (res.ok) return;
  const detail = await res.json().then((j) => j.error, () => "").catch(() => "");
  throw new Error(`engram refused it (${res.status}${detail ? `: ${String(detail).slice(0, 200)}` : ""}). Nothing was changed.`);
}

export const setPin = (observationId: string, pinned: boolean, env = process.env) =>
  call(pinned ? "PUT" : "DELETE", `/observations/${encodeURIComponent(observationId)}/pin`, null, env);

export const judge = (judgmentId: string, relation: Relation, env = process.env) =>
  call("POST", "/conflicts/judge", { judgment_id: judgmentId, relation }, env);
