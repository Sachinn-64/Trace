import { z } from 'zod'

export type StructuredRequest = {
  instructions: string, input: string, schema: Record<string, unknown>, maxOutputTokens: number,
}
export interface StructuredProvider {
  readonly name: string
  generate(request: StructuredRequest): Promise<{
    value: unknown, model: string, inputTokens: number, outputTokens: number,
  }>
}

export class GenerationError extends Error {}
export class ProviderRateLimit extends GenerationError {
  constructor(readonly retryAt: Date) { super('provider_http_429') }
}

function retryTime(header: string | null) {
  const now = Date.now()
  const waitUntil = header && /^\d+(?:\.\d+)?$/.test(header) ? now + Number(header) * 1000 : Date.parse(header ?? '')
  return new Date(Number.isFinite(waitUntil) && waitUntil > now && waitUntil < 8.64e15 ? waitUntil : now + 60000)
}
const envelope = z.object({
  status: z.literal('completed'), model: z.string().min(1),
  usage: z.object({ input_tokens: z.int().nonnegative(), output_tokens: z.int().nonnegative() }),
  output: z.array(z.object({ type: z.string(), content: z.array(z.object({
    type: z.string(), text: z.string().optional(),
  })).optional() })),
})

export function openAI(apiKey: string, model: string, transport: typeof fetch = fetch): StructuredProvider {
  return {
    name: 'openai',
    async generate({ instructions, input, schema, maxOutputTokens }) {
      let response
      try {
        response = await transport('https://api.openai.com/v1/responses', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
          headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
          body: JSON.stringify({ model, instructions, input, store: false, max_output_tokens: maxOutputTokens,
            text: { format: { type: 'json_schema', name: 'bug_findings', schema, strict: true } } }),
        })
      } catch {
        throw new GenerationError('provider_connection_failed')
      }
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 429) throw new ProviderRateLimit(retryTime(response.headers.get('retry-after')))
        throw new GenerationError('provider_http_' + response.status)
      }
      try {
        const result = envelope.parse(await response.json())
        const content = result.output.filter(item => item.type === 'message').flatMap(item => item.content ?? [])
        if (content.length !== 1 || content[0]?.type !== 'output_text' || !content[0].text)
          throw new Error()
        return { value: JSON.parse(content[0].text), model: result.model,
          inputTokens: result.usage.input_tokens, outputTokens: result.usage.output_tokens }
      } catch {
        throw new GenerationError('provider_invalid_or_incomplete_output')
      }
    },
  }
}
