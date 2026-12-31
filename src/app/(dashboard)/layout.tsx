'use client'

import { Suspense, useEffect, useState } from 'react'
import { SearchScope } from '@/components/SearchScope'
import { RecordSearch } from '@/components/RecordSearch'
import Link from 'next/link'
import { useRouter, usePathname } from 'next/navigation'
import { useAuth } from '@/contexts/AuthContext'
import { useAppState, type TabId } from '@/contexts/AppStateContext'
import { cn } from '@/components/ui/utils'
import {
  LayoutDashboard,
  Clock,
  FileText,
  Receipt,
  FolderKanban,
  Users,
  UserCog,
  Settings,
  Moon,
  Sun,
  LogOut,
  ChevronDown,
  Loader2,
  PanelLeft,
  Search,
  CreditCard,
  BookOpen,
  Calculator,
  Banknote,
  Package,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { Input } from '@/components/ui/input'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useTheme } from 'next-themes'
import { QuickActions } from '@/components/QuickActions'
import { AmountlyLogo } from '@/components/AmountlyLogo'
import { accountTypeLabels } from '@/types/enums'

const iconMap: Record<string, React.ComponentType<{ className?: string }>> = {
  LayoutDashboard,
  Clock,
  FileText,
  Receipt,
  FolderKanban,
  Users,
  UserCog,
  Settings,
  CreditCard,
  BookOpen,
  Calculator,
  Banknote,
  Package,
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const router = useRouter()
  const pathname = usePathname() ?? ''
  const { logout, error, refreshUser, user, isLoading, isAuthenticated, isProfileReady, recoveryPath, session } = useAuth()
  const { visibleTabs, organization } = useAppState()
  const { resolvedTheme: theme, setTheme } = useTheme()
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [mobile,setMobile] = useState(false)
  useEffect(()=>{
    const query=window.matchMedia('(max-width: 767px)')
    const sync=()=>setMobile(query.matches)
    sync()
    query.addEventListener('change',sync)
    return ()=>query.removeEventListener('change',sync)
  },[])
  const [mobileOpen, setMobileOpen] = useState(false)

  useEffect(() => {
    if (isLoading) {
      return
    }

    if (session) {
      if (recoveryPath) {
        router.replace(recoveryPath)
      }
      return
    }

    router.replace('/login')
  }, [isLoading, recoveryPath, router, session])

  if (session && error && !isLoading && !isProfileReady && !recoveryPath) {
    return <main className="mx-auto max-w-md space-y-4 p-8">
      <h1 className="text-xl font-semibold">Workspace unavailable</h1><p role="alert">{error}</p>
      <Button onClick={refreshUser}>Retry</Button> <Button variant="outline" onClick={logout}>Sign out</Button>
    </main>
  }

  if (isLoading || (session && !isProfileReady && !recoveryPath)) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (!isAuthenticated) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    )
  }

  const handleLogout = async () => {
    await logout()
  }

  const getActiveTab = (): TabId | null => {
    const tab = visibleTabs.find((t) => t.path === pathname || pathname.startsWith(`${t.path}/`))
    return tab?.id ?? null
  }

  const activeTab = getActiveTab()

  const getUserInitials = () => {
    if (!user?.name) return '?'
    return user.name
      .split(' ')
      .map((n) => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2)
  }

  const toggleTheme = () => {
    setTheme(theme === 'dark' ? 'light' : 'dark')
  }

  const sidebarContent = (
        <div className="w-64 flex flex-col h-full">
          <div className="flex items-center gap-2 px-4 py-4 border-b">
            <AmountlyLogo className="h-8 w-8" />
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-semibold">Amountly</span>
              <span className="truncate text-xs text-muted-foreground">
                {organization?.name || (user?.account_type ? accountTypeLabels[user.account_type] : 'Personal')}
              </span>
            </div>
          </div>
          <nav aria-label="Main navigation" className="flex-1 overflow-auto p-2">
            {[
              { label: '', ids: ['home'] },
              { label: 'Money in', ids: ['invoices'] },
              { label: 'Money out', ids: ['review', 'bills', 'expenses'] },
              { label: 'Directory', ids: ['contacts','clients'] },
              { label: 'Work', ids: ['projects', 'time'] },
              { label: 'Reports & taxes', ids: ['financial-review','reports','tax','accounting'] },
              { label: 'Workspace', ids: ['team', 'payroll', 'inventory', 'settings'] },
            ].map(group => {
              const tabs = group.ids.flatMap(id => visibleTabs.filter(tab => tab.id === id))
              if (!tabs.length) return null
              return <div key={group.label} className="mb-3">
                {group.label && <div className="text-xs font-medium text-muted-foreground px-2 py-2">{group.label}</div>}
                <ul className="space-y-1">{tabs.map(tab => {
                  const Icon = iconMap[tab.icon] || LayoutDashboard
                  return <li key={tab.id}><Link href={tab.path} prefetch={false}
                    onClick={() => setMobileOpen(false)}
                    aria-current={activeTab === tab.id ? 'page' : undefined}
                    className={cn('flex items-center gap-3 w-full rounded-md px-2 py-2 text-sm transition-colors hover:bg-accent hover:text-accent-foreground', activeTab === tab.id && 'bg-primary/10 text-primary font-semibold')}>
                    <Icon className="h-4 w-4" /><span>{tab.id === 'home' ? 'Overview' : tab.label}</span>
                  </Link></li>
                })}</ul>
              </div>
            })}
          </nav>
          <div className="p-4 border-t">
            <Button
              variant="outline"
              size="sm"
              onClick={toggleTheme}
              className="w-full gap-2"
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
              {theme === 'dark' ? 'Light Mode' : 'Dark Mode'}
            </Button>
          </div>
        </div>
  )

  return (
    <SearchScope key={`${user?.id}:${user?.organization_id}`}>
    <div className="flex h-dvh w-full">
      {/* Sidebar */}
      <aside
        className={cn(
          'hidden md:flex shrink-0 border-r bg-sidebar flex-col overflow-hidden transition-all duration-300 ease-in-out',
          sidebarOpen ? 'w-64' : 'w-0 border-r-0'
        )}
      >
        {sidebarOpen && sidebarContent}
      </aside>

      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="left" className="w-64 p-0">
          <SheetHeader className="sr-only"><SheetTitle>Navigation</SheetTitle><SheetDescription>Choose an area of your workspace.</SheetDescription></SheetHeader>
          {sidebarContent}
        </SheetContent>
      </Sheet>
      {/* Main content */}
      <div className="min-w-0 flex-1 flex flex-col overflow-hidden">
        <header className="h-14 border-b bg-background/95 backdrop-blur-sm supports-backdrop-filter:bg-background/60 shrink-0">
          <div className="flex h-full items-center gap-1 px-2 sm:gap-3 sm:px-4">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => { if (window.matchMedia('(max-width: 767px)').matches) setMobileOpen(true); else setSidebarOpen(!sidebarOpen) }}
              className="h-9 w-9" aria-expanded={mobile ? mobileOpen : sidebarOpen}
            >
              <PanelLeft className="h-4 w-4" />
              <span className="sr-only">Toggle Sidebar</span>
            </Button>
            <Suspense fallback={null}><RecordSearch /></Suspense>
            <QuickActions />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" aria-label="Account menu" className="flex items-center gap-2 px-1 sm:px-3">
                  <Avatar className="h-8 w-8">
                    <AvatarImage src={user?.avatar_url} />
                    <AvatarFallback>{getUserInitials()}</AvatarFallback>
                  </Avatar>
                  <span className="hidden sm:inline-block">{user?.name}</span>
                  <ChevronDown className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel>
                  <div className="flex flex-col">
                    <span>{user?.name}</span>
                    <span className="text-xs font-normal text-muted-foreground">
                      {user?.email}
                    </span>
                  </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => router.push('/settings')}>
                  <Settings className="mr-2 h-4 w-4" />
                  Settings
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handleLogout} className="text-destructive">
                  <LogOut className="mr-2 h-4 w-4" />
                  Logout
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
        <main className="flex-1 overflow-auto">{children}</main>
      </div>
    </div>
    </SearchScope>
  )
}
