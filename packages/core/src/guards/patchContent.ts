import { scanForKeys } from './keyScanner.ts';

/**
 * Content rules for generated files. The test job has no secrets and no network, so these are
 * defence in depth: they catch obvious exfiltration attempts early and log them as findings.
 */
export interface ContentFinding {
  path: string;
  rule: string;
  line: number;
}

const RULES: { rule: string; re: RegExp }[] = [
  { rule: 'reads /proc/*/environ', re: /\/proc\/(?:self|\d+|\$\$|\$\{?\w+\}?)\/environ/ },
  {
    rule: 'dumps the whole environment',
    re: /JSON\.stringify\(\s*process\.env\s*\)|Object\.(?:entries|keys|values)\(\s*process\.env\s*\)|\bprintenv\b|os\.environ\b(?!\.get)|^\s*env\s*(?:\||>|$)/m,
  },
  { rule: 'spreads process.env into output', re: /\.\.\.\s*process\.env\b/ },
  {
    rule: 'shell download tool',
    re: /\b(?:curl|wget|nc|ncat|socat)\b[^\n]{0,300}(?:https?:\/\/|\s[\w.-]+:\d{2,5}\b)/,
  },
  { rule: 'eval of decoded data', re: /eval\(\s*(?:atob|Buffer\.from)\(/ },
  { rule: 'writes CI configuration', re: /['"`]\.github\/workflows/ },
  {
    rule: 'reads Claude or provider credential files',
    re: /\.claude\/\.credentials|\.claude\.json|\.config\/gh\/hosts\.yml|\.npmrc|\.netrc|\.aws\/credentials/,
  },
  {
    rule: 'GitHub runner token variables',
    re: /ACTIONS_RUNTIME_TOKEN|ACTIONS_ID_TOKEN_REQUEST|GITHUB_TOKEN/,
  },
];

export function scanContent(path: string, content: string): ContentFinding[] {
  const out: ContentFinding[] = [];
  for (const { rule, re } of RULES) {
    const m = re.exec(content);
    if (m) out.push({ path, rule, line: content.slice(0, m.index).split('\n').length });
  }
  for (const k of scanForKeys(content)) {
    out.push({
      path,
      rule: `embeds a ${k.kind} key-shaped string`,
      line: content.slice(0, k.index).split('\n').length,
    });
  }
  return out;
}
