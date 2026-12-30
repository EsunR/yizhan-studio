import fs from 'node:fs';
import path from 'node:path';
import { check } from './db.js';
import { uploadPart } from './upos.js';

const GAIA = 'https://api.bilibili.com/x/gaia-vgate/v1/';
const cooldown = new Map();

// biliup reports RATE_LIMITED but doesn't expose Bilibili's verification voucher.
// Only the studio backend may access the local login and the single-use voucher.
export class UploadVerification {
  constructor(accountFile, uid, request = fetch) {
    const login = JSON.parse(fs.readFileSync(accountFile, 'utf8'));
    const cookies = login.cookie_info.cookies;
    this.csrf = cookies.find((c) => c.name === 'bili_jct')?.value;
    check(this.csrf && String(login.token_info.mid) === uid, '登录账号已变更，请重新登录', 409);
    this.headers = {
      Cookie: cookies.map((c) => c.name + '=' + c.value).join('; '),
      Origin: 'https://member.bilibili.com',
      Referer: 'https://member.bilibili.com/platform/upload/video/frame',
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    };
    this.request = request;
    this.uid = uid;
  }
  async json(url, body) {
    try {
      const res = await this.request(url, {
        redirect: 'error',
        headers: this.headers,
        signal: AbortSignal.timeout(20000),
        ...(body && { method: 'POST', body: new URLSearchParams({ ...body, csrf: this.csrf }) }),
      });
      return await res.json();
    } catch {
      check(false, '无法连接 B 站验证服务，请稍后重试', 409);
    }
  }
  async authorize(file, verifiedToken) {
    const query = new URLSearchParams({
      r: 'upos',
      profile: 'ugcupos/bup',
      ssl: '1',
      name: path.basename(file),
      size: fs.statSync(file).size,
    });
    if (verifiedToken) query.set('gaia_vtoken', verifiedToken);
    return this.json('https://member.bilibili.com/preupload?' + query);
  }
  async start(file) {
    this.file = file;
    this.stat = fs.statSync(file);
    const response = await this.authorize(file);
    if (response.OK === 1 && response.auth && response.upos_uri) {
      this.bucket = response;
      return { type: 'cleared' };
    }
    const voucher = response.detail?.v_voucher;
    check(
      response.code === 601 && typeof voucher === 'string' && voucher.length > 0,
      'B 站未提供可用的验证入口，未提交稿件。请稍后重试',
      409,
    );
    const result = await this.json(GAIA + 'register', { v_voucher: voucher });
    check(result.code === 0 && result.data?.token, 'B 站没有签发验证请求，请稍后刷新', 409);
    const { type, token, mid, sms } = result.data;
    check(!mid || String(mid) === this.uid, '验证账号与投稿账号不符', 409);
    check(type === 'sms' && sms, 'B 站要求其他类型的验证。译站已暂停投稿，未发送短信。', 409);
    this.token = token;
    this.tail = String(sms.tel || '').match(/\d{4}$/)?.[0] || '';
    return this.view();
  }
  view() {
    if (this.bucket) return { type: 'cleared' };
    return {
      type: 'sms',
      tail: this.tail,
      sent: !!this.sent,
      retryAfter: Math.max(0, Math.ceil(((cooldown.get(this.uid) || 0) - Date.now()) / 1000)),
    };
  }
  async send() {
    check(this.token && !this.passed, '验证请求已失效，请刷新', 409);
    check(!this.view().retryAfter, '请等待倒计时结束再获取短信', 429);
    cooldown.set(this.uid, Date.now() + 60000);
    const result = await this.json(GAIA + 'sendMsg', { token: this.token });
    check(result.code === 0, 'B 站未确认发送，请稍后刷新验证请求', 409);
    this.sent = true;
    return this.view();
  }
  async confirm(code) {
    if (this.bucket) return;
    check(this.token && this.sent && !this.passed, '请先获取验证码', 409);
    check(typeof code === 'string' && /^\d{6}$/.test(code), '请输入 6 位短信验证码');
    const result = await this.json(GAIA + 'validate', { token: this.token, code });
    check(
      result.code === 0 && result.data?.is_valid === 1,
      'B 站未通过验证，请检查验证码或刷新后重试',
      409,
    );
    this.passed = true;
    this.verifiedToken = result.data.grisk_id || this.token;
    this.token = null;
  }
  async upload(file, uid) {
    check(
      (this.passed || this.bucket) && file === this.file && uid === this.uid,
      '验证信息不匹配',
      409,
    );
    const st = fs.statSync(file);
    check(
      ['size', 'mtimeMs', 'ino'].every((k) => st[k] === this.stat[k]),
      '成片已更换',
      409,
    );
    const bucket = this.bucket || (await this.authorize(file, this.verifiedToken));
    if (bucket.code === 601) throw Object.assign(new Error('B 站仍要求验证'), { limited: true });
    check(bucket.OK === 1, 'B 站未允许上传', 409);
    return uploadPart(file, bucket, this.request);
  }
}
