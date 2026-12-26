// Run from the checkout with installed dev dependencies. Mutate only private copies.
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const parser = 'src/lib/parse-bank-statement.ts'
const suite = 'tests/pdf-amounts.test.ts'
const original = readFileSync(parser, 'utf8')
const changes = [
  ['lost sign', 'const amount = amounts[0].value', 'const amount = Math.abs(amounts[0].value)'],
  ['dropped thousands', 'const amount = amounts[0].value', 'const amount = amounts[0].value % 1000'],
  ['wrong column', 'const amount = amounts[0].value', 'const amount = amounts.at(-1).value'],
  ['unsigned balance', 'return last.value', 'return Math.abs(last.value)'],
  ['silent rejection', "throw new Error('Malformed amount in PDF statement. Verify the amounts or import a CSV instead.')", 'return []'],
]
const dir = mkdtempSync(resolve('.pdf-check-'))
try {
  mkdirSync(join(dir, 'src/lib'), { recursive: true })
  mkdirSync(join(dir, 'tests'))
  copyFileSync(suite, join(dir, suite))
  copyFileSync('src/lib/parse-csv-statement.ts', join(dir, 'src/lib/parse-csv-statement.ts'))
  function run(source) {
    writeFileSync(join(dir, parser), source)
    const result = spawnSync(process.execPath, [
      resolve('node_modules/vitest/vitest.mjs'), 'run', suite, '--reporter=json',
    ], { cwd: dir, encoding: 'utf8' })
    if (result.error) throw result.error
    const report = JSON.parse(result.stdout)
    if (!report.numTotalTests || report.numPendingTests || report.numTotalTests !== report.numPassedTests + report.numFailedTests) {
      throw new Error('Incomplete test run: ' + result.stderr)
    }
    return { ...report, status: result.status }
  }
  const clean = run(original)
  if (clean.status !== 0 || clean.numFailedTests) throw new Error('Baseline failed')
  for (const [name, from, to] of changes) {
    if (original.split(from).length !== 2) throw new Error('Update mutation: ' + name)
    const result = run(original.replace(from, to))
    const assertionFailed = result.testResults.some(file => file.assertionResults.some(
      test => test.status === 'failed' && test.failureMessages.some(message => /AssertionError|promise resolved .* instead of rejecting/s.test(message)),
    ))
    if (!assertionFailed || result.status !== 1 || result.numTotalTests !== clean.numTotalTests) {
      console.error(result.testResults.flatMap(file => file.assertionResults.filter(t => t.status === 'failed').map(t => t.failureMessages[0]?.slice(0,160))))
      throw new Error('Mutation survived or run was invalid: ' + name)
    }
    console.log(name, 'detected by', result.numFailedTests, 'tests')
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
