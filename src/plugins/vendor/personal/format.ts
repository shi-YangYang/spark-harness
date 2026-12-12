const ALLOWED = new Set(["cwd", "model", "provider"]);

/** Keep supported SDK variables, escape unknown template markers. */
export function formatPersona(text: string): string {
  const src = String(text || "");
  if (!src.includes("{{")) return src;
  return src.replace(/\{\{([^{}]*)\}\}|(\{\{)/g, (all, name, open) => {
    if (name !== undefined && ALLOWED.has(name)) return all;
    if (open) return "{ {";
    return `{ {${name}}}`;
  });
}
