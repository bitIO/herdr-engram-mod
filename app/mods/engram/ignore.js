// The projects the user ignores in the sync alert: one JSON array of names, shared with the CLI. Never engram's data.

export const ignoreFile = (home) => `${home}/.config/herdr-engram/ignored-projects.json`;

export function parseIgnored(text) {
  try {
    const list = JSON.parse(text ?? "[]");
    return Array.isArray(list) ? list.filter((n) => typeof n === "string") : [];
  } catch {
    return [];
  }
}

export const readIgnored = async (readTextFile, home) => parseIgnored(await readTextFile(ignoreFile(home)));

/** Adds the name to the list, or removes it when it is there. */
// shortcut: read-modify-write without a lock, so a simultaneous app+CLI toggle can lose one change; use an atomic rename if that matters.
export async function toggleIgnored(exec, readTextFile, home, name) {
  const list = await readIgnored(readTextFile, home);
  const next = list.includes(name) ? list.filter((n) => n !== name) : [...list, name];
  const r = await exec("sh", ["-c", 'mkdir -p "$(dirname "$1")" && printf %s "$2" > "$1"', "sh", ignoreFile(home), JSON.stringify(next)], { timeout: 5000 });
  if (r.code !== 0) throw new Error(r.stderr || "Can't save the ignore list.");
  return next;
}
