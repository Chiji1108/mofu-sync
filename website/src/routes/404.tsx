import { createFileRoute } from '@tanstack/react-router';
import { NotFound } from '@/components/not-found';

// Written out as 404.html, which is what Cloudflare serves for a path that
// is not there.
export const Route = createFileRoute('/404')({
  component: NotFound,
});
