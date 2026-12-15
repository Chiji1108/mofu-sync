export const appName = 'Mofu Sync';
export const docsRoute = '/docs';
export const docsImageRoute = '/og/docs';

// Where the site is published. A page's picture is named by its whole
// address, because the sites that show a link do not resolve a path.
export const siteHost = 'mofusync.dev';
export const siteUrl = `https://${siteHost}`;

export const homeImagePath = '/og/home.png';

/** The picture of the docs page with these slugs, as a path of this site. */
export function pageImagePath(slugs: string[]) {
  return [docsImageRoute, ...slugs.map(encodeURIComponent), 'image.png'].join('/');
}

/** What a page says about its picture, for the sites that show a link to it. */
export function imageMeta(path: string, alt: string) {
  const url = `${siteUrl}${path}`;
  return [
    { property: 'og:image', content: url },
    { property: 'og:image:type', content: 'image/png' },
    { property: 'og:image:width', content: '1200' },
    { property: 'og:image:height', content: '630' },
    { property: 'og:image:alt', content: alt },
    { name: 'twitter:card', content: 'summary_large_image' },
    { name: 'twitter:image', content: url },
  ];
}

export const gitConfig = {
  user: 'Chiji1108',
  repo: 'mofu-sync',
  branch: 'main',
};
