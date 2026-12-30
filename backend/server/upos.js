import fs from 'node:fs/promises';
import path from 'node:path';
import { check } from './db.js';

// Use the upload slot Bilibili grants after manual verification. Only the
// slot's scoped authorization goes to the media host, never the login cookie.
export async function uploadPart(file, bucket, request = fetch) {
  const { auth, endpoint, upos_uri, chunk_size: chunkSize, biz_id } = bucket;
  const host = new URL(endpoint.replace(/^\/\//, 'https://'));
  check(
    host.protocol === 'https:' &&
      /\.(bilivideo\.cn|bilivideo\.com|bilibili\.com)$/.test(host.hostname) &&
      !host.port &&
      !host.username &&
      !host.password &&
      auth,
    'B 站上传地址无效',
  );
  check(
    /^upos:\/\/[A-Za-z0-9_./-]+$/.test(upos_uri) &&
      Number.isSafeInteger(chunkSize) &&
      chunkSize > 0 &&
      chunkSize <= 64 * 1024 * 1024 &&
      biz_id,
    '无效的分片信息',
  );
  const url = host.origin + '/' + upos_uri.slice('upos://'.length);
  const send = async (method, query, body) => {
    const r = await request(url + '?' + query, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(120000),
      body,
      headers: {
        'X-Upos-Auth': auth,
        'Content-Type': method === 'POST' ? 'application/json' : 'application/octet-stream',
      },
    });
    check(r.ok, '分片上传失败', 409);
    return method === 'POST' ? r.json() : r.arrayBuffer();
  };
  const { upload_id: uploadId } = await send('POST', 'uploads&output=json');
  check(uploadId, '未取得 B 站上传会话', 409);
  const fd = await fs.open(file, 'r');
  const parts = [];
  try {
    const total = (await fd.stat()).size;
    const chunks = Math.ceil(total / chunkSize);
    for (let chunk = 0; chunk < chunks; chunk++) {
      const start = chunk * chunkSize,
        end = Math.min(total, start + chunkSize),
        size = end - start,
        partNumber = chunk + 1;
      const buffer = Buffer.alloc(size);
      check((await fd.read(buffer, 0, size, start)).bytesRead === size, '读取成片失败');
      await send(
        'PUT',
        new URLSearchParams({ uploadId, chunks, total, chunk, size, partNumber, start, end }),
        buffer,
      );
      parts.push({ partNumber, eTag: 'etag' });
    }
  } finally {
    await fd.close();
  }
  const result = await send(
    'POST',
    new URLSearchParams({
      name: path.basename(file),
      uploadId,
      biz_id,
      output: 'json',
      profile: 'ugcupos/bup',
    }),
    JSON.stringify({ parts }),
  );
  check(result.OK === 1 && parts.length, 'B 站未确认上传结果', 409);
  return path.parse(upos_uri).name;
}
