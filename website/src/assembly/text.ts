/** The only markup in step text: `code` and [links](/path/#hash). */

const escape = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export function renderText(text: string, base: string): string {
  const root = base.replace(/\/$/, '');
  return escape(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) =>
      `<a href="${url.startsWith('/') ? root + url : url}">${label}</a>`);
}
