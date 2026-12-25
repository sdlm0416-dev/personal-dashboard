import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

export const territoryPath = '/guild-territory.html';

// Only the supplied offline build and our bridge run in this opaque-origin frame.
// Never interpolate a route, dialogue, or user-supplied string into the document.
export async function territoryFrame() {
  const load = file => readFile(new URL('../public/territory/' + file, import.meta.url), 'utf8');
  const [html, bridge, css] = await Promise.all([load('prototype.html'), load('bridge.js'), load('bridge.css')]);
  const start = html.indexOf('<script>') + 8;
  const end = html.lastIndexOf('</script>');
  if (start < 8 || end <= start) throw Error('Missing territory engine');
  const engine = html.slice(start, end);
  const hash = code => "'sha256-" + createHash('sha256').update(code.replace(/\r\n?/g, '\n')).digest('base64') + "'";
  const policy = [
    "default-src 'none'", 'script-src ' + hash(engine) + ' ' + hash(bridge),
    "style-src 'unsafe-inline'", 'img-src data: blob:', 'connect-src data: blob:',
    'frame-ancestors \'self\'', "form-action 'none'", "base-uri 'none'", 'sandbox allow-scripts'
  ].join('; ');
  const shell = html.slice(0, start).replace('</style>', () => '\n' + css + '</style>');
  return { policy, body: shell + engine + '</script><script>' + bridge + html.slice(end) };
}
