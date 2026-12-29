/**
 * The cloud model did not answer a request at all: no network, a refused key, an HTTP error. Not the same as an answer that
 * cannot be used. A plan that came back wrong is asked for again with what was wrong quoted (NeedsChoose.ets's drawPlan) and
 * the whole screen is tried after it (agent/VeraBuildRoute.ets); a model that did not answer would only fail each of those
 * again, so the run stops and says why.
 */

const MODEL_UNREACHABLE: string = 'ModelUnreachableError'

/** `message` is what the request failed with, already naming the provider (ModelGateway.complete). */
export function modelUnreachableError(message: string): Error {
  let e = new Error(message)
  e.name = MODEL_UNREACHABLE
  return e
}

export function isModelUnreachable(e: Error): boolean {
  return e.name === MODEL_UNREACHABLE
}
