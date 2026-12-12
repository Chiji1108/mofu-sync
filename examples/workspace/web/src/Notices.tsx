import { Button } from '@/components/ui/button'
import { useNotices } from './notices.ts'

export function Notices() {
  const notices = useNotices((s) => s.notices)
  const dismiss = useNotices((s) => s.dismiss)

  return (
    <ul className="fixed right-4 bottom-4 flex w-80 flex-col gap-2">
      {notices.map((notice) => (
        <li key={notice.id} role="status" className="flex items-center gap-2 rounded-lg border bg-card p-3 text-sm shadow">
          <span className="flex-1">{notice.text}</span>
          <Button variant="ghost" size="sm" onClick={() => dismiss(notice.id)}>
            Dismiss
          </Button>
        </li>
      ))}
    </ul>
  )
}
