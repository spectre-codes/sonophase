import { suggestionCodes } from './guidance'
import type { IsolatedLocalProvider } from './assistant'

export const LOCAL_PROMPT_CSP = "default-src 'none'; connect-src 'none'; img-src 'none'; media-src 'none'; object-src 'none'; child-src 'none'; worker-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"

interface PromptSession {
  prompt(input: string | readonly { role: string; content: readonly { type: string; value: string | Blob }[] }[],
    options: { responseConstraint: object }): Promise<string>
  destroy(): void
}
interface NativePrompt {
  availability(options: object): Promise<string>
  create(options: object): Promise<PromptSession>
}

const localProviders = new WeakSet<object>()
export function canReceivePrivateFrame(provider: IsolatedLocalProvider): boolean {
  return localProviders.has(provider)
}

// Stringified into the fixed script of an opaque, network-denied document.
function serveLocalPrompt(codes: string[] = []) {
  globalThis.addEventListener('message', async event => {
    const port = event.ports[0]
    if (!port || event.source !== parent || event.data?.type !== 'sonophase-local') return
    let model: PromptSession | undefined
    try {
      const languageModel = (globalThis as typeof globalThis & { LanguageModel?: NativePrompt }).LanguageModel
      const frame = event.data.frame as Blob | null
      const settings = { expectedInputs: frame ? [{ type: 'text' }, { type: 'image' }] : [{ type: 'text' }] }
      if (!languageModel || await languageModel.availability(settings) !== 'available') {
        port.postMessage(null)
        return
      }
      const constraint = {
        type: 'object', additionalProperties: false, required: ['claims'],
        properties: { claims: { type: 'array', minItems: 1, maxItems: 8, items: {
          type: 'object', additionalProperties: false, required: ['template', 'metricIds', 'suggestion'],
          properties: {
            template: { enum: ['INTERPRETATION', 'LIMITATION', 'QUESTION', 'HYPOTHESIS'] },
            metricIds: { type: 'array', items: { type: 'string' }, maxItems: 4 },
            suggestion: { type: 'string', enum: ['', ...codes] }
          }
        } } }
      }
      const prompt = 'Interpret structured evidence. Offer optional visual context as a HYPOTHESIS or a QUESTION. ' +
        'Use only the supplied metric identifiers and an applicable analytical suggestion code. ' +
        'Give no numerical, physical or causal instructions. For other templates use an empty suggestion. Evidence: ' + event.data.evidence
      model = await languageModel.create(settings)
      const input = frame ? [{ role: 'user', content: [{ type: 'text', value: prompt }, { type: 'image', value: frame }] }] : prompt
      const response = await model.prompt(input, { responseConstraint: constraint })
      port.postMessage(typeof response === 'string' && response.length <= 5000 ? { source: 'on_device', response } : null)
    } catch {
      port.postMessage(null)
    } finally {
      model?.destroy()
      port.close()
    }
  }, { once: true })
}

/** Runs a fixed local adapter script with one message port and an opaque origin. */
export async function exchangePromptSandbox(
  fixedScript: (...args: string[][]) => void,
  args: { readonly evidence: string; readonly frame: Blob | null; readonly codes?: readonly string[] }
): Promise<{ source: unknown; response: unknown } | null> {
  if (typeof document === 'undefined' || !globalThis.isSecureContext || !document.body) return null
  const iframe = document.createElement('iframe')
  if (!('srcdoc' in iframe) || !('sandbox' in iframe)) return null
  iframe.hidden = true
  iframe.sandbox.add('allow-scripts')
  iframe.allow = 'language-model *'
  iframe.referrerPolicy = 'no-referrer'
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('')
  iframe.srcdoc = '<!doctype html><meta http-equiv="Content-Security-Policy" content="' +
    LOCAL_PROMPT_CSP + "; script-src 'nonce-" + nonce + "'" +
    '"><script nonce="' + nonce + '">(' + fixedScript.toString() + ')(' + (args.codes ? JSON.stringify(args.codes).replaceAll('<', '\\u003c') : '') + ');' +
    'parent.postMessage({type:"sonophase-local-ready",nonce:"' + nonce + '"},"*");</' + 'script>'
  return new Promise(resolve => {
    const channel = new MessageChannel()
    const done = (value: { source: unknown; response: unknown } | null) => {
      clearTimeout(timeout)
      window.removeEventListener('message', ready)
      channel.port1.close()
      iframe.remove()
      resolve(value)
    }
    const ready = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow || event.origin !== 'null' ||
          event.data?.type !== 'sonophase-local-ready' || event.data?.nonce !== nonce) return
      window.removeEventListener('message', ready)
      // A File's name and lastModified are excluded even from this local boundary.
      const image = args.frame ? args.frame.slice(0, args.frame.size, args.frame.type) : null
      iframe.contentWindow?.postMessage({ type: 'sonophase-local', evidence: args.evidence, frame: image }, '*', [channel.port2])
    }
    const timeout = setTimeout(() => done(null), 30_000)
    channel.port1.onmessage = event => done(event.data)
    iframe.addEventListener('error', () => done(null), { once: true })
    window.addEventListener('message', ready)
    document.body.append(iframe)
  })
}

export function createNativeLocalProvider(): IsolatedLocalProvider {
  const provider = {
    implementation: 'native-prompt' as const,
    model: 'Browser LanguageModel',
    async generate(evidence: string, frame: Blob | null) {
      if (frame && (frame.size > 512 * 1024 || !['image/png', 'image/jpeg'].includes(frame.type))) return null
      return exchangePromptSandbox(serveLocalPrompt, { evidence, frame, codes: suggestionCodes })
    }
  }
  localProviders.add(provider)
  return Object.freeze(provider)
}
