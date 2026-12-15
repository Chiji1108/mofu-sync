import { createFileRoute } from '@tanstack/react-router';
import { homeImage } from '@/lib/og';

export const Route = createFileRoute('/og/home.png')({
  server: {
    handlers: {
      GET: () => homeImage(),
    },
  },
});
