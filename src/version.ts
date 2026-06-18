/** Synced from package.json at build time — bump version with `npm version`. */
export const APP_VERSION = __APP_VERSION__;
export const APP_VERSION_LABEL = `v${APP_VERSION}`;

export function siteFooterHtml(extra = ''): string {
  const extraHtml = extra ? `<span class="site-footer-extra">${extra}</span>` : '';
  return `<footer class="site-footer"><span class="app-version">${APP_VERSION_LABEL}</span>${extraHtml}</footer>`;
}
