// Writes to engram: only through its HTTP API, never the database. No herdr imports, so node can test it.

/** The verdicts POST /conflicts/judge accepts (engram 3.7). */
export const RELATIONS = [
  ["supersedes", "the new memory replaces the old one"],
  ["conflicts_with", "they contradict each other"],
  ["related", "about the same thing, both stay"],
  ["compatible", "both are true together"],
  ["scoped", "both are true, in different scopes"],
  ["not_conflict", "unrelated: not a conflict"],
];

// ENGRAM_PORT and ENGRAM_HTTP_TOKEN come from the user's environment, which exec inherits. The token goes
// to curl on stdin, so it never shows in the process list.
const SCRIPT = `printf 'Authorization: Bearer %s\\n' "$ENGRAM_HTTP_TOKEN" | curl -sS --max-time 5 -X "$1" -H @- -H 'Content-Type: application/json' \
  -w '\\n%{http_code}' \${3:+-d "$3"} "http://127.0.0.1:\${ENGRAM_PORT:-7437}$2"`;

const UNREACHABLE = "Can't reach engram's HTTP API (127.0.0.1, port ENGRAM_PORT or 7437). Nothing was changed.";

/** Resolves with the parsed JSON answer; rejects with a message fit for the panel. */
export async function request(exec, method, path, body = "") {
  let r;
  try {
    r = await exec("sh", ["-c", SCRIPT, "sh", method, path, body], { timeout: 8000 });
  } catch {
    throw new Error(UNREACHABLE);
  }
  if (r.code !== 0) throw new Error(UNREACHABLE);
  const at = r.stdout.lastIndexOf("\n");
  const status = Number(r.stdout.slice(at + 1));
  let answer = null;
  try { answer = JSON.parse(r.stdout.slice(0, at)); } catch {}
  if (status >= 200 && status < 300) return answer;
  if (status === 401 || status === 403) throw new Error("engram refused the request: set ENGRAM_HTTP_TOKEN. Nothing was changed.");
  throw new Error(`engram refused it: ${answer?.error ?? `HTTP ${status}`}. Nothing was changed.`);
}

export const setPinned = (exec, id, pinned) => {
  if (!Number.isInteger(id)) return Promise.reject(new Error("This memory has no id."));
  return request(exec, pinned ? "PUT" : "DELETE", `/observations/${id}/pin`);
};

/** relationId: the conflict's sync id (rel-…), the judgment_id of engram's API. */
export function judge(exec, relationId, relation) {
  if (!RELATIONS.some(([r]) => r === relation)) return Promise.reject(new Error(`Unknown relation ${relation}.`));
  return request(exec, "POST", "/conflicts/judge", JSON.stringify({ judgment_id: relationId, relation }));
}

// engram 3.7.2 checks the owner: PATCH and DELETE /observations/{id} need ?expected_project=<project> (409 on a mismatch).
const owned = (id, project) => (Number.isInteger(id) && project
  ? `/observations/${id}?expected_project=${encodeURIComponent(project)}`
  : null);

/** Title and content only. Not enrolled projects: the edit stays on this machine. */
export function editObservation(exec, id, project, { title, content }) {
  const path = owned(id, project);
  if (!path) return Promise.reject(new Error("This memory has no id or project."));
  if (!title.trim()) return Promise.reject(new Error("The title can't be empty."));
  return request(exec, "PATCH", path, JSON.stringify({ title, content }));
}

/** engram soft-deletes: the row stays, marked deleted. The panel can't undo it. */
export function deleteObservation(exec, id, project) {
  const path = owned(id, project);
  return path ? request(exec, "DELETE", path) : Promise.reject(new Error("This memory has no id or project."));
}
