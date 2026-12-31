// Callers supply a stable order with an ID tie-breaker, below the API row cap.
export async function readPages<T>(query: {range: (from:number,to:number) => PromiseLike<{data:unknown;error:unknown}>}) {
  const rows: T[] = []
  for (let offset = 0; ; offset += 200) {
    const {data,error} = await query.range(offset, offset+199)
    if (error || !Array.isArray(data)) throw new Error('Could not load the full list. Please retry.')
    rows.push(...data)
    if (data.length < 200) return rows
  }
}
