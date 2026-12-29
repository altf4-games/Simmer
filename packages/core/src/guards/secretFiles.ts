/**
 * Files that hold credentials by convention. Their contents are never sent to a model: the key
 * scanner redacts known key formats, but not an ordinary database password.
 */
const SECRET_FILE = [
  /^\.env(?:\..+)?$/,
  /^\.(?:npmrc|netrc|pypirc|pgpass|htpasswd|git-credentials|dockercfg|dev\.vars)$/,
  /\.(?:env|pem|key|p12|pfx|jks|keystore|kdbx|tfvars|tfstate|ovpn|ppk)(?:\.backup)?$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)$/,
  /^(?:client_)?secrets?(?:[._-][\w.-]+)?\.(?:json|ya?ml|toml|ini|txt)$/,
  /^credentials?(?:[._-][\w.-]+)?\.(?:json|ya?ml|toml|ini|txt|csv)$/,
  /^credentials$/,
  /service[-_]?account[\w.-]*\.json$/,
];
const SECRET_DIR = /(?:^|\/)\.(?:aws|ssh|gnupg|kube|docker|azure|gcloud)\//;
const TEMPLATE = /\.(?:example|sample|template|dist|defaults)$/;

export function isSecretFile(path: string): boolean {
  const p = path.toLowerCase();
  const name = p.split('/').pop() ?? p;
  if (TEMPLATE.test(name)) return false;
  return SECRET_DIR.test(p) || SECRET_FILE.some((re) => re.test(name));
}
