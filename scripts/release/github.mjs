// The few GitHub REST calls the release scripts need. No packages, so the job that may write needs no `npm ci`.
import { setTimeout as delay } from 'node:timers/promises';

export class GitHubError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** GitHub's own words, without the JSON around them. */
function errorText(body) {
  try {
    const { message, errors } = JSON.parse(body);
    return `${message ?? ''} ${errors ? JSON.stringify(errors) : ''}`.trim().slice(0, 300);
  } catch {
    return body.trim().slice(0, 300);
  }
}

export class GitHub {
  constructor({ repo, token, api = 'https://api.github.com', wait = delay }) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) throw new Error(`GITHUB_REPOSITORY is not owner/name: ${repo}`);
    this.repo = repo;
    this.token = token;
    this.api = api;
    this.wait = wait;
  }

  static fromEnv(env = process.env) {
    return new GitHub({ repo: env.GITHUB_REPOSITORY, token: env.GITHUB_TOKEN, api: env.GITHUB_API_URL });
  }

  /** One request to `path` below the repository, or to a full URL. Throws GitHubError when the answer is not 2xx. */
  async once(method, path, { json, body, headers = {}, timeoutMs = 60_000 } = {}) {
    const url = path.startsWith('http') ? path : `${this.api}/repos/${this.repo}${path}`;
    try {
      const res = await fetch(url, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'neontag-release',
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
          ...(json ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        body: json ? JSON.stringify(json) : body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      if (res.ok) return text ? JSON.parse(text) : null;
      throw new GitHubError(`GitHub answered ${res.status} to ${method} ${path}: ${errorText(text)}`, res.status);
    } catch (e) {
      if (e instanceof GitHubError) throw e;
      throw new GitHubError(`${method} ${path} failed: ${e.cause?.message ?? e.message}`, 0);
    }
  }

  /** Like once(), tried again after a network or server error. Only for requests that may arrive twice. */
  async send(method, path, options) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.once(method, path, options);
      } catch (e) {
        const temporary = e.status === 0 || e.status === 429 || e.status >= 500;
        if (!temporary || attempt === 4) throw e;
        await this.wait(2000 * 2 ** attempt);
      }
    }
  }

  get(path, options) {
    return this.send('GET', path, options);
  }

  async all(path) {
    const out = [];
    for (let page = 1; ; page++) {
      const part = await this.get(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      out.push(...part);
      if (part.length < 100) return out;
    }
  }

  async tags() {
    return (await this.all('/tags')).map((t) => ({ name: t.name, commit: t.commit.sha }));
  }

  /** Newest first. Drafts are included only for a token that may write. */
  releases() {
    return this.all('/releases');
  }

  /** What `head` is compared with `base`: 'identical' | 'ahead' | 'behind' | 'diverged'; null when GitHub does not know a commit. */
  async compare(base, head) {
    try {
      return (await this.get(`/compare/${base}...${head}?per_page=1`)).status;
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }
}
