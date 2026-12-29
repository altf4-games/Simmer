import type { PackageMeta } from '@simmer/core';

/**
 * Registry metadata for the dependency gate. Runs in the prepare job (network, no secrets).
 * A failed lookup is reported as "does not exist" so unknown packages are never installed.
 */
export async function fetchPackageMeta(
  name: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PackageMeta> {
  const enc = name.startsWith('@')
    ? `@${encodeURIComponent(name.slice(1))}`
    : encodeURIComponent(name);
  try {
    const r = await fetchImpl(`https://registry.npmjs.org/${enc}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (r.status === 404) return { name, exists: false };
    if (!r.ok) return { name, exists: false };
    const doc = (await r.json()) as {
      time?: { created?: string };
      'dist-tags'?: { latest?: string };
      versions?: Record<
        string,
        {
          license?: string | { type?: string };
          deprecated?: string;
          scripts?: Record<string, string>;
        }
      >;
      license?: string | { type?: string };
      licenses?: { type?: string }[];
    };
    const latest = doc['dist-tags']?.latest;
    const v = latest ? doc.versions?.[latest] : undefined;
    const lic = v?.license ?? doc.license ?? doc.licenses?.[0];
    const scripts = v?.scripts ?? {};
    let weekly: number | null = null;
    try {
      const d = await fetchImpl(`https://api.npmjs.org/downloads/point/last-week/${enc}`, {
        signal: AbortSignal.timeout(20_000),
      });
      if (d.ok) weekly = ((await d.json()) as { downloads?: number }).downloads ?? null;
    } catch {
      weekly = null;
    }
    return {
      name,
      exists: true,
      created: doc.time?.created ?? null,
      weeklyDownloads: weekly,
      license: typeof lic === 'string' ? lic : (lic?.type ?? null),
      deprecated: !!v?.deprecated,
      hasInstallScripts: ['preinstall', 'install', 'postinstall'].some((k) => k in scripts),
    };
  } catch {
    return { name, exists: false };
  }
}
