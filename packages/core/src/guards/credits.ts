/**
 * Media attribution manifest (CLAUDE.md §10). Every media asset in the generated project must be
 * listed in CREDITS.md with a licence and a source URL, or the run fails.
 *
 * CREDITS.md format (a Markdown table; extra columns are ignored):
 *   | File | Title | Licence | Source |
 *   | --- | --- | --- | --- |
 *   | public/media/sample.mp4 | Sample | CC BY 4.0 | https://... |
 */

export const MEDIA_EXTENSIONS =
  /\.(?:mp4|webm|mov|mkv|m4v|mp3|ogg|oga|wav|flac|m4a|aac|png|jpe?g|gif|webp|avif|svg|vtt|srt)$/i;

export interface CreditRow {
  file: string;
  licence: string;
  source: string;
}

export function parseCredits(md: string): CreditRow[] {
  const rows: CreditRow[] = [];
  for (const line of md.split('\n')) {
    if (!/^\s*\|/.test(line) || /^\s*\|\s*-{3,}/.test(line)) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim().replace(/^`|`$/g, ''));
    if (cells.length < 4 || /^file$/i.test(cells[0] ?? '')) continue;
    rows.push({ file: cells[0]!, licence: cells[2]!, source: cells[3]! });
  }
  return rows;
}

const OK_LICENCES =
  /\b(?:CC0|CC BY(?:-SA)?(?: \d\.\d)?|CC-BY(?:-SA)?(?:-\d\.\d)?|Public Domain|MIT|Apache-2\.0|OFL|Unsplash License|Pexels License|Own work)\b/i;

export interface CreditsCheck {
  missing: string[];
  incomplete: { file: string; problem: string }[];
}

/**
 * @param assets repository paths of media files (callers filter with MEDIA_EXTENSIONS; UI icons
 *   under an `icons/` folder may be excluded by the caller if they are generated)
 */
export function checkCredits(assets: string[], creditsMd: string | undefined): CreditsCheck {
  const rows = creditsMd ? parseCredits(creditsMd) : [];
  const byFile = new Map(rows.map((r) => [r.file, r] as const));
  const missing: string[] = [];
  const incomplete: CreditsCheck['incomplete'] = [];
  for (const a of assets) {
    const r = byFile.get(a);
    if (!r) {
      missing.push(a);
      continue;
    }
    if (!OK_LICENCES.test(r.licence))
      incomplete.push({
        file: a,
        problem: `licence "${r.licence}" is not on the accepted list (CC0, CC BY, CC BY-SA, public domain, MIT, Apache-2.0, OFL, own work)`,
      });
    if (!/^https?:\/\/\S+$/.test(r.source) && !/own work/i.test(r.licence))
      incomplete.push({ file: a, problem: 'source must be a URL' });
    if (/\bNC\b|NonCommercial|\bND\b|NoDerivatives/i.test(r.licence))
      incomplete.push({
        file: a,
        problem: 'non-commercial or no-derivatives licences are not accepted',
      });
  }
  return { missing, incomplete };
}
