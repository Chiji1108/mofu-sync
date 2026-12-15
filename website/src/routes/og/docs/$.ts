import { createFileRoute } from '@tanstack/react-router';
import { pageImage } from '@/lib/og';
import { source } from '@/lib/source';

// /og/docs/<the page's slugs>/image.png
export const Route = createFileRoute('/og/docs/$')({
  server: {
    handlers: {
      GET: ({ params }) => {
        const segments = (params._splat?.split('/') ?? []).filter((s) => s.length > 0);
        if (segments.pop() !== 'image.png') return new Response(null, { status: 404 });
        const page = source.getPage(segments);
        if (!page) return new Response(null, { status: 404 });

        return pageImage({
          title: page.data.title,
          description: page.data.description,
          label: segments[0] === 'spec' ? 'Specification' : 'Docs',
        });
      },
    },
  },
});
