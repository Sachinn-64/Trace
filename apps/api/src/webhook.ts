import express from 'express'
import { validSignature } from '@trace/github/signature'
import { deliveryId, parseEvent, type GitHubEvent } from '@trace/shared/github'

export interface WebhookOptions {
  secret: string | undefined
  accept: (delivery: string, event: GitHubEvent) => Promise<unknown>
  onError: () => void
}

export function webhook({ secret, accept, onError }: WebhookOptions) {
  const router = express.Router()
  if (!secret) {
    router.post('/', (_req, res) => res.sendStatus(503))
    return router
  }
  router.post('/', express.raw({ type: 'application/json', limit: '25mb', inflate: false }), async (req, res) => {
    if (!Buffer.isBuffer(req.body)) return res.sendStatus(415)
    if (!validSignature(req.body, req.get('X-Hub-Signature-256'), secret)) return res.sendStatus(401)
    const id = deliveryId.safeParse(req.get('X-GitHub-Delivery'))
    const kind = req.get('X-GitHub-Event')
    if (!id.success || !kind) return res.sendStatus(400)
    let event
    try {
      event = parseEvent(kind, JSON.parse(req.body.toString('utf8')))
    } catch {
      return res.sendStatus(400)
    }
    if (!event) return res.sendStatus(204)
    try {
      await accept(id.data, event)
      return res.sendStatus(202)
    } catch {
      onError()
      return res.sendStatus(503)
    }
  })
  // Body parser errors can carry the request body.
  const bodyError: express.ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) return next(err)
    res.sendStatus(err.status === 413 ? 413 : err.status === 415 ? 415 : 400)
  }
  router.use(bodyError)
  return router
}
