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
  { text: 'Docs', url: '/docs', active: 'nested-url' },
  { text: 'Specification', url: '/docs/spec', active: 'nested-url' },
];
