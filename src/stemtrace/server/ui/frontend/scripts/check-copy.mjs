// Fails when text that reaches the UI glues parts together with `·`, `•`, `|` or ` / ` (rule R3 and
// "No fragment lines" in .claude/rules/ui-copy.md). The rules live in copy-rules.mjs and are tested
// against tests/fixtures/copy-mutants.json. An exception is a `copy-allow R<n>: <why>` comment.
//
// Usage: node scripts/check-copy.mjs [dir ...]   (default: src)
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

import { sourceProblems } from './copy-rules.mjs'

const SOURCE = /\.tsx?$/

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : [path]
  })
}

const roots = process.argv.slice(2)
const files = (roots.length ? roots : ['src'])
  .flatMap(walk)
  .filter((f) => SOURCE.test(f) && !f.endsWith('routeTree.gen.ts') && !f.endsWith('.d.ts'))
const problems = []

for (const file of files) {
  for (const problem of sourceProblems(readFileSync(file, 'utf8'))) {
    problems.push(`${relative(process.cwd(), file)}: ${problem}`)
  }
}

if (problems.length > 0) {
  console.error(problems.join('\n'))
  console.error(
    `\n${problems.length} joiner(s) in UI text. Use separate elements divided by CSS (gap or a 1px rule), a tag, or a labelled value. A delimiter that is never shown needs a "copy-allow R<n>: <why>" comment.`,
  )
  process.exit(1)
}
