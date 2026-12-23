// GitHub's release API for the tests, as far as it matters.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

const sha256 = (b) => createHash('sha256').update(b).digest('hex');

/** A draft has no tag; publishing it creates the tag. */
export class FakeGitHub {
  releases = [];
  tags = [];
  calls = [];
  /** (method, path) => status to fail with, or 'late' to do the work and lose the answer. */
  fault = () => undefined;
  /** What /compare answers: a status, or (base, head) => status. */
  order = 'ahead';
  deployments = [];
  /** Contents of uploaded files. */
  files = new Map();

  async start() {
    this.server = createServer((req, res) => this.handle(req, res));
    await new Promise((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${this.server.address().port}`;
  }

  async stop() {
    this.server.closeAllConnections();
    await new Promise((r) => this.server.close(r));
  }

  /** A release that is already public. */
  addRelease(tag, sha, metadata) {
    const id = this.releases.length + 1;
    const url = `${this.url}/files/${id}`;
    this.files.set(`/files/${id}`, JSON.stringify(metadata));
    this.tags.push({ name: tag, sha });
    this.releases.push({ id, tag_name: tag, draft: false, html_url: 'page', assets: [{ name: 'neontag-release.json', url }] });
  }

  async handle(req, res) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, this.url);
    const path = url.pathname.replace('/repos/o/r', '');
    this.calls.push(`${req.method} ${path}`);
    const fault = this.fault(req.method, path);
    if (typeof fault === 'number') return res.writeHead(fault).end('{}');
    const [status, json] = this.answer(req.method, path, url, body, req);
    if (fault === 'late') return res.destroy();
    res.writeHead(status).end(json === undefined ? '' : JSON.stringify(json));
  }

  answer(method, path, url, body, req) {
    const id = Number(/^\/(?:upload|releases)\/(\d+)/.exec(path)?.[1]);
    const release = this.releases.find((r) => r.id === id);
    if (path === '/tags') return [200, this.tags.map((t) => ({ name: t.name, commit: { sha: t.sha } }))];
    if (path.startsWith('/compare/')) {
      const [base, head] = path.slice('/compare/'.length).split('...');
      return [200, { status: typeof this.order === 'function' ? this.order(base, head) : this.order }];
    }
    if (path === '/deployments') return [200, this.deployments];
    if (path.startsWith('/files/')) return [200, JSON.parse(this.files.get(path))];
    if (path.endsWith('/pulls')) return [200, []];
    if (path.startsWith('/git/ref/tags/')) {
      const tag = this.tags.find((t) => path.endsWith(`/${t.name}`));
      return tag ? [200, { object: { sha: tag.sha } }] : [404, {}];
    }
    if (path === '/releases' && method === 'GET') return [200, this.releases];
    if (path === '/releases' && method === 'POST') {
      const made = { ...JSON.parse(body), id: this.releases.length + 100, assets: [], html_url: 'page' };
      made.upload_url = `${this.url}/upload/${made.id}{?name,label}`;
      this.releases.push(made);
      return [201, made];
    }
    if (!release) return [404, {}];
    if (path.startsWith('/upload/')) {
      const asset = { name: url.searchParams.get('name'), state: 'uploaded', size: body.length, digest: `sha256:${sha256(body)}`, type: req.headers['content-type'] };
      release.assets.push(asset);
      return [201, asset];
    }
    if (method === 'DELETE') {
      this.releases = this.releases.filter((r) => r !== release);
      return [204];
    }
    if (method === 'PATCH') {
      Object.assign(release, JSON.parse(body));
      if (!release.draft && !this.tags.some((t) => t.name === release.tag_name)) this.tags.push({ name: release.tag_name, sha: release.target_commitish });
    }
    return [200, release];
  }
}
