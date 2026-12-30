export const titlePrefix = '【中配】';
export const titleLimit = 80 - titlePrefix.length;

export function titleBody(value = '') {
  return value
    .trim()
    .replace(/^(?:【中配】\s*)+/u, '')
    .replace(/[\r\n]+/g, ' ');
}

// Keep the full translation on the task. Only shorten the Bilibili copy.
export function postTitle(value) {
  const body = [...titleBody(value)].slice(0, titleLimit).join('').trimEnd();
  return body ? titlePrefix + body : '';
}
