import { basename, extname } from 'node:path';

/**
 * Which actions may run without asking. Pure functions, no Electron, so the
 * rules are easy to read and test. When in doubt, the answer is "ask".
 */

const SECRET_NAMES = [
  /^\.env(\..+)?$/,
  /^\.(npmrc|netrc|pgpass|pypirc|git-credentials|htpasswd|bash_history|zsh_history)$/,
  /^_netrc$/,
  /^id_[a-z0-9]+(\.pub)?$/,
  /\.(pem|key|pfx|p12|kdbx|keystore|jks|ppk|ovpn)$/,
  /^(credentials|secrets?|passwords?|shadow|master\.key|login data|cookies|web data|key4\.db|logins\.json|wallet\.dat)(\.(json|txt|ya?ml|csv|toml|xml))?$/,
];
const SECRET_DIRS = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
  '.docker',
  'gcloud',
  '.password-store',
  'keychains',
  'keyrings',
  'credentials',
  'protect',
  'vault',
];

/** Files whose contents must not reach a cloud model without the user's yes. */
export function isSensitivePath(path: string): boolean {
  const lower = path.toLowerCase();
  const parts = lower.split(/[\\/]+/).filter(Boolean);
  const name = parts[parts.length - 1] ?? '';
  if (name === '.env.example') return false;
  if (SECRET_NAMES.some((re) => re.test(name))) return true;
  if (parts.some((p) => SECRET_DIRS.includes(p))) return true;
  return /^\/(proc|sys|dev)\//.test(lower);
}

/** Network (UNC) paths can leak credentials just by being touched. */
export const isNetworkPath = (path: string): boolean => /^(\\\\|\/\/)/.test(path);

/** Types that open in a viewer or player and cannot run code. */
const SAFE_OPEN = new Set(
  (
    '.txt .md .log .csv .json .pdf .png .jpg .jpeg .gif .webp .bmp .heic .mp3 .wav .flac .ogg .m4a ' +
    '.mp4 .mkv .mov .avi .webm .epub'
  ).split(' '),
);
export const opensSafely = (path: string, isDirectory: boolean): boolean => {
  const ext = extname(basename(path)).toLowerCase();
  // Bundles such as Foo.app are folders that run code when opened.
  return isDirectory ? ext === '' : SAFE_OPEN.has(ext);
};

const NO_ARGS = /^$/;
const ANY = /^.*$/s;
/** Commands that only read, with the arguments they may take. */
const READ_ONLY: Record<'posix' | 'win32', Record<string, RegExp>> = {
  posix: {
    ls: ANY,
    pwd: NO_ARGS,
    whoami: NO_ARGS,
    id: NO_ARGS,
    hostname: NO_ARGS,
    date: NO_ARGS,
    uptime: NO_ARGS,
    uname: ANY,
    free: /^(-[a-z]+)?$/,
    df: ANY,
    du: ANY,
    // Not "ps e", which prints other programs' environment variables.
    ps: /^(aux|-ef|-e|-A)?$/,
    cat: ANY,
    head: ANY,
    tail: /^(?!.*(^| )(-[a-z0-9]*f|--follow|--retry)).*$/i,
    wc: /^(?!.*--files0-from).*$/,
    stat: ANY,
    which: ANY,
  },
  win32: {
    dir: ANY,
    type: ANY,
    tree: ANY,
    where: ANY,
    whoami: ANY,
    ver: NO_ARGS,
    hostname: NO_ARGS,
    systeminfo: NO_ARGS,
    tasklist: NO_ARGS,
    ipconfig: /^(\/all)?$/i,
  },
};

/**
 * Splits a command into words when it is a plain read-only command, or returns
 * null when it must be approved. Only a small set of characters is accepted:
 * no pipes, redirects, separators, substitutions, globs, quotes or newlines.
 */
export function readOnlyCommand(command: string, platform: 'posix' | 'win32'): string[] | null {
  const text = command.trim();
  const allowed = platform === 'win32' ? /^[A-Za-z0-9 _.:/\\-]+$/ : /^[A-Za-z0-9 _.:/~+=@-]+$/;
  if (!allowed.test(text)) return null;
  const words = text.split(/ +/);
  const name = platform === 'win32' ? words[0]!.toLowerCase() : words[0]!;
  const rules = READ_ONLY[platform];
  const args = Object.hasOwn(rules, name) ? rules[name] : undefined;
  if (!args || !args.test(words.slice(1).join(' '))) return null;
  for (const word of words.slice(1)) {
    const value = word.includes('=') ? word.slice(word.indexOf('=') + 1) : word;
    if (isNetworkPath(value) || isSensitivePath(value)) return null;
  }
  return [name, ...words.slice(1)];
}

/** An application name, not a path, a URL or an option. */
export const isAppName = (name: string): boolean =>
  /^[\p{L}\p{N}][\p{L}\p{N} .+&'()_-]*$/u.test(name) && !name.includes('..');

/** Picks the installed app that best matches a spoken or typed name. */
export function matchApp<T extends { name: string }>(apps: readonly T[], wanted: string): T | null {
  const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const w = norm(wanted);
  if (!w) return null;
  const usable = apps.filter((a) => !/uninstall|deinstall|kaldır/i.test(a.name));
  const exact = usable.find((a) => norm(a.name) === w);
  if (exact) return exact;
  const near = usable
    .filter((a) => w.length >= 3 && norm(a.name).includes(w))
    .sort((a, b) => {
      const pa = norm(a.name).startsWith(w) ? 0 : 1;
      const pb = norm(b.name).startsWith(w) ? 0 : 1;
      return pa - pb || a.name.length - b.name.length;
    });
  return near[0] ?? null;
}
