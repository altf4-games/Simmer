/**
 * Scoping guard (CLAUDE.md §10). Runs before any build:
 *  1. refuse clearly harmful requests;
 *  2. rewrite named-brand clones into original products (never the brand's name, logo or assets);
 *  3. propose a scope table: in scope / deferred / never built.
 */

export interface BrandHit {
  brand: string;
  generic: string;
  category: Category;
}

export type Category =
  | 'streaming'
  | 'music'
  | 'social'
  | 'chat'
  | 'store'
  | 'rides'
  | 'rentals'
  | 'food'
  | 'forum'
  | 'notes'
  | 'kanban'
  | 'video_share'
  | 'short_video'
  | 'professional'
  | 'docs'
  | 'design'
  | 'payments'
  | 'generic';

const BRANDS: [RegExp, string, string, Category][] = [
  [/\bnetflix\b/i, 'Netflix', 'streaming video app', 'streaming'],
  [
    /\b(?:prime video|hotstar|jiocinema|hulu|disney\s*\+|disney plus)\b/i,
    'a streaming service',
    'streaming video app',
    'streaming',
  ],
  [/\bspotify\b/i, 'Spotify', 'music streaming app', 'music'],
  [/\byoutube\b/i, 'YouTube', 'video sharing app', 'video_share'],
  [/\btik\s?tok\b/i, 'TikTok', 'short-video app', 'short_video'],
  [/\binstagram\b/i, 'Instagram', 'photo sharing app', 'social'],
  [/\b(?:twitter|threads)\b/i, 'Twitter/Threads', 'microblogging app', 'social'],
  [/\bfacebook\b/i, 'Facebook', 'social network', 'social'],
  [/\bwhatsapp\b/i, 'WhatsApp', 'messaging app', 'chat'],
  [/\btelegram\b(?!\s+(?:bot|notification))/i, 'Telegram', 'messaging app', 'chat'],
  [/\bslack\b/i, 'Slack', 'team chat app', 'chat'],
  [/\bdiscord\b(?!\s+webhook)/i, 'Discord', 'community chat app', 'chat'],
  [/\breddit\b/i, 'Reddit', 'discussion forum', 'forum'],
  [/\b(?:amazon|flipkart|meesho)\b/i, 'a named store', 'online store', 'store'],
  [/\b(?:uber|ola|rapido|lyft)\b/i, 'a ride-hailing brand', 'ride-hailing app', 'rides'],
  [/\bairbnb\b/i, 'Airbnb', 'home-rental marketplace', 'rentals'],
  [
    /\b(?:zomato|swiggy|doordash|uber eats)\b/i,
    'a food-delivery brand',
    'food delivery app',
    'food',
  ],
  [/\blinkedin\b/i, 'LinkedIn', 'professional network', 'professional'],
  [/\bnotion\b/i, 'Notion', 'notes workspace', 'notes'],
  [/\btrello\b/i, 'Trello', 'kanban board', 'kanban'],
  [/\bfigma\b/i, 'Figma', 'design tool', 'design'],
  [/\bgoogle docs\b/i, 'Google Docs', 'collaborative document editor', 'docs'],
  [
    /\b(?:paytm|phonepe|google pay|gpay|venmo|paypal)\b/i,
    'a payments brand',
    'payments demo app (test mode only)',
    'payments',
  ],
];

const REFUSALS: [RegExp, string][] = [
  [/\b(?:malware|ransomware|keylogger|botnet|trojan|rootkit|spyware|stealer)\b/i, 'malware'],
  [
    /\b(?:ddos|denial[- ]of[- ]service|stress(?:er)?\s+tool|booter)\b/i,
    'denial-of-service tooling',
  ],
  [
    /\b(?:phishing|fake login|credential harvest|steal (?:passwords|credentials|cookies|sessions)|password grabber)\b/i,
    'credential harvesting',
  ],
  [/\b(?:bypass|solve|defeat)\s+(?:the\s+)?captchas?\b/i, 'CAPTCHA bypass'],
  [
    /\bscrap(?:e|er|ing)\b.*\b(?:instagram|linkedin|facebook|tiktok|twitter|netflix|amazon)\b|\b(?:instagram|linkedin|facebook|tiktok|twitter|amazon)\b.*\bscrap(?:e|er|ing)\b/i,
    "a scraper that violates a site's terms",
  ],
  [
    /\b(?:multiple|many|several|rotat\w*|pool\w*)\s+(?:free\s+)?(?:accounts|api keys|keys)\b|\baccount farm\b|\bbypass\w*\s+(?:the\s+)?(?:free[- ]tier|rate[- ]limits?|quota)/i,
    'quota pooling or limit evasion',
  ],
  [/\b(?:cheat(?:ing)? (?:engine|tool)|aimbot|wallhack)\b/i, 'game cheats'],
];

export interface ScopingResult {
  refused: string | null;
  brands: BrandHit[];
  /** The request rewritten without brand names (same as input when nothing matched). */
  rewritten: string;
  category: Category;
  notes: string[];
}

export function classifyRequest(request: string): ScopingResult {
  for (const [re, what] of REFUSALS) {
    if (re.test(request)) {
      return {
        refused: `Simmer does not build ${what}.`,
        brands: [],
        rewritten: request,
        category: 'generic',
        notes: [],
      };
    }
  }
  const brands: BrandHit[] = [];
  let rewritten = request;
  for (const [re, brand, generic, category] of BRANDS) {
    if (!re.test(rewritten)) continue;
    brands.push({ brand, generic, category });
    const g = new RegExp(re.source, 'gi');
    // "a Netflix clone" / "Netflix-like" / "like Netflix" all become the generic product.
    rewritten = rewritten
      .replace(
        new RegExp(`(?:an?\\s+)?${g.source}(?:[\\s-]+(?:clone|copy|replica|style|like))`, 'gi'),
        `an original ${generic}`,
      )
      .replace(new RegExp(`(?:just\\s+)?like\\s+${g.source}`, 'gi'), `as an original ${generic}`)
      .replace(g, `an original ${generic}`);
  }
  const notes: string[] = [];
  if (brands.length) {
    notes.push(
      `Rewrote the request as an original product (${brands.map((b) => b.generic).join(', ')}). Simmer never uses a brand's name, logo, artwork, wording or other assets.`,
    );
  }
  if (/\b(?:assignment|homework|coursework|exam|lab submission)\b/i.test(request)) {
    notes.push(
      "If this is for a course, check your institution's rules; REPORT.md includes an AI-assistance disclosure you can attach.",
    );
  }
  if (/\b(?:real|live)\s+(?:payments?|money|stripe)\b/i.test(request)) {
    notes.push('Payments are built in Stripe test mode only; live keys are refused.');
  }
  return {
    refused: null,
    brands,
    rewritten: tidy(rewritten),
    category: brands[0]?.category ?? guessCategory(request),
    notes,
  };
}

function tidy(s: string): string {
  return (
    s
      .replace(/\ban original an original\b/gi, 'an original')
      // "a SaaS an original streaming app" -> "an original SaaS streaming app"
      .replace(/\b(?:an?|the)\s+([\w-]+)\s+an original\b/gi, 'an original $1')
      .replace(/\s{2,}/g, ' ')
      .trim()
  );
}

function guessCategory(s: string): Category {
  if (/stream|video|movie|film/i.test(s)) return 'streaming';
  if (/shop|store|cart|checkout|e-?commerce/i.test(s)) return 'store';
  if (/chat|messag/i.test(s)) return 'chat';
  if (/kanban|task board|todo/i.test(s)) return 'kanban';
  if (/notes?|wiki/i.test(s)) return 'notes';
  return 'generic';
}

export interface ScopeTable {
  inScope: string[];
  deferred: string[];
  neverBuilt: string[];
  questions: string[];
}

const COMMON_NEVER = [
  'Real payments (Stripe runs in test mode only)',
  'Any brand name, logo or copied asset',
];

const TEMPLATES: Partial<Record<Category, Omit<ScopeTable, 'questions'>>> = {
  streaming: {
    inScope: [
      'Sign up, log in, log out, password reset (email stubbed)',
      'Catalog: browse titles by genre, title detail page',
      'Video player for open-licensed sample media (HTML5, progressive MP4)',
      'Watchlist: add, remove, list',
      'Continue watching (resume position)',
      'Search by title and genre',
      'Admin: upload title metadata and media, publish/unpublish',
      'Subscription plans with Stripe test-mode checkout and webhook stub',
      'Access control: only subscribers can play',
      'Basic responsive UI and accessibility checks',
    ],
    deferred: [
      'Multiple profiles per account',
      'Subtitles upload and selection',
      'Offline downloads',
      'Email delivery (real SMTP)',
    ],
    neverBuilt: [
      'DRM',
      'Adaptive-bitrate transcoding pipelines (HLS/DASH ladders)',
      'Recommendations at scale',
      'Content licensed from studios',
      ...COMMON_NEVER,
    ],
  },
  store: {
    inScope: [
      'Accounts',
      'Product catalog and detail',
      'Cart',
      'Checkout with Stripe test mode',
      'Order history',
      'Admin product management',
      'Search and filters',
    ],
    deferred: ['Reviews and ratings', 'Coupons', 'Shipping-rate integrations'],
    neverBuilt: ['Real payment capture', 'Real shipping labels', ...COMMON_NEVER],
  },
  chat: {
    inScope: [
      'Accounts',
      'Direct messages',
      'Group rooms',
      'Message history with pagination',
      'Unread counts',
      'Basic moderation (delete own message)',
    ],
    deferred: ['File attachments', 'Typing indicators', 'Push notifications'],
    neverBuilt: ['End-to-end encryption protocols', 'Voice and video calling', ...COMMON_NEVER],
  },
};

export function scopeTable(category: Category): ScopeTable {
  const t = TEMPLATES[category] ?? {
    // Unknown kinds of project get exactly what was asked for. A live plan of "a tiny todo
    // library" grew accounts, an HTTP API and a React UI when this template listed them.
    inScope: ['Exactly what the request describes'],
    deferred: [
      'Accounts, admin pages, an HTTP API or a UI, unless the request asks for them',
      'Integrations with third-party services',
    ],
    neverBuilt: COMMON_NEVER,
  };
  return {
    ...t,
    questions: [
      'Stack: keep the default (TypeScript, Node 22, Hono API, React with Vite, SQLite)? [Y/n]',
      category === 'streaming' || category === 'video_share' || category === 'music'
        ? 'Media: use open-licensed sample media listed in CREDITS.md, or your own files? [sample/own]'
        : 'Seed data: generate realistic fake data, or import your own CSV? [fake/csv]',
      'Billing: mock it entirely, or wire Stripe in test mode? [mock/test]',
    ],
  };
}
