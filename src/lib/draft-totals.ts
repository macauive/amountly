type Line = { description: string; quantity: number; rate: number }

// Supported quantities and rates have two decimal places. Round each product
// to cents before applying tax, in the same order as the SQL commands.
function hundredths(n: number, max: number) {
  const units = Math.round(n * 100)
  return n >= 0 && n <= max && units / 100 === n ? units : NaN
}

export function lineAmount(quantity: number, rate: number) {
  const product = hundredths(quantity, 100000) * hundredths(rate, 999999)
  return product < 1e12 ? Math.round(product / 100) / 100 : NaN
}

export function draftTotals(lines: readonly Line[], taxRate: number) {
  const amounts = lines.map(line => lineAmount(line.quantity, line.rate))
  const cents = amounts.reduce((sum, value) => sum + Math.round(value * 100), 0)
  const tax = Math.round(cents * hundredths(taxRate, 100) / 10000)
  const invalid = lines.findIndex((line, i) =>
    !line.description.trim() || line.description.length > 1000 || line.quantity <= 0 || !Number.isFinite(amounts[i]))
  const error = lines.length > 100 ? 'Use no more than 100 lines.'
    : invalid >= 0 ? `Check the description, quantity and rate on line ${invalid + 1}.`
    : !Number.isFinite(tax) || cents <= 0 || cents + tax >= 1e10 ? 'Check the tax rate and total.' : null
  return { subtotal: cents / 100, taxAmount: tax / 100, total: (cents + tax) / 100, error }
}
