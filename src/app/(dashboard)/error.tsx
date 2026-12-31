'use client'
import { Button } from '@/components/ui/button'

export default function WorkspaceError({retry}:{error:unknown;retry:()=>void}) {
  return <section className="mx-auto max-w-lg space-y-4 p-6">
    <h1 className="text-xl font-semibold">This view is unavailable</h1>
    <p role="alert">If you just saved a change, check your records before submitting it again.</p>
    <Button onClick={retry}>Reload view</Button>
  </section>
}
