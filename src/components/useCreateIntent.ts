'use client'
import { useEffect,useRef } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { toast } from 'sonner'

// A link can only open a local draft. Never submit a financial command from a URL.
export function useCreateIntent(ready:boolean, open:()=>void | Promise<void>) {
  const params = useSearchParams()
  const router = useRouter()
  const consumed = useRef(false)
  const create = params?.toString() === 'action=new'
  useEffect(()=>{
    if (!create) { consumed.current = false; return }
    if (!ready || consumed.current) return
    consumed.current = true
    router.replace(window.location.pathname,{scroll:false})
    Promise.resolve(open()).catch(()=>toast.error('Could not open the form. Try again.'))
  },[ready,create,router,open])
}
