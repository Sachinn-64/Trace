import { readConfig, webConfig } from '@trace/shared/config'
import { readinessSchema, type Readiness } from '@trace/shared/status'

export const dynamic = 'force-dynamic'

async function readStatus(): Promise<Readiness | null> {
  const { TRACE_API_URL } = readConfig(webConfig)
  try {
    const response = await fetch(new URL('/ready', TRACE_API_URL), {
      cache: 'no-store', signal: AbortSignal.timeout(4000), redirect: 'error',
    })
    if (response.status !== 200 && response.status !== 503) return null
    return readinessSchema.parse(await response.json())
  } catch {
    return null
  }
}

export default async function StatusPage() {
  const result = await readStatus()
  const checked = new Date()
  const services = [
    { name: 'API', detail: 'GET /ready', state: result ? 'up' : 'unknown' },
    { name: 'PostgreSQL', detail: 'Read DiagnosticReceipt', state: result?.checks.postgres ?? 'unknown' },
    { name: 'Redis', detail: 'PING', state: result?.checks.redis ?? 'unknown' },
  ]
  let summary = 'Couldn’t read the API status'
  if (result) {
    summary = result.status === 'ready' ? 'All checks passing' : 'Some checks failed'
  }

  return (
    <>
      <header>
        <div className="shell mast">
          <div className="brand">
            <span className="mark" aria-hidden="true"><i /><i /><i /></span>
            Trace
          </div>
        </div>
      </header>
      <main className="shell">
        <div className="heading">
          <h1>System status</h1>
          <form action="/" method="get">
            <button type="submit">Refresh</button>
          </form>
        </div>
        <section className="summary" aria-label="Readiness">
          <span className={`indicator ${result?.status === 'ready' ? 'up' : 'unknown'}`} aria-hidden="true">
            <i />
          </span>
          <h2>{summary}</h2>
        </section>
        <section className="services" aria-labelledby="checks">
          <h2 id="checks">Service checks</h2>
          <ul>
            {services.map(({ name, detail, state }) => (
              <li key={name}>
                <div>
                  <h3>{name}</h3>
                  <p>{detail}</p>
                </div>
                <span className={`badge ${state}`}>
                  <i />
                  {state === 'up' ? 'Operational' : state === 'down' ? 'Unavailable' : 'Unknown'}
                </span>
              </li>
            ))}
          </ul>
        </section>
        <footer>
          Last checked{' '}
          <time dateTime={checked.toISOString()}>
            {checked.toISOString().replace('T', ' ').slice(0, 19)} UTC
          </time>
        </footer>
      </main>
    </>
  )
}
