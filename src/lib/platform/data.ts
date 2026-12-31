// Only the PostgREST operations used by Amountly. The caller supplies the
// transport: same-origin cookie API in the browser, loopback JWT on the server.
type Transport = (path: string, init: RequestInit) => Promise<Response>
type Result<T> = {
  data: T | null
  error: { code: string; message: string } | null
  status: number
  count: number | null
}
// Table projections vary by query. Services validate and map the returned fields.
type Row = Record<string, any>
type Options = { method?: 'POST' | 'PATCH' | 'DELETE' | 'HEAD'; body?: object; signal?: AbortSignal; count?: boolean; single?: 'one' | 'optional' }
const failure = (status: number, code = 'REQUEST_FAILED'): Result<never> => ({
  data: null, count: null, status, error: { code, message: 'Could not complete this request.' },
})
function identifier(name: string) {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error('Invalid database identifier')
  return name
}

async function request<T>(send: Transport, path: string, params: URLSearchParams, options: Options): Promise<Result<T>> {
  const { method = 'GET', body, count, single } = options
  // Ask PostgREST to enforce exactly one row inside the transaction, so an
  // unexpected multi-row mutation is rolled back before we see its response.
  const headers = new Headers({ Accept: single === 'one' ? 'application/vnd.pgrst.object+json' : 'application/json' })
  if (body !== undefined) headers.set('Content-Type', 'application/json')
  if (count) headers.set('Prefer', 'count=exact')
  if (params.has('select') && method !== 'GET' && method !== 'HEAD') headers.set('Prefer', 'return=representation')
  try {
    const response = await send(path + (params.size ? '?' + params : ''), {
      method, headers, signal: options.signal, body: JSON.stringify(body), redirect: 'error', cache: 'no-store',
    })
    const status = response.status
    if (!response.ok) {
      const code = (await response.json().catch(() => null))?.code
      return failure(status, typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code) ? code : undefined)
    }
    const total = count ? response.headers.get('content-range')?.match(/\/(\d+)$/)?.[1] : null
    if (count && !total) return failure(502)
    const text = method === 'HEAD' || status === 204 ? '' : await response.text()
    let data = text ? JSON.parse(text) : null
    if (single === 'one') {
      if (!data || typeof data !== 'object' || Array.isArray(data)) return failure(502)
    } else if (params.has('select') && method !== 'HEAD') {
      if (!Array.isArray(data) || data.some(row => !row || typeof row !== 'object' || Array.isArray(row))) return failure(502)
      if (single === 'optional') {
        if (data.length > 1) return failure(406, 'PGRST116')
        data = data[0] ?? null
      }
    }
    return { data, error: null, status, count: total ? Number(total) : null }
  } catch { return failure(0) }
}

// Immutable so successive pages and concurrent reads cannot share filters.
class Query implements PromiseLike<Result<Row[]>> {
  constructor(private send: Transport, private table: string, private params = new URLSearchParams(), private options: Options = {}) {}
  private next(options: Options = {}, edit?: (params: URLSearchParams) => void) {
    const params = new URLSearchParams(this.params)
    edit?.(params)
    return new Query(this.send, this.table, params, { ...this.options, ...options })
  }
  select(columns = '*', options?: { count: 'exact'; head: true }) {
    return this.next(options ? { method: 'HEAD', count: true } : {}, p => p.set('select', columns.replace(/\s/g, '')))
  }
  insert(body: object) { return this.next({ method: 'POST', body }) }
  update(body: object) { return this.next({ method: 'PATCH', body }) }
  delete() { return this.next({ method: 'DELETE' }) }
  private filter(column: string, value: string) {
    return this.next({}, p => p.append(identifier(column), value))
  }
  eq(column: string, value: string | number | boolean) { return this.filter(column, 'eq.' + value) }
  is(column: string, value: null) { return this.filter(column, 'is.' + value) }
  gte(column: string, value: string) { return this.filter(column, 'gte.' + value) }
  lte(column: string, value: string) { return this.filter(column, 'lte.' + value) }
  lt(column: string, value: string) { return this.filter(column, 'lt.' + value) }
  in(column: string, values: string[]) {
    if (!values.every(value => /^[a-f0-9-]{36}$/i.test(value))) throw new Error('Invalid record ID')
    return this.filter(column, 'in.(' + values.join(',') + ')')
  }
  order(column: string, { ascending = true } = {}) {
    return this.next({}, p => p.set('order', [p.get('order'), identifier(column) + (ascending ? '.asc' : '.desc')].filter(Boolean).join(',')))
  }
  range(start: number, end: number) {
    return this.next({}, p => { p.set('offset', String(start)); p.set('limit', String(end - start + 1)) })
  }
  single() { return request<Row>(this.send, this.table, this.params, { ...this.options, single: 'one' }) }
  maybeSingle() { return request<Row>(this.send, this.table, this.params, { ...this.options, single: 'optional' }) }
  then<A = Result<Row[]>, B = never>(ok?: ((result: Result<Row[]>) => A | PromiseLike<A>) | null, fail?: ((error: unknown) => B | PromiseLike<B>) | null) {
    return request<Row[]>(this.send, this.table, this.params, this.options).then(ok, fail)
  }
}

export function createDataClient(send: Transport) {
  return {
    from: (table: string) => new Query(send, identifier(table)),
    rpc: (command: string, body: object = {}, signal?: AbortSignal) =>
      request<unknown>(send, 'rpc/' + identifier(command), new URLSearchParams(), { method: 'POST', body, signal }),
  }
}
export type DataClient = ReturnType<typeof createDataClient>
