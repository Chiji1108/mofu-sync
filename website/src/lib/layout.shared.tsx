import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import { Logo } from '@/components/logo';
import { appName, gitConfig } from './shared';

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <>
          <Logo className="size-6" />
          {appName}
        </>
      ),
    },
    githubUrl: `https://github.com/${gitConfig.user}/${gitConfig.repo}`,
  };
}

// The front page has no sidebar, so the two parts of the docs go in its bar.
export const homeLinks: BaseLayoutProps['links'] = [
  { text: 'Design', url: '/docs/design', active: 'nested-url' },
  { text: 'Protocol', url: '/docs/protocol', active: 'nested-url' },
];
