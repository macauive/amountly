import { CreditCard, Clock, FileText, Receipt, DollarSign } from 'lucide-react'
import { AccountType, Capability } from '@/types/enums'
import { receiptUploadHref } from '@/lib/expense-navigation'

export function getQuickActions(account: AccountType, can: (cap:Capability)=>boolean = ()=>true) {
  const personal = account === AccountType.personal
  const actions = [
    {id:'add-expense', label:personal?'Add expense':'Upload a receipt', icon:Receipt,
      href:personal?'/expenses?action=new':receiptUploadHref, allowed:can(Capability.submitExpenses)},
    {id:'log-time', label:'Log time', icon:Clock, href:'/time-entries?action=new',
      allowed:account === AccountType.freelancer && can(Capability.trackTime)},
    {id:'create-invoice', label:'New invoice', icon:FileText, href:'/invoices?action=new',
      allowed:!personal && can(Capability.createInvoices)},
    {id:'add-bill', label:personal?'Add bill':'New vendor bill', icon:CreditCard, href:'/bills?action=new',
      allowed:personal?can(Capability.viewBills):account === AccountType.business && can(Capability.manageBills)},
    {id:'record-payment', label:personal?'Review unpaid bills':'Record payment', icon:DollarSign,
      href:personal?'/bills':'/invoices?action=payment', allowed:can(Capability.recordPayments)},
  ]
  return actions.filter(action=>action.allowed)
}
