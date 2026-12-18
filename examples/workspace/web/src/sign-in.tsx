import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { authClient } from './auth.ts'
import './styles.css'

// Where a person signs in, or makes an account. A page of its own: the app opens a database as it loads, and with nobody
// signed in there is none to open (session.ts).

function SignIn() {
  const [isNew, setIsNew] = useState(false)
  const [refused, setRefused] = useState<string>()

  return (
    <main className="mx-auto flex max-w-sm flex-col gap-6 p-6">
      <Card>
        <CardHeader>
          <CardTitle>{isNew ? 'Make an account' : 'Sign in'}</CardTitle>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-3"
            onSubmit={async (event) => {
              event.preventDefault()
              const said = Object.fromEntries(new FormData(event.currentTarget)) as { name: string; email: string; password: string }
              const { error } = isNew ? await authClient.signUp.email(said) : await authClient.signIn.email(said)
              if (error) return setRefused(error.message ?? 'There is no connection')
              location.assign('/')
            }}
          >
            {isNew && <Input name="name" placeholder="Name" aria-label="Name" autoComplete="name" required />}
            <Input name="email" type="email" placeholder="Email" aria-label="Email" autoComplete="email" required />
            <Input name="password" type="password" placeholder="Password" aria-label="Password" autoComplete={isNew ? 'new-password' : 'current-password'} minLength={8} required />
            {refused && <p role="alert" className="text-sm text-destructive">{refused}</p>}
            <Button type="submit">{isNew ? 'Make an account' : 'Sign in'}</Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => (setIsNew(!isNew), setRefused(undefined))}>
              {isNew ? 'I have an account' : 'I have no account yet'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SignIn />
  </StrictMode>,
)
