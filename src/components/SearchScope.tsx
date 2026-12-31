'use client'
import {createContext, useContext, useState, type ReactNode} from 'react'
import {usePathname} from 'next/navigation'

// Keep free text in the mounted workspace only. Structured filters stay shareable.
const Context = createContext<{terms:Record<string,string>;set:(path:string,q:string)=>void}>({terms:{},set:()=>{}})
export function SearchScope({children}:{children:ReactNode}) {
  const [terms, change] = useState<Record<string,string>>({})
  return <Context.Provider value={{terms,set:(path,q)=>change(prev=>({...prev,[path]:q.slice(0,100)}))}}>{children}</Context.Provider>
}
export function useSearchText(path?:string) {
  const current=usePathname()
  const key=path ?? current ?? ''
  const {terms,set}=useContext(Context)
  return [terms[key]??'',(q:string)=>set(key,q)] as const
}
