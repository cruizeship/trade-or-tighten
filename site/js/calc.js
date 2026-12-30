// A small calculator: + - * / ^, brackets, π, % (hundredths) and k, m, b suffixes.
// It parses the text itself, so nothing typed is ever run as code.

const SUFFIX = { k: 1e3, m: 1e6, b: 1e9 };

/** The value of `text`, or null if it is not a complete sum. */
export function evaluate(text) {
  const source = String(text).toLowerCase().replace(/[\s,]/g, '').replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
  const tokens = source.match(/\d+\.?\d*|\.\d+|./g) ?? [];
  let at = 0;
  const take = (...options) => (options.includes(tokens[at]) ? tokens[at++] : null);

  function sum() {
    let value = product();
    for (let op = take('+', '-'); op; op = take('+', '-')) value = op === '+' ? value + product() : value - product();
    return value;
  }
  function product() {
    let value = signed();
    for (let op = take('*', '/'); op; op = take('*', '/')) value = op === '*' ? value * signed() : value / signed();
    return value;
  }
  // A leading minus applies after the power, so -2^2 is -4.
  function signed() {
    return take('-') ? -signed() : power();
  }
  function power() {
    const base = suffixed();
    return take('^') ? base ** signed() : base;
  }
  function suffixed() {
    let value;
    if (take('(')) {
      value = sum();
      if (!take(')')) return NaN;
    } else if (take('π')) {
      value = Math.PI;
    } else {
      value = /\d/.test(tokens[at] ?? '') ? Number(tokens[at++]) : NaN;
    }
    // π straight after a value multiplies it, so 2π works.
    for (let s = take('k', 'm', 'b', '%', 'π'); s; s = take('k', 'm', 'b', '%', 'π')) {
      value = s === '%' ? value / 100 : value * (s === 'π' ? Math.PI : SUFFIX[s]);
    }
    return value;
  }

  const value = sum();
  // Rounding hides binary noise such as 0.1 + 0.2.
  return at === tokens.length && Number.isFinite(value) ? Number(value.toPrecision(12)) : null;
}
