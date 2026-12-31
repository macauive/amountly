'use client'

import Link from 'next/link'
import { Plus } from 'lucide-react'
import { useAppState } from '@/contexts/AppStateContext'
import { getQuickActions } from '@/lib/quick-actions'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

export function QuickActions() {
  const { currentUser,hasCapability } = useAppState()
  if (!currentUser) return null
  const actions = getQuickActions(currentUser.account_type,hasCapability)
  if (!actions.length) return null
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button size="sm" aria-label="Quick actions"><Plus/><span className="hidden sm:inline">New</span></Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      {actions.map(({id,label,href,icon:Icon})=><DropdownMenuItem key={id} asChild>
        <Link href={href}><Icon/>{label}</Link>
      </DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>
}
