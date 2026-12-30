import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import pty from 'node-pty';

const exec = promisify(execFile);
// Use the bundled Node executable directly, including on Windows without npm's .cmd shim.
const cli = path.resolve(import.meta.dirname, '../node_modules/@biliup/cli/bin/biliup.js');

export function publishArgs(video, post, source) {
  if (!['private', 'public'].includes(post.visibility)) throw new Error('投稿可见范围缺失');
  if (!Number.isInteger(post.tid) || post.tid <= 0 || !post.tags?.trim())
    throw new Error('投稿分区或标签缺失');
  return [
    '--json',
    '--no-interactive',
    '--dry-run',
    'video',
    'publish',
    '--submit=web',
    '--is-only-self=' + (post.visibility === 'private' ? '1' : '0'),
    '--copyright=2',
    '--source=' + source,
    '--tid=' + post.tid,
    '--title=' + post.title,
    '--desc=' +
      [post.description, '原视频：' + source, '本视频使用 AI 生成普通话配音和中文字幕。']
        .filter(Boolean)
        .join('\n'),
    '--tag=' + post.tags,
    '--videos-json=' + JSON.stringify([{ filename: video, title: post.title, desc: '' }]),
  ];
}

export function receipt(data) {
  if (!data?.success || data.data?.dry_run) throw new Error('投稿未确认');
  const result = data.data?.data ?? data.data;
  const bv = result?.bvid ?? result?.BVID;
  const av = String(result?.aid ?? '');
  if (/^BV[0-9A-Za-z]{10}$/.test(bv)) return bv;
  if (/^[1-9]\d*$/.test(av)) return 'av' + av;
  // Some versions wrap the server response in a result object or a URL.
  const id = JSON.stringify(result?.response ?? {}).match(
    /(?:bvid["':\s]+|video\/)(BV[a-zA-Z0-9]{10})\b/i,
  );
  if (id) return id[1];
  // biliup 1.5.1 dispatch_legacy_upload confirms the submission without an ID.
  if (result?.uploaded === true && !result.dry_run) return null;
  throw new Error('未收到明确的投稿结果');
}

export class Bili {
  constructor(folder) {
    this.cwd = folder;
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    this.file = path.join(folder, 'account.json');
    this.env = { ...process.env, HOME: folder, XDG_CONFIG_HOME: folder, XDG_DATA_HOME: folder };
    delete this.env.OPENAI_API_KEY;
    this.state = { status: fs.existsSync(this.file) ? 'checking' : 'offline' };
    this.session = null;
  }
  async call(file, args, timeout = 30000) {
    const { stdout } = await exec(process.execPath, [cli, '-u', file, ...args], {
      windowsHide: true,
      cwd: this.cwd,
      env: this.env,
      timeout,
      maxBuffer: 4 * 1024 * 1024,
    });
    try {
      return JSON.parse(stdout.trim());
    } catch {
      const envelope = stdout
        .split(/\r?\n/)
        .reverse()
        .find((line) => line.startsWith('{"success":'));
      if (!envelope) throw new Error('无法识别 biliup 响应');
      return JSON.parse(envelope);
    }
  }
  async identify(file) {
    const info = await this.call(file, ['--json', '--no-interactive', 'auth', 'status']);
    const a = info.data;
    if (!info.success || !a?.logged_in || !a.online_verified || !a.uid)
      throw new Error('登录已失效');
    return { status: 'online', uid: String(a.uid), name: a.nickname || 'UID ' + a.uid };
  }
  async refresh() {
    if (!fs.existsSync(this.file)) return (this.state = { status: 'offline' });
    const generation = this.version;
    try {
      const account = await this.identify(this.file);
      if (generation === this.version) this.state = account;
    } catch {
      if (generation === this.version) this.state = { status: 'expired' };
    }
    return this.state;
  }
  version = 0;
  cancel() {
    const old = this.session;
    this.session = null;
    if (old) {
      old.child.kill();
      clearTimeout(old.timer);
    }
  }
  logout() {
    this.cancel();
    this.version++;
    fs.rmSync(this.file, { force: true });
    this.state = { status: 'offline' };
  }
  login() {
    this.cancel();
    this.version++;
    // macOS npm prebuilds sometimes lose the executable bit on this helper.
    const helper = path.resolve(
      import.meta.dirname,
      '../node_modules/node-pty/prebuilds/darwin-' + process.arch + '/spawn-helper',
    );
    if (process.platform === 'darwin' && fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
    const dir = fs.mkdtempSync(path.join(this.cwd, 'qr-'));
    const file = path.join(dir, 'login.json');
    const child = pty.spawn(
      process.execPath,
      [cli, '-u', file, 'auth', 'login', '--method', 'qrcode', '--timeout', '150s'],
      { cols: 300, rows: 90, cwd: dir, env: this.env },
    );
    const session = (this.session = { dir, child, status: 'loading' });
    child.onData(() => {}); // Never forward CLI output or credential data to the browser.
    session.timer = setTimeout(() => {
      if (this.session === session) this.cancel();
    }, 155000);
    child.onExit(async ({ exitCode }) => {
      clearTimeout(session.timer);
      try {
        if (this.session !== session || exitCode !== 0 || !fs.existsSync(file)) return;
        session.status = 'checking';
        const profile = await this.identify(file);
        if (this.session !== session) return;
        fs.chmodSync(file, 0o600);
        fs.renameSync(file, this.file);
        this.version++;
        this.state = profile;
      } catch {
        /* No credential is accepted until online verification succeeds. */
      } finally {
        if (this.session === session) this.session = null;
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }
  qr() {
    const s = this.session;
    if (!s) return { status: this.state.status === 'online' ? 'done' : 'expired' };
    if (s.status === 'checking') return { status: s.status };
    try {
      const png = fs.readFileSync(path.join(s.dir, 'qrcode.png'));
      if (png.length > 100 && png.includes(Buffer.from('IEND')))
        return { status: 'scan', image: 'data:image/png;base64,' + png.toString('base64') };
    } catch {}
    return { status: 'loading' };
  }
  async readVisibility(id, post, request = fetch) {
    if (!/^BV[0-9A-Za-z]{10}$|^av[1-9]\d*$/.test(id)) return 'unverified';
    const { token_info: login } = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    if (String(login?.mid) !== post.uid || !login.access_token) return 'unverified';
    const key = id.startsWith('BV') ? 'bvid' : 'aid';
    const value = key === 'aid' ? id.slice(2) : id;
    const query = new URLSearchParams({ access_key: login.access_token, [key]: value });
    const result = await (
      await request('https://member.bilibili.com/x/client/archive/view?' + query, {
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
      })
    ).json();
    const archive = result.data?.archive;
    if (
      result.code !== 0 ||
      String(archive?.[key]) !== value ||
      archive.title !== post.config.title
    )
      return 'unverified';
    if ([true, 1, '1'].includes(archive.is_only_self)) return 'private';
    if ([false, 0, '0'].includes(archive.is_only_self)) return 'mismatch';
    return 'unverified';
  }
  uploadManifest(file, uid) {
    const st = fs.statSync(file);
    // Keep the uploaded part for retries if submission fails, scoped to this account and file.
    const key = createHash('sha256')
      .update(JSON.stringify([uid, file, st.size, st.mtimeMs, st.ino]))
      .digest('hex');
    return path.join(this.cwd, key + '.json');
  }
  async uploadFile(file, uid, verification) {
    const manifest = this.uploadManifest(file, uid);
    const cached = fs.statSync(manifest, { throwIfNoEntry: false });
    if (verification) {
      const filename = await verification.upload(file, uid);
      fs.writeFileSync(manifest, JSON.stringify({ account_mid: uid, videos: [{ filename }] }), {
        mode: 0o600,
      });
    } else if (!cached || Date.now() - cached.mtimeMs > 12 * 3600000) {
      const result = await this.call(
        this.file,
        ['--json', '--no-interactive', '--yes', 'video', 'upload-file', '--output', manifest, file],
        6 * 3600000,
      );
      if (!result?.success) throw new Error('上传失败');
    }
    const { videos, account_mid } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    if (String(account_mid) !== uid || videos?.length !== 1 || !videos[0].filename)
      throw new Error('未取得当前账号的上传结果');
    return videos[0].filename;
  }
  async submit(file, post, source, verification) {
    let args;
    let stage = '视频上传';
    try {
      const uid = this.state.uid;
      if (!uid || !['private', 'public'].includes(post.visibility))
        throw new Error('投稿信息不完整');
      if (verification && post.visibility !== 'private') throw new Error('验证后仅允许私密投稿');
      const video = await this.uploadFile(file, uid, verification);
      stage = '投稿预检';
      args = publishArgs(video, post, source);
      const result = await this.call(this.file, args);
      const preview = result?.data?.preview;
      const studio = preview?.studio;
      if (
        !result?.success ||
        !result.data?.dry_run ||
        !preview?.precheck?.valid ||
        preview.submit !== 'Web' ||
        studio?.is_only_self !== (post.visibility === 'private' ? 1 : 0) ||
        studio.copyright !== 2 ||
        studio.source !== source ||
        studio.title !== post.title ||
        studio.videos?.length !== 1 ||
        studio.videos[0].filename !== video ||
        (await this.identify(this.file)).uid !== uid
      )
        throw new Error('投稿参数或账号不符');
    } catch (error) {
      // Only return known error descriptions. CLI output can include authentication data.
      const limited =
        error.limited || /RATE_LIMITED|code.{1,6}601\b|上传视频过快/.test(error.stdout ?? '');
      const message = limited
        ? 'B 站限制了上传频率（601），未提交稿件。'
        : stage + '失败，未提交稿件。';
      throw Object.assign(new Error(message, { cause: error }), {
        beforeSubmit: true,
        needsVerification: limited && post.visibility === 'private',
      });
    }
    return receipt(
      await this.call(
        this.file,
        args.map((a) => (a === '--dry-run' ? '--yes' : a)),
        120000,
      ),
    );
  }
}
