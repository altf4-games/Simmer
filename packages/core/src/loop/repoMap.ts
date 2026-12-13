/**
 * A compact map of the repository's source files: exported names (with a short signature) and
 * local imports. On an 8K-token request budget most file contents do not fit, but this does, and
 * it stops the commonest live failure: importing a module under the wrong name or extension.
 * Regex-based, so it is approximate (no tree-sitter), and capped.
 */
export function repoMap(files: { path: string; content: string }[], maxChars = 1800): string {
  const out: string[] = [];
  const src = files
    .filter(
      (f) =>
        /\.(?:[cm]?[jt]sx?)$/.test(f.path) && !/(^|\/)(tests?|node_modules|dist)\//.test(f.path),
    )
    .sort((a, b) => a.path.localeCompare(b.path));
  for (const f of src) {
    const exports: string[] = [];
    for (const m of f.content.matchAll(
      /^export\s+(?:default\s+)?(?:async\s+)?(function\*?|const|let|class|interface|type|enum)\s+(\w+)([^\n{=]*)/gm,
    )) {
      const sig =
        m[1] === 'function' || m[1] === 'function*'
          ? m[3]!.trim().replace(/\s+/g, ' ').slice(0, 80)
          : '';
      exports.push(`${m[2]}${sig}`);
    }
    for (const m of f.content.matchAll(/^export\s*\{([^}]+)\}/gm))
      exports.push(
        ...m[1]!
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
      );
    if (/^export\s+default\b/m.test(f.content) && !exports.some((e) => e.startsWith('default')))
      exports.push('default');
    const imports = [...f.content.matchAll(/^import[^'"]*['"](\.{1,2}\/[^'"]+)['"]/gm)].map(
      (m) => m[1]!,
    );
    const line = `${f.path}${exports.length ? `  exports ${exports.join('; ')}` : ''}${imports.length ? `  imports ${imports.join(', ')}` : ''}`;
    out.push(line);
  }
  // Two files with one module name (src/cli.js and src/cli.ts) confuse every model: an import of
  // './cli.js' loads the .js file while the model keeps editing the .ts one.
  const byBase = new Map<string, string[]>();
  for (const f of src) {
    const key = f.path.replace(/\.[cm]?[jt]sx?$/, '');
    byBase.set(key, [...(byBase.get(key) ?? []), f.path]);
  }
  const dupes = [...byBase.values()].filter((v) => v.length > 1);
  let text = out.join('\n');
  if (dupes.length) {
    text =
      dupes
        .map(
          (d) =>
            `NOTE: ${d.join(' and ')} are the same module in two languages. Imports resolve to the .js file first. Delete one of them (DELETE FILE) and keep the other.`,
        )
        .join('\n') + `\n${text}`;
  }
  if (text.length > maxChars) text = `${text.slice(0, maxChars).replace(/\n[^\n]*$/, '')}\n…`;
  return text;
}

/**
 * For "module not found" errors, name the files that do exist with that base name, so the next
 * attempt fixes the import instead of guessing again.
 */
export function importHints(failure: string, fileList: string[]): string[] {
  const hints: string[] = [];
  const seen = new Set<string>();
  const res = [
    /Failed to load url (\S+?)(?: \(resolved id: [^)]*\))? in (\S+?)\.(?=\s|$)/g,
    /Cannot find module '([^']+)'(?: imported from (\S+))?/g,
    /Failed to resolve import "([^"]+)" from "([^"]+)"/g,
  ];
  for (const re of res) {
    for (const m of failure.matchAll(re)) {
      const spec = m[1]!;
      if (!/^\.{1,2}\//.test(spec) || seen.has(spec)) continue;
      seen.add(spec);
      const base = spec
        .split('/')
        .pop()!
        .replace(/\.[cm]?[jt]sx?$/, '');
      const near = fileList.filter(
        (p) =>
          p
            .split('/')
            .pop()!
            .replace(/\.[cm]?[jt]sx?$/, '') === base,
      );
      const from = m[2] ? ` (from ${m[2].replace(/^.*?\/(src|tests|lib)\//, '$1/')})` : '';
      hints.push(
        near.length
          ? `The import ${spec}${from} does not resolve. Files with that name: ${near.join(', ')}. A .js file cannot import a .ts file by its .js name; use the same language for both or import the file that exists.`
          : `The import ${spec}${from} does not resolve and no file with that name exists. Create it or change the import.`,
      );
    }
  }
  return hints;
}
