import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useState } from 'react'
import { useQuery } from '@mofu-sync/react'
import { db } from './db.ts'
import { invite, removeMember } from './members.ts'
import { say } from './notices.ts'
import { members } from './schema.ts'
import { me } from './session.ts'
import { useWorkspace } from './workspace.ts'

// Who is in the workspace: rows like any others, which this device reads. Who is let in and who is taken out is the server's to
// write, and an owner's to ask for.
export function Members() {
  const { id } = useWorkspace()
  const { data } = useQuery(() => db.from(members).where({ workspace: id }), [id])
  const owner = data.some((member) => member.userId === me && member.role === 'owner')
  const [userId, setUserId] = useState('')

  return (
    <section aria-label="Members" className="flex flex-col gap-3">
      <ul className="flex flex-col gap-2">
        {data.map((member) => (
          <li key={member.userId} className="flex items-center gap-2 text-sm">
            <span className="flex-1">
              <code>{member.userId}</code> {member.userId === me && '(you)'} {member.role === 'owner' && '· owner'}
            </span>
            {owner && member.userId !== me && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void removeMember(id, member.userId).catch((error: Error) => say(error.message))}
              >
                Remove
              </Button>
            )}
          </li>
        ))}
      </ul>
      {owner && (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (!userId.trim()) return
            void invite(id, userId.trim()).then(
              () => setUserId(''),
              (error: Error) => say(error.message),
            )
          }}
        >
          <Input
            value={userId}
            onChange={(event) => setUserId(event.target.value)}
            placeholder="Invite someone by their id"
            aria-label="Invite someone by their id"
          />
        </form>
      )}
    </section>
  )
}
