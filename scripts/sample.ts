import { writeFile } from 'node:fs/promises'
import { collect } from '../lib/github.ts'
import { parseLogin } from '../lib/graph.ts'
const login = parseLogin(process.argv[2] || 'searchformyusername')
if (!login) throw Error('Expected a GitHub username')
const data = await collect(login, process.env.GITHUB_TOKEN)
console.log(
  data.profile.login,
  data.people.length,
  'accounts,',
  data.links.length,
  'follows',
  data.coverage,
)
if (data.coverage.partial) throw Error('Missing lists. Keeping the previous example.')
if (!data.people.length) throw Error('No visible connections. Keeping the previous example.')
await writeFile(process.argv[3] || 'public/example.json', JSON.stringify(data) + '\n')
